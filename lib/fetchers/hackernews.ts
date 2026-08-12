import type { FetchError, FetchResult, RawPost } from "./types";

/**
 * Algolia's Hacker News Search API is public and requires no API key,
 * authentication header, or environment variable.
 */
const ALGOLIA_HN_SEARCH_ENDPOINT =
  "https://hn.algolia.com/api/v1/search_by_date";

const DAY_IN_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_HIGH_POINT_THRESHOLD = 100;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_HITS_PER_PAGE = 100;
const DEFAULT_MAX_PAGES = 10;

/**
 * Same raw_posts insert shape as the Reddit fetcher, with an HN source literal.
 * This lets callers merge both fetcher results before a single upsert.
 */
export type RawHackerNewsPostInsert = Omit<RawPost, "source"> & {
  source: "hn";
};

interface AlgoliaHnHit {
  objectID?: unknown;
  title?: unknown;
  story_title?: unknown;
  story_text?: unknown;
  comment_text?: unknown;
  url?: unknown;
  story_url?: unknown;
  points?: unknown;
  author?: unknown;
  created_at?: unknown;
  created_at_i?: unknown;
}

interface AlgoliaHnResponse {
  hits?: AlgoliaHnHit[];
  page?: number;
  nbPages?: number;
}

export interface FetchHackerNewsOptions {
  /** Minimum points for the high-scoring story query. Ask HN is always fetched. */
  highPointThreshold?: number;
  timeoutMs?: number;
  hitsPerPage?: number;
  maxPagesPerQuery?: number;
  now?: Date;
  fetchImpl?: typeof fetch;
}

type QueryDefinition = {
  name: string;
  tags: "ask_hn" | "story";
  numericFilters: string;
};

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asFiniteNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.name === "AbortError"
      ? "request timed out"
      : error.message;
  }

  return String(error);
}

/** Explicitly maps Algolia HN fields to the shared raw_posts insert shape. */
function mapHit(
  hit: AlgoliaHnHit,
  fetchedAt: string,
): RawHackerNewsPostInsert | null {
  const externalId = asString(hit.objectID).trim();
  const createdAtUnix = asFiniteNumber(hit.created_at_i);
  const createdAtText = asString(hit.created_at).trim();
  const createdAt =
    createdAtUnix !== null
      ? new Date(createdAtUnix * 1_000)
      : new Date(createdAtText);

  if (!externalId || Number.isNaN(createdAt.getTime())) {
    return null;
  }

  const directUrl = asString(hit.url).trim() || asString(hit.story_url).trim();

  return {
    source: "hn",
    external_id: externalId,
    title: asString(hit.title) || asString(hit.story_title),
    body: asString(hit.story_text) || asString(hit.comment_text),
    url:
      directUrl ||
      `https://news.ycombinator.com/item?id=${encodeURIComponent(externalId)}`,
    score: asFiniteNumber(hit.points) ?? 0,
    // raw_posts has no author column; preserve HN's author in this source label.
    subreddit_or_repo: asString(hit.author),
    created_at: createdAt.toISOString(),
    fetched_at: fetchedAt,
  };
}

async function fetchPage(
  query: QueryDefinition,
  page: number,
  hitsPerPage: number,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<AlgoliaHnResponse> {
  const params = new URLSearchParams({
    tags: query.tags,
    numericFilters: query.numericFilters,
    hitsPerPage: String(hitsPerPage),
    page: String(page),
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(`${ALGOLIA_HN_SEARCH_ENDPOINT}?${params}`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(
        `Algolia returned HTTP ${response.status} for ${query.name}`,
      );
    }

    return (await response.json()) as AlgoliaHnResponse;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchQuery(
  query: QueryDefinition,
  options: Required<
    Pick<
      FetchHackerNewsOptions,
      "timeoutMs" | "hitsPerPage" | "maxPagesPerQuery" | "fetchImpl"
    >
  >,
): Promise<AlgoliaHnHit[]> {
  const hits: AlgoliaHnHit[] = [];

  for (let page = 0; page < options.maxPagesPerQuery; page += 1) {
    const payload = await fetchPage(
      query,
      page,
      options.hitsPerPage,
      options.timeoutMs,
      options.fetchImpl,
    );

    if (!Array.isArray(payload.hits) || payload.hits.length === 0) {
      break;
    }

    hits.push(...payload.hits);

    const totalPages = asFiniteNumber(payload.nbPages);
    if (totalPages === null || page + 1 >= totalPages) {
      break;
    }
  }

  return hits;
}

/**
 * Fetches Ask HN and high-scoring stories created during the last 24 hours.
 * Query failures are isolated so one category can still return useful results.
 */
export async function fetchHackerNewsPosts(
  options: FetchHackerNewsOptions = {},
): Promise<FetchResult> {
  const {
    highPointThreshold = DEFAULT_HIGH_POINT_THRESHOLD,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    hitsPerPage = DEFAULT_HITS_PER_PAGE,
    maxPagesPerQuery = DEFAULT_MAX_PAGES,
    now = new Date(),
    fetchImpl = fetch,
  } = options;

  if (!Number.isFinite(highPointThreshold)) {
    throw new Error("highPointThreshold must be a finite number");
  }
  if (timeoutMs <= 0 || hitsPerPage <= 0 || maxPagesPerQuery <= 0) {
    throw new Error(
      "timeoutMs, hitsPerPage, and maxPagesPerQuery must be positive",
    );
  }
  if (Number.isNaN(now.getTime())) {
    throw new Error("now must be a valid Date");
  }

  const after = Math.floor((now.getTime() - DAY_IN_MS) / 1_000);
  const fetchedAt = now.toISOString();
  const queries: QueryDefinition[] = [
    {
      name: "Ask HN",
      tags: "ask_hn",
      numericFilters: `created_at_i>=${after}`,
    },
    {
      name: "high-point stories",
      tags: "story",
      numericFilters: `created_at_i>=${after},points>=${highPointThreshold}`,
    },
  ];

  const results = await Promise.allSettled(
    queries.map((query) =>
      fetchQuery(query, {
        timeoutMs,
        hitsPerPage,
        maxPagesPerQuery,
        fetchImpl,
      }),
    ),
  );

  const postsByExternalId = new Map<string, RawHackerNewsPostInsert>();
  const errors: FetchError[] = [];

  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") {
      const message =
        `${queries[index].name} fetch failed: ${errorMessage(result.reason)}`;
      errors.push({
        message,
        scope: queries[index].name,
        code: "QUERY_FAILED",
      });
      console.warn(`[hackernews] ${message}`);
      continue;
    }

    for (const hit of result.value) {
      const post = mapHit(hit, fetchedAt);
      if (post) {
        postsByExternalId.set(post.external_id, post);
      }
    }
  }

  return { data: [...postsByExternalId.values()], errors };
}
