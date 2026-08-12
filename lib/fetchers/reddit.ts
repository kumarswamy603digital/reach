import type { FetchError, FetchResult, RawPost } from "./types";

const PULLPUSH_ENDPOINT =
  "https://api.pullpush.io/reddit/search/submission/";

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
export const ENABLE_REDDIT_PROVIDER_FALLBACK = false;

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
  const directUrl = asString(submission.url).trim();
  const permalink = asString(submission.permalink).trim();

  return {
    source: "reddit",
    external_id: externalId,
    title: asString(submission.title),
    body: asString(submission.selftext),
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

    const params = new URLSearchParams({
      subreddit,
      after: String(after),
      size: String(resultLimit),
      sort: "desc",
      sort_type: "created_utc",
    });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchImpl(`${PULLPUSH_ENDPOINT}?${params}`, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });

      if (!response.ok) {
        await recordWarning({
          message: `PullPush returned HTTP ${response.status} for r/${subreddit}`,
          scope: subreddit,
          code: `HTTP_${response.status}`,
        });
        continue;
      }

      const payload = (await response.json()) as PullPushResponse;
      if (payload.error) {
        await recordWarning({
          message: `PullPush returned an API error for r/${subreddit}: ${String(payload.error)}`,
          scope: subreddit,
          code: "API_ERROR",
        });
        continue;
      }

      if (!Array.isArray(payload.data) || payload.data.length === 0) {
        await recordWarning({
          message: `PullPush returned no posts for r/${subreddit} in the last 24 hours`,
          scope: subreddit,
          code: "NO_POSTS",
        });
        continue;
      }

      for (const submission of payload.data) {
        const post = mapSubmission(submission, fetchedAt);
        if (post && post.score >= minScore) {
          postsByExternalId.set(post.external_id, post);
        }
      }
    } catch (error) {
      await recordWarning({
        message: `PullPush request failed for r/${subreddit}: ${errorMessage(error)}`,
        scope: subreddit,
        code: "REQUEST_FAILED",
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  return { data: [...postsByExternalId.values()], errors };
}
