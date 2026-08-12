import type { FetchError, FetchResult, RawPost } from "./types";

/**
 * Stack Exchange API access:
 *
 * No-key path:
 * - Basic public reads need no authentication or API key. Leave `apiKey` unset.
 * - The shared anonymous quota is typically 300 requests/day per IP, so keep
 *   pagination bounded and honor every API `backoff` response.
 *
 * Higher-quota path:
 * 1. Register an application at https://stackapps.com/apps/oauth/register.
 * 2. Open the app dashboard, choose "Generate API Key", and copy it immediately.
 * 3. Store it in a server-only secret such as STACK_EXCHANGE_API_KEY.
 * 4. Pass it as `apiKey`; it is sent as a query parameter, not a header.
 *
 * An API key is sufficient for this public read-only endpoint; OAuth is not
 * required. Never commit the key or expose it in browser code.
 */
const STACK_EXCHANGE_SEARCH_ENDPOINT =
  "https://api.stackexchange.com/2.3/search/advanced";

const DAY_IN_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_MIN_VIEW_COUNT = 100;
const DEFAULT_MAX_ANSWER_COUNT = 1;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 25; // Anonymous API access cannot exceed page 25.
const DEFAULT_MAX_BACKOFF_MS = 60_000;

/** Same raw_posts insert shape as the other source fetchers. */
export type RawStackOverflowPostInsert = Omit<RawPost, "source"> & {
  source: "stackoverflow";
};

interface StackExchangeQuestion {
  question_id?: unknown;
  title?: unknown;
  body?: unknown;
  tags?: unknown;
  view_count?: unknown;
  answer_count?: unknown;
  link?: unknown;
  creation_date?: unknown;
}

interface StackExchangeResponse {
  items?: StackExchangeQuestion[];
  has_more?: boolean;
  backoff?: number;
  quota_remaining?: number;
  error_id?: number;
  error_name?: string;
  error_message?: string;
}

export interface FetchStackOverflowOptions {
  /** Optional registered Stack Apps API key for a higher daily quota. */
  apiKey?: string;
  minViewCount?: number;
  maxAnswerCount?: number;
  timeoutMs?: number;
  pageSize?: number;
  maxPages?: number;
  maxBackoffMs?: number;
  now?: Date;
  fetchImpl?: typeof fetch;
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

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.name === "AbortError"
      ? "request timed out"
      : error.message;
  }

  return String(error);
}

function mapQuestion(
  question: StackExchangeQuestion,
  fetchedAt: string,
): RawStackOverflowPostInsert | null {
  const questionId = asFiniteNumber(question.question_id);
  const creationDate = asFiniteNumber(question.creation_date);
  const viewCount = asFiniteNumber(question.view_count);
  const answerCount = asFiniteNumber(question.answer_count);
  const tags = asStringArray(question.tags);

  if (
    questionId === null ||
    creationDate === null ||
    viewCount === null ||
    answerCount === null
  ) {
    return null;
  }

  const createdAt = new Date(creationDate * 1_000);
  if (Number.isNaN(createdAt.getTime())) {
    return null;
  }

  const metadata = [
    `Answer count: ${Math.trunc(answerCount)}`,
    `Tags: ${tags.join(", ") || "none"}`,
  ].join("\n");

  return {
    source: "stackoverflow",
    external_id: String(Math.trunc(questionId)),
    title: asString(question.title),
    // Retain answer count and tags despite raw_posts lacking dedicated columns.
    body: `${metadata}\n\n${asString(question.body)}`,
    url: asString(question.link),
    // High views are the primary unmet-demand signal for this source.
    score: Math.trunc(viewCount),
    subreddit_or_repo: tags.join(","),
    created_at: createdAt.toISOString(),
    fetched_at: fetchedAt,
  };
}

/**
 * Fetches recent, highly viewed questions with few answers from Stack Overflow.
 * The server-side views filter avoids downloading the platform's full volume.
 */
export async function fetchStackOverflowPosts(
  options: FetchStackOverflowOptions = {},
): Promise<FetchResult> {
  const {
    apiKey,
    minViewCount = DEFAULT_MIN_VIEW_COUNT,
    maxAnswerCount = DEFAULT_MAX_ANSWER_COUNT,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    pageSize = DEFAULT_PAGE_SIZE,
    maxPages = DEFAULT_MAX_PAGES,
    maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
    now = new Date(),
    fetchImpl = fetch,
  } = options;

  if (Number.isNaN(now.getTime())) {
    throw new Error("now must be a valid Date");
  }
  if (
    !Number.isInteger(minViewCount) ||
    minViewCount < 1 ||
    !Number.isInteger(maxAnswerCount) ||
    maxAnswerCount < 0 ||
    timeoutMs <= 0 ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    !Number.isInteger(maxPages) ||
    maxPages < 1 ||
    maxPages > 25 ||
    maxBackoffMs < 0
  ) {
    throw new Error(
      "Invalid Stack Overflow options; views/pages must be positive, " +
        "answers non-negative, pageSize at most 100, and maxPages at most 25",
    );
  }

  const fromDate = Math.floor((now.getTime() - DAY_IN_MS) / 1_000);
  const toDate = Math.floor(now.getTime() / 1_000);
  const fetchedAt = now.toISOString();
  const postsByExternalId = new Map<string, RawStackOverflowPostInsert>();
  const errors: FetchError[] = [];

  for (let page = 1; page <= maxPages; page += 1) {
    const params = new URLSearchParams({
      site: "stackoverflow",
      fromdate: String(fromDate),
      todate: String(toDate),
      sort: "creation",
      order: "desc",
      views: String(minViewCount),
      filter: "withbody",
      pagesize: String(pageSize),
      page: String(page),
    });

    if (apiKey?.trim()) {
      params.set("key", apiKey.trim());
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let payload: StackExchangeResponse;

    try {
      const response = await fetchImpl(
        `${STACK_EXCHANGE_SEARCH_ENDPOINT}?${params}`,
        {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        throw new Error(`Stack Exchange returned HTTP ${response.status}`);
      }

      payload = (await response.json()) as StackExchangeResponse;
      if (payload.error_id || payload.error_message) {
        throw new Error(
          `Stack Exchange API error ${payload.error_name ?? payload.error_id}: ` +
            (payload.error_message ?? "unknown error"),
        );
      }
    } catch (error) {
      const message = `Page ${page} fetch failed: ${errorMessage(error)}`;
      errors.push({ message, scope: `page:${page}`, code: "PAGE_FAILED" });
      console.warn(`[stackoverflow] ${message}`);
      break;
    } finally {
      clearTimeout(timeout);
    }

    const questions = Array.isArray(payload.items) ? payload.items : [];
    for (const question of questions) {
      const answerCount = asFiniteNumber(question.answer_count);
      const viewCount = asFiniteNumber(question.view_count);

      if (
        answerCount === null ||
        answerCount > maxAnswerCount ||
        viewCount === null ||
        viewCount < minViewCount
      ) {
        continue;
      }

      const post = mapQuestion(question, fetchedAt);
      if (post) {
        postsByExternalId.set(post.external_id, post);
      }
    }

    if (payload.quota_remaining === 0) {
      const message =
        "Daily Stack Exchange API quota exhausted; stopping pagination";
      errors.push({ message, scope: `page:${page}`, code: "QUOTA_EXHAUSTED" });
      console.warn(`[stackoverflow] ${message}`);
      break;
    }

    if (payload.backoff !== undefined) {
      const backoffMs = Math.max(0, payload.backoff * 1_000);
      if (backoffMs > maxBackoffMs) {
        const message =
          `API requested ${backoffMs}ms backoff, exceeding ` +
          `the configured ${maxBackoffMs}ms cap; stopping pagination`;
        errors.push({
          message,
          scope: `page:${page}`,
          code: "BACKOFF_LIMIT_EXCEEDED",
        });
        console.warn(`[stackoverflow] ${message}`);
        break;
      }

      console.warn(
        `[stackoverflow] API requested a ${backoffMs}ms backoff before the next page`,
      );
      await sleep(backoffMs);
    }

    if (!payload.has_more || questions.length === 0) {
      break;
    }
  }

  return { data: [...postsByExternalId.values()], errors };
}
