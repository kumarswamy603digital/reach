import type { FetchError, FetchResult, RawPost } from "./types";

const PULLPUSH_ENDPOINT =
  "https://api.pullpush.io/reddit/search/submission/";
const ARCTIC_SHIFT_ENDPOINT =
  "https://arctic-shift.photon-reddit.com/api/posts/search";

const DAY_IN_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_REQUEST_DELAY_MS = 4_000; // 900 requests/hour at sustained use.
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RESULT_LIMIT = 100;

export const REDDIT_SUBREDDITS = [
  "SaaS",
  "startups",
  "Entrepreneur",
  "SideProject",
  "IndianStartups",
] as const;

/**
 * PullPush is a free, community-maintained service and is not official Reddit
 * infrastructure. Keep provider selection isolated here so it can be replaced.
 *
 * TODO: When this flag is enabled, route failed requests to Arctic Shift or a
 * paid pay-per-call Reddit API if PullPush becomes too unreliable.
 */
export const ENABLE_REDDIT_PROVIDER_FALLBACK = true;

export type RedditSubreddit = (typeof REDDIT_SUBREDDITS)[number];

/** A raw_posts row ready for insertion; Postgres generates the UUID id. */
export type RawRedditPostInsert = Omit<RawPost, "source"> & {
  source: "reddit";
  subreddit_or_repo: string;
};

interface PullPushSubmission {
  id?: unknown;
  title?: unknown;
  selftext?: unknown;
  url?: unknown;
  permalink?: unknown;
  score?: unknown;
  subreddit?: unknown;
  created_utc?: unknown;
}

interface PullPushResponse {
  data?: PullPushSubmission[];
  error?: unknown;
}

interface CronWriteResult {
  error: { message: string } | null;
}

/** Minimal structural type implemented by a Supabase client. */
export interface CronRunsWriter {
  from(table: "cron_runs"): {
    update(values: { error_message: string }): {
      eq(column: "id", value: string): PromiseLike<CronWriteResult>;
    };
  };
}

export interface FetchRedditOptions {
  /** UUID of the cron_runs row representing the current pipeline execution. */
  cronRunId: string;
  /** Inject the server-side Supabase client configured with the service role. */
  cronRunsWriter: CronRunsWriter;
  minScore?: number;
  requestDelayMs?: number;
  timeoutMs?: number;
  resultLimit?: number;
  now?: Date;
  fetchImpl?: typeof fetch;
}

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

function asFiniteNumber(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Explicitly maps PullPush fields to the raw_posts insert shape. */
function mapSubmission(
  submission: PullPushSubmission,
  fetchedAt: string,
): RawRedditPostInsert | null {
  const externalId = asString(submission.id).trim();
  const createdUtc = asFiniteNumber(submission.created_utc);

  if (!externalId || createdUtc === null || createdUtc <= 0) {
    return null;
  }

  const createdAt = new Date(createdUtc * 1_000);
  if (Number.isNaN(createdAt.getTime())) {
    return null;
  }

  const subreddit = asString(submission.subreddit).trim();
  const title = asString(submission.title).trim();
  const body = asString(submission.selftext).trim();
  const directUrl = asString(submission.url).trim();
  const permalink = asString(submission.permalink).trim();
  const removedText = /^\[\s*(?:removed|deleted|removed by moderator)\s*\]$/i;

  if ((!title && !body) || (removedText.test(title) && removedText.test(body))) {
    return null;
  }

  return {
    source: "reddit",
    external_id: externalId,
    title,
    body: removedText.test(body) ? "" : body,
    url:
      directUrl ||
      (permalink ? `https://www.reddit.com${permalink}` : ""),
    score: asFiniteNumber(submission.score) ?? 0,
    subreddit_or_repo: subreddit,
    created_at: createdAt.toISOString(),
    fetched_at: fetchedAt,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.name === "AbortError"
      ? "request timed out"
      : error.message;
  }

  return String(error);
}

async function fetchSubmissions(options: {
  endpoint: string;
  params: URLSearchParams;
  provider: "PullPush" | "Arctic Shift";
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<PullPushSubmission[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    const response = await options.fetchImpl(
      `${options.endpoint}?${options.params}`,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": "Painline/1.0 (startup pain-point research)",
        },
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      throw new Error(`${options.provider} returned HTTP ${response.status}`);
    }

    const payload = (await response.json()) as PullPushResponse;
    if (payload.error) {
      throw new Error(`${options.provider} API error: ${String(payload.error)}`);
    }
    if (!Array.isArray(payload.data) || payload.data.length === 0) {
      throw new Error(`${options.provider} returned no posts`);
    }
    return payload.data;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Fetches one request per subreddit from PullPush and returns raw_posts inserts.
 * A failure in one subreddit is recorded and does not stop the remaining work.
 */
export async function fetchRedditPosts(
  options: FetchRedditOptions,
): Promise<FetchResult> {
  const {
    cronRunId,
    cronRunsWriter,
    minScore = 1,
    requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    resultLimit = DEFAULT_RESULT_LIMIT,
    now = new Date(),
    fetchImpl = fetch,
  } = options;

  if (!cronRunId) {
    throw new Error("cronRunId is required to persist PullPush warnings");
  }
  if (!Number.isFinite(minScore)) {
    throw new Error("minScore must be a finite number");
  }
  if (requestDelayMs < 0 || timeoutMs <= 0) {
    throw new Error("requestDelayMs must be non-negative and timeoutMs positive");
  }

  const after = Math.floor((now.getTime() - DAY_IN_MS) / 1_000);
  const fetchedAt = now.toISOString();
  const postsByExternalId = new Map<string, RawRedditPostInsert>();
  const errors: FetchError[] = [];
  const runWarnings: string[] = [];

  const recordWarning = async (warning: FetchError): Promise<void> => {
    errors.push(warning);
    const message = `[reddit] ${warning.message}`;
    runWarnings.push(message);
    console.warn(message);

    try {
      const { error } = await cronRunsWriter
        .from("cron_runs")
        .update({ error_message: runWarnings.join("\n") })
        .eq("id", cronRunId);

      if (error) {
        console.error(
          `[reddit] Could not persist cron_runs warning: ${error.message}`,
        );
      }
    } catch (error) {
      console.error(
        `[reddit] Could not persist cron_runs warning: ${errorMessage(error)}`,
      );
    }
  };

  for (const [index, subreddit] of REDDIT_SUBREDDITS.entries()) {
    if (index > 0 && requestDelayMs > 0) {
      await sleep(requestDelayMs);
    }

    const pullPushParams = new URLSearchParams({
      subreddit,
      after: String(after),
      size: String(resultLimit),
      sort: "desc",
      sort_type: "created_utc",
    });
    const arcticShiftParams = new URLSearchParams({
      subreddit,
      after: String(after),
      limit: String(resultLimit),
      sort: "desc",
    });

    try {
      let submissions: PullPushSubmission[];
      try {
        submissions = await fetchSubmissions({
          endpoint: PULLPUSH_ENDPOINT,
          params: pullPushParams,
          provider: "PullPush",
          timeoutMs,
          fetchImpl,
        });
      } catch (primaryError) {
        if (!ENABLE_REDDIT_PROVIDER_FALLBACK) throw primaryError;
        console.warn(
          `[reddit] PullPush unavailable for r/${subreddit}; trying Arctic Shift: ${errorMessage(primaryError)}`,
        );
        try {
          submissions = await fetchSubmissions({
            endpoint: ARCTIC_SHIFT_ENDPOINT,
            params: arcticShiftParams,
            provider: "Arctic Shift",
            timeoutMs,
            fetchImpl,
          });
        } catch (fallbackError) {
          throw new Error(
            `PullPush failed (${errorMessage(primaryError)}); ` +
              `Arctic Shift failed (${errorMessage(fallbackError)})`,
          );
        }
      }

      for (const submission of submissions) {
        const post = mapSubmission(submission, fetchedAt);
        if (post && post.score >= minScore) {
          postsByExternalId.set(post.external_id, post);
        }
      }
    } catch (error) {
      await recordWarning({
        message: `Reddit providers failed for r/${subreddit}: ${errorMessage(error)}`,
        scope: subreddit,
        code: "PROVIDERS_FAILED",
      });
    }
  }

  return { data: [...postsByExternalId.values()], errors };
}
