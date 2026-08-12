import { fetchGitHubPosts } from "../../../../lib/fetchers/github";
import { fetchHackerNewsPosts } from "../../../../lib/fetchers/hackernews";
import { fetchProductHuntPosts } from "../../../../lib/fetchers/producthunt";
import {
  fetchRedditPosts,
  type CronRunsWriter,
} from "../../../../lib/fetchers/reddit";
import { fetchStackOverflowPosts } from "../../../../lib/fetchers/stackoverflow";
import type {
  FetchError,
  FetchResult,
  RawPost,
  RawPostSource,
} from "../../../../lib/fetchers/types";
import { MonitoringRestClient } from "../../../../lib/monitoring/cronRunsClient";
import { serializeError } from "../../../../lib/monitoring/errorSerializer";
import { recordCronFailure } from "../../../../lib/monitoring/recordCronFailure";

/** Toggle a flaky source off here without changing collection logic. */
export const SOURCE_CONFIG: Record<
  RawPostSource,
  { enabled: boolean }
> = {
  reddit: { enabled: true },
  hn: { enabled: true },
  github: { enabled: true },
  producthunt: { enabled: true },
  stackoverflow: { enabled: true },
};

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const ALL_SOURCES: RawPostSource[] = [
  "reddit",
  "hn",
  "github",
  "producthunt",
  "stackoverflow",
];
const UPSERT_BATCH_SIZE = 500;

type SourceStatus = "disabled" | "succeeded" | "partial" | "failed";
type OverallStatus = "completed" | "partial" | "failed";

interface SourceBreakdown {
  enabled: boolean;
  status: SourceStatus;
  fetched: number;
  inserted: number;
  errors: FetchError[];
}

interface CronRunInsert {
  run_date: string;
  status: "running";
  started_at: string;
  job_name: "collect";
  source_breakdown: Record<RawPostSource, SourceBreakdown>;
}

class SupabaseRestClient {
  private readonly baseUrl: string;

  constructor(
    supabaseUrl: string,
    private readonly serviceRoleKey: string,
  ) {
    this.baseUrl = `${supabaseUrl.replace(/\/$/, "")}/rest/v1`;
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    prefer?: string,
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      cache: "no-store",
      headers: {
        apikey: this.serviceRoleKey,
        Authorization: `Bearer ${this.serviceRoleKey}`,
        "Content-Type": "application/json",
        ...(prefer ? { Prefer: prefer } : {}),
        ...init.headers,
      },
    });

    if (!response.ok) {
      const details = await response.text();
      throw new Error(
        `Supabase ${init.method ?? "GET"} ${path} failed ` +
          `(${response.status}): ${details.slice(0, 500)}`,
      );
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async createCronRun(values: CronRunInsert): Promise<string> {
    const rows = await this.request<Array<{ id: string }>>(
      "/cron_runs?select=id",
      { method: "POST", body: JSON.stringify(values) },
      "return=representation",
    );
    const id = rows[0]?.id;

    if (!id) {
      throw new Error("Supabase did not return an id for the new cron run");
    }

    return id;
  }

  async updateCronRun(
    id: string,
    values: {
      status?: OverallStatus;
      completed_at?: string;
      error_message?: string | null;
      source_breakdown?: Record<RawPostSource, SourceBreakdown>;
    },
  ): Promise<void> {
    await this.request<void>(
      `/cron_runs?id=eq.${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(values) },
      "return=minimal",
    );
  }

  async upsertRawPosts(rows: RawPost[]): Promise<RawPost[]> {
    return this.request<RawPost[]>(
      "/raw_posts?on_conflict=source%2Cexternal_id&select=source%2Cexternal_id",
      { method: "POST", body: JSON.stringify(rows) },
      "resolution=ignore-duplicates,return=representation",
    );
  }
}

function createCronRunsWriter(client: SupabaseRestClient): CronRunsWriter {
  return {
    from: () => ({
      update: (values) => ({
        eq: async (_column, id) => {
          try {
            await client.updateCronRun(id, values);
            return { error: null };
          } catch (error) {
            return { error: { message: toErrorMessage(error) } };
          }
        },
      }),
    }),
  };
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function secureEqual(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }

  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function isAuthorized(request: Request, secret: string): boolean {
  const authorization = request.headers.get("authorization");
  const bearerSecret = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : null;
  const suppliedSecret =
    bearerSecret ??
    request.headers.get("x-cron-secret") ??
    request.headers.get("cron-secret");

  return suppliedSecret !== null && secureEqual(secret, suppliedSecret);
}

function initialBreakdown(): Record<RawPostSource, SourceBreakdown> {
  const breakdown = {} as Record<RawPostSource, SourceBreakdown>;

  for (const source of ALL_SOURCES) {
    breakdown[source] = {
      enabled: SOURCE_CONFIG[source].enabled,
      status: SOURCE_CONFIG[source].enabled ? "failed" : "disabled",
      fetched: 0,
      inserted: 0,
      errors: [],
    };
  }

  return breakdown;
}

/** Splits items into fixed-size batches. Exported for unit tests. */
export function splitIntoBatches<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

function summarizeErrors(
  breakdown: Record<RawPostSource, SourceBreakdown>,
): string | null {
  const messages = ALL_SOURCES.flatMap((source) =>
    breakdown[source].errors.map(
      (error) =>
        `${source}${error.scope ? `/${error.scope}` : ""}: ${error.message}`,
    ),
  );

  return messages.length ? messages.join("\n").slice(0, 20_000) : null;
}

/** Derives the run-level status from per-source outcomes. Exported for unit tests. */
export function determineOverallStatus(
  enabledSources: RawPostSource[],
  breakdown: Record<RawPostSource, SourceBreakdown>,
): OverallStatus {
  if (enabledSources.length === 0) {
    return "completed";
  }

  const failedCount = enabledSources.filter(
    (source) => breakdown[source].status === "failed",
  ).length;

  if (failedCount === enabledSources.length) {
    return "failed";
  }
  if (
    failedCount > 0 ||
    enabledSources.some((source) => breakdown[source].status === "partial")
  ) {
    return "partial";
  }

  return "completed";
}

export async function GET(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error("[collect] CRON_SECRET is not configured");
    return Response.json(
      { error: "Cron endpoint is not configured" },
      { status: 500 },
    );
  }
  if (!isAuthorized(request, cronSecret)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("[collect] Supabase service credentials are not configured");
    return Response.json(
      { error: "Database connection is not configured" },
      { status: 500 },
    );
  }

  const client = new SupabaseRestClient(supabaseUrl, serviceRoleKey);
  const monitor = new MonitoringRestClient(supabaseUrl, serviceRoleKey);
  const startedAt = new Date();
  const runDate = startedAt.toISOString().slice(0, 10);
  const breakdown = initialBreakdown();
  let cronRunId: string;

  try {
    cronRunId = await client.createCronRun({
      run_date: runDate,
      status: "running",
      started_at: startedAt.toISOString(),
      job_name: "collect",
      source_breakdown: breakdown,
    });
  } catch (error) {
    console.error(
      `[collect] Could not create cron run: ${toErrorMessage(error)}\n` +
        JSON.stringify(serializeError(error)),
    );
    await recordCronFailure({
      monitor,
      jobName: "collect",
      error,
      supabaseUrl,
      serviceRoleKey,
      sourceBreakdown: breakdown,
    });
    return Response.json(
      { error: "Could not initialize collection run" },
      { status: 500 },
    );
  }

  try {
    const cronRunsWriter = createCronRunsWriter(client);
    const fetchers: Record<RawPostSource, () => Promise<FetchResult>> = {
      reddit: () => fetchRedditPosts({ cronRunId, cronRunsWriter }),
      hn: () => fetchHackerNewsPosts(),
      github: () =>
        fetchGitHubPosts({ token: process.env.GITHUB_TOKEN || undefined }),
      producthunt: () =>
        fetchProductHuntPosts({
          token: process.env.PRODUCT_HUNT_TOKEN ?? "",
        }),
      stackoverflow: () =>
        fetchStackOverflowPosts({
          apiKey: process.env.STACK_EXCHANGE_API_KEY || undefined,
        }),
    };
    const enabledSources = ALL_SOURCES.filter(
      (source) => SOURCE_CONFIG[source].enabled,
    );
    const settledResults = await Promise.allSettled(
      enabledSources.map((source) => fetchers[source]()),
    );
    const fetchedBySource = new Map<RawPostSource, RawPost[]>();

    for (const [index, result] of settledResults.entries()) {
      const source = enabledSources[index];

      if (result.status === "rejected") {
        breakdown[source].status = "failed";
        breakdown[source].errors.push({
          message: toErrorMessage(result.reason),
          scope: "source",
        });
        fetchedBySource.set(source, []);
        continue;
      }

      const sourceData = result.value.data.filter(
        (post) => post.source === source,
      );
      fetchedBySource.set(source, sourceData);
      breakdown[source].fetched = sourceData.length;
      breakdown[source].errors.push(...result.value.errors);
      breakdown[source].status = result.value.errors.length
        ? sourceData.length > 0
          ? "partial"
          : "failed"
        : "succeeded";
    }

    for (const source of enabledSources) {
      const sourceRows = fetchedBySource.get(source) ?? [];

      for (const batch of splitIntoBatches(sourceRows, UPSERT_BATCH_SIZE)) {
        try {
          const insertedRows = await client.upsertRawPosts(batch);
          breakdown[source].inserted += insertedRows.length;
        } catch (error) {
          breakdown[source].errors.push({
            message: toErrorMessage(error),
            scope: "database-upsert",
          });
          breakdown[source].status =
            breakdown[source].inserted > 0 ? "partial" : "failed";
        }
      }
    }

    const overallStatus = determineOverallStatus(enabledSources, breakdown);
    const failedSources = enabledSources.filter(
      (source) => breakdown[source].status === "failed",
    );
    const partialSources = enabledSources.filter(
      (source) => breakdown[source].status === "partial",
    );
    const insertedPerSource = Object.fromEntries(
      ALL_SOURCES.map((source) => [source, breakdown[source].inserted]),
    ) as Record<RawPostSource, number>;

    try {
      await client.updateCronRun(cronRunId, {
        status: overallStatus,
        completed_at: new Date().toISOString(),
        error_message: summarizeErrors(breakdown),
        source_breakdown: breakdown,
      });
    } catch (error) {
      console.error(
        `[collect] Could not finalize cron run: ${toErrorMessage(error)}\n` +
          JSON.stringify(serializeError(error)),
      );
      await recordCronFailure({
        monitor,
        cronRunId,
        jobName: "collect",
        error,
        supabaseUrl,
        serviceRoleKey,
        sourceBreakdown: breakdown,
      });
      return Response.json(
        {
          cron_run_id: cronRunId,
          status: "failed",
          error: "Collection finished, but its cron run could not be finalized",
          inserted_per_source: insertedPerSource,
          failed_sources: failedSources,
          partial_sources: partialSources,
        },
        { status: 500 },
      );
    }

    return Response.json({
      cron_run_id: cronRunId,
      status: overallStatus,
      inserted_per_source: insertedPerSource,
      failed_sources: failedSources,
      partial_sources: partialSources,
    });
  } catch (error) {
    const message = toErrorMessage(error);
    console.error(
      `[collect] Fatal collection error: ${message}\n` +
        JSON.stringify(serializeError(error)),
    );
    await recordCronFailure({
      monitor,
      cronRunId,
      jobName: "collect",
      error,
      supabaseUrl,
      serviceRoleKey,
      sourceBreakdown: breakdown,
    });
    return Response.json(
      {
        cron_run_id: cronRunId,
        status: "failed",
        error: message,
      },
      { status: 500 },
    );
  }
}
