import type { FetchError, FetchResult, RawPost } from "./types";

const GITHUB_SEARCH_ISSUES_ENDPOINT =
  "https://api.github.com/search/issues";
const GITHUB_API_VERSION = "2022-11-28";
const DAY_IN_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_DELAY_MS = 500;
const DEFAULT_MAX_RATE_LIMIT_WAIT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_PER_PAGE = 100;
const DEFAULT_MAX_PAGES_PER_REPO = 10;

export const DEFAULT_GITHUB_REPOSITORIES = [
  "facebook/react",
  "microsoft/vscode",
  "vercel/next.js",
  "nodejs/node",
  "supabase/supabase",
] as const;

/** Same raw_posts insert shape as the Reddit and Hacker News fetchers. */
export type RawGitHubPostInsert = Omit<RawPost, "source"> & {
  source: "github";
};

interface GitHubIssue {
  id?: unknown;
  number?: unknown;
  title?: unknown;
  body?: unknown;
  html_url?: unknown;
  created_at?: unknown;
  comments?: unknown;
  score?: unknown;
  repository_url?: unknown;
  reactions?: {
    total_count?: unknown;
  } | null;
  pull_request?: unknown;
}

interface GitHubSearchResponse {
  items?: GitHubIssue[];
  incomplete_results?: boolean;
}

export interface FetchGitHubOptions {
  /** owner/repo names to search. */
  repositories?: readonly string[];
  /**
   * Optional personal access token for higher GitHub API limits. Pass this only
   * from server-side code; never expose a PAT in a browser bundle.
   */
  token?: string;
  timeoutMs?: number;
  requestDelayMs?: number;
  maxRateLimitWaitMs?: number;
  maxRetries?: number;
  perPage?: number;
  maxPagesPerRepo?: number;
  now?: Date;
  fetchImpl?: typeof fetch;
}

interface RequestOptions {
  token?: string;
  timeoutMs: number;
  maxRateLimitWaitMs: number;
  maxRetries: number;
  fetchImpl: typeof fetch;
}

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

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

function validateRepository(repository: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository);
}

function repositoryFromApiUrl(repositoryUrl: unknown): string {
  const value = asString(repositoryUrl);
  const match = value.match(/\/repos\/([^/]+\/[^/]+)$/);
  return match?.[1] ?? "";
}

function mapIssue(
  issue: GitHubIssue,
  configuredRepository: string,
  fetchedAt: string,
): RawGitHubPostInsert | null {
  // GitHub issue IDs are globally unique, making them safe external IDs.
  const externalId = String(issue.id ?? "").trim();
  const createdAt = new Date(asString(issue.created_at));

  if (
    !externalId ||
    externalId === "undefined" ||
    Number.isNaN(createdAt.getTime()) ||
    // Search can include pull requests unless API behavior changes; be defensive.
    issue.pull_request !== undefined
  ) {
    return null;
  }

  const comments = asFiniteNumber(issue.comments) ?? 0;
  const reactions = asFiniteNumber(issue.reactions?.total_count) ?? 0;
  const searchScore = asFiniteNumber(issue.score) ?? 0;

  return {
    source: "github",
    external_id: externalId,
    title: asString(issue.title),
    body: asString(issue.body),
    url: asString(issue.html_url),
    // Prefer visible engagement; fall back to GitHub's integer search score.
    score: Math.trunc(comments + reactions || searchScore),
    subreddit_or_repo:
      repositoryFromApiUrl(issue.repository_url) || configuredRepository,
    created_at: createdAt.toISOString(),
    fetched_at: fetchedAt,
  };
}

function rateLimitWaitMs(response: Response, nowMs: number): number | null {
  const retryAfter = asFiniteNumber(response.headers.get("retry-after"));
  if (retryAfter !== null && retryAfter >= 0) {
    return Math.ceil(retryAfter * 1_000);
  }

  const remaining = asFiniteNumber(
    response.headers.get("x-ratelimit-remaining"),
  );
  const resetAtSeconds = asFiniteNumber(
    response.headers.get("x-ratelimit-reset"),
  );

  if (remaining === 0 && resetAtSeconds !== null) {
    return Math.max(0, Math.ceil(resetAtSeconds * 1_000 - nowMs + 1_000));
  }

  // Secondary limits can omit reset headers. Use a conservative short backoff.
  if (response.status === 403 || response.status === 429) {
    return 5_000;
  }

  return null;
}

async function requestGitHub(
  url: string,
  options: RequestOptions,
): Promise<Response> {
  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": GITHUB_API_VERSION,
        "User-Agent": "daily-startup-idea-pipeline",
      };

      if (options.token) {
        headers.Authorization = `Bearer ${options.token}`;
      }

      const response = await options.fetchImpl(url, {
        headers,
        signal: controller.signal,
      });
      const waitMs = rateLimitWaitMs(response, Date.now());
      const rateLimited =
        response.status === 429 ||
        (response.status === 403 && waitMs !== null);

      if (!rateLimited) {
        return response;
      }

      if (
        attempt >= options.maxRetries ||
        waitMs === null ||
        waitMs > options.maxRateLimitWaitMs
      ) {
        throw new Error(
          `GitHub rate limit reached; retry window is ${waitMs ?? "unknown"}ms`,
        );
      }

      console.warn(
        `[github] Rate limited; retrying in ${waitMs}ms ` +
          `(attempt ${attempt + 1}/${options.maxRetries})`,
      );
      await sleep(waitMs);
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error("GitHub request exhausted its retry budget");
}

async function fetchRepositoryIssues(
  repository: string,
  cutoff: Date,
  options: Required<
    Pick<
      FetchGitHubOptions,
      | "timeoutMs"
      | "maxRateLimitWaitMs"
      | "maxRetries"
      | "perPage"
      | "maxPagesPerRepo"
      | "fetchImpl"
    >
  > &
    Pick<FetchGitHubOptions, "token">,
  errors: FetchError[],
): Promise<GitHubIssue[]> {
  const issues: GitHubIssue[] = [];
  // GitHub search accepts day precision. Exact 24-hour filtering happens below.
  const searchDate = cutoff.toISOString().slice(0, 10);
  const query =
    `repo:${repository} is:issue created:>=${searchDate} ` +
    `(label:"feature request" OR label:enhancement)`;

  for (let page = 1; page <= options.maxPagesPerRepo; page += 1) {
    const params = new URLSearchParams({
      q: query,
      // Required by GitHub REST for nested boolean issue-search syntax.
      advanced_search: "true",
      sort: "created",
      order: "desc",
      per_page: String(options.perPage),
      page: String(page),
    });
    const response = await requestGitHub(
      `${GITHUB_SEARCH_ISSUES_ENDPOINT}?${params}`,
      options,
    );

    if (!response.ok) {
      const responseText = await response.text();
      throw new Error(
        `GitHub returned HTTP ${response.status} for ${repository}: ` +
          responseText.slice(0, 300),
      );
    }

    const payload = (await response.json()) as GitHubSearchResponse;
    if (!Array.isArray(payload.items) || payload.items.length === 0) {
      break;
    }

    issues.push(...payload.items);

    if (payload.incomplete_results) {
      const message =
        `Search results were incomplete for ${repository}; ` +
        "GitHub may still be indexing recent issues";
      errors.push({
        message,
        scope: repository,
        code: "INCOMPLETE_RESULTS",
      });
      console.warn(`[github] ${message}`);
    }

    if (payload.items.length < options.perPage) {
      break;
    }
  }

  return issues;
}

/**
 * Fetches recent feature requests and enhancements from configured repositories.
 * Repository failures are isolated so one inaccessible repo does not stop others.
 */
export async function fetchGitHubPosts(
  options: FetchGitHubOptions = {},
): Promise<FetchResult> {
  const {
    repositories = DEFAULT_GITHUB_REPOSITORIES,
    token,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
    maxRateLimitWaitMs = DEFAULT_MAX_RATE_LIMIT_WAIT_MS,
    maxRetries = DEFAULT_MAX_RETRIES,
    perPage = DEFAULT_PER_PAGE,
    maxPagesPerRepo = DEFAULT_MAX_PAGES_PER_REPO,
    now = new Date(),
    fetchImpl = fetch,
  } = options;

  if (Number.isNaN(now.getTime())) {
    throw new Error("now must be a valid Date");
  }
  if (
    timeoutMs <= 0 ||
    requestDelayMs < 0 ||
    maxRateLimitWaitMs < 0 ||
    maxRetries < 0 ||
    perPage <= 0 ||
    perPage > 100 ||
    maxPagesPerRepo <= 0
  ) {
    throw new Error(
      "Invalid GitHub fetch limits; perPage must be 1-100 and delays/pages must be valid",
    );
  }

  const invalidRepository = repositories.find(
    (repository) => !validateRepository(repository),
  );
  if (invalidRepository) {
    throw new Error(
      `Invalid GitHub repository "${invalidRepository}"; expected owner/repo`,
    );
  }

  const cutoff = new Date(now.getTime() - DAY_IN_MS);
  const fetchedAt = now.toISOString();
  const postsByExternalId = new Map<string, RawGitHubPostInsert>();
  const errors: FetchError[] = [];

  for (const [index, repository] of repositories.entries()) {
    if (index > 0 && requestDelayMs > 0) {
      await sleep(requestDelayMs);
    }

    try {
      const issues = await fetchRepositoryIssues(repository, cutoff, {
        token,
        timeoutMs,
        maxRateLimitWaitMs,
        maxRetries,
        perPage,
        maxPagesPerRepo,
        fetchImpl,
      }, errors);

      for (const issue of issues) {
        const post = mapIssue(issue, repository, fetchedAt);
        if (post && new Date(post.created_at) >= cutoff) {
          postsByExternalId.set(post.external_id, post);
        }
      }
    } catch (error) {
      const message = `Fetch failed for ${repository}: ${errorMessage(error)}`;
      errors.push({ message, scope: repository, code: "REPOSITORY_FAILED" });
      console.warn(`[github] ${message}`);
    }
  }

  return { data: [...postsByExternalId.values()], errors };
}
