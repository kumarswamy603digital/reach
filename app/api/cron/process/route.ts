import {
  extractPainPoints,
  type PainPointExtractionResult,
  type PainPointsWriter,
  type PainPointInsert,
  type UnprocessedRawPost,
} from "../../../../lib/ai/extractPainPoints";
import {
  generateIdeas,
  type DailyIdeaInsert,
  type DailyIdeasTable,
  type IdeasQueryResult,
  type IdeasSupabaseClient,
  type PainPointsTable,
  type TodayPainPointRow,
} from "../../../../lib/ai/generateIdeas";
import { MonitoringRestClient } from "../../../../lib/monitoring/cronRunsClient";
import { serializeError } from "../../../../lib/monitoring/errorSerializer";
import { recordCronFailure } from "../../../../lib/monitoring/recordCronFailure";

/** Tune this guard without changing the processing flow. */
export const PROCESS_CONFIG = {
  minimumRawPosts: 25,
  maxRawPostsPerRun: 75,
  lookbackHours: 24,
} as const;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const REST_PAGE_SIZE = 1_000;

type RunStatus = "completed" | "partial" | "failed";

interface ProcessBreakdown {
  status: "running" | "completed" | "partial" | "failed" | "skipped";
  raw_posts_found: number;
  minimum_raw_posts: number;
  extraction: {
    batches: number;
    posts_processed: number;
    pain_points_inserted: number;
    errors: PainPointExtractionResult["errors"];
  } | null;
  idea_generation: {
    ideas_inserted: number;
    error: string | null;
  } | null;
  reason: string | null;
}

interface RawPostRestRow extends UnprocessedRawPost {
  pain_points?: Array<{ id: string }>;
}

class SupabaseProcessRestClient {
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

  async createCronRun(
    runDate: string,
    startedAt: string,
    breakdown: ProcessBreakdown,
  ): Promise<string> {
    const rows = await this.request<Array<{ id: string }>>(
      "/cron_runs?select=id",
      {
        method: "POST",
        body: JSON.stringify({
          run_date: runDate,
          status: "running",
          started_at: startedAt,
          job_name: "process",
          source_breakdown: { process: breakdown },
        }),
      },
      "return=representation",
    );
    const id = rows[0]?.id;

    if (!id) {
      throw new Error("Supabase did not return an id for the process cron run");
    }
    return id;
  }

  async finalizeCronRun(
    id: string,
    status: RunStatus,
    breakdown: ProcessBreakdown,
    errorMessage: string | null,
  ): Promise<void> {
    await this.request<void>(
      `/cron_runs?id=eq.${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          status,
          completed_at: new Date().toISOString(),
          error_message: errorMessage,
          source_breakdown: { process: breakdown },
        }),
      },
      "return=minimal",
    );
  }

  async fetchUnprocessedRawPosts(
    fromDate: string,
    toDate: string,
  ): Promise<UnprocessedRawPost[]> {
    const rows: UnprocessedRawPost[] = [];

    for (let offset = 0; ; offset += REST_PAGE_SIZE) {
      const params = new URLSearchParams({
        select:
          "id,source,external_id,title,body,url,score,subreddit_or_repo," +
          "created_at,fetched_at,pain_points()",
        created_at: `gte.${fromDate}`,
        pain_points: "is.null",
        order: "created_at.asc",
      });
      params.append("created_at", `lt.${toDate}`);
      const query = params.toString();
      const page = await this.request<RawPostRestRow[]>(
        `/raw_posts?${query}`,
        {
          method: "GET",
          headers: {
            Range: `${offset}-${offset + REST_PAGE_SIZE - 1}`,
            "Range-Unit": "items",
          },
        },
      );

      rows.push(
        ...page.map(({ pain_points: _painPoints, ...post }) => post),
      );
      if (page.length < REST_PAGE_SIZE) {
        break;
      }
    }

    return rows;
  }

  async insertPainPoints(rows: PainPointInsert[]): Promise<void> {
    await this.request<void>(
      "/pain_points",
      { method: "POST", body: JSON.stringify(rows) },
      "return=minimal",
    );
  }

  async fetchTodayPainPoints(
    fromDate: string,
    toDate: string,
  ): Promise<TodayPainPointRow[]> {
    const params = new URLSearchParams({
      select:
        "id,post_id,pain_point_text,signal_score,created_at," +
        "raw_posts!inner(source)",
      created_at: `gte.${fromDate}`,
    });
    params.append("created_at", `lt.${toDate}`);
    const query = params.toString();

    return this.request<TodayPainPointRow[]>(`/pain_points?${query}`, {
      method: "GET",
    });
  }

  async upsertDailyIdeas(rows: DailyIdeaInsert[]): Promise<void> {
    for (const row of rows) {
      const params = new URLSearchParams({
        date: `eq.${row.date}`,
        rank: `eq.${row.rank}`,
        select: "id",
        limit: "1",
      });
      const existing = await this.request<Array<{ id: string }>>(
        `/daily_ideas?${params}`,
        { method: "GET" },
      );

      if (existing[0]?.id) {
        await this.request<void>(
          `/daily_ideas?id=eq.${encodeURIComponent(existing[0].id)}`,
          { method: "PATCH", body: JSON.stringify(row) },
          "return=minimal",
        );
      } else {
        await this.request<void>(
          "/daily_ideas",
          { method: "POST", body: JSON.stringify(row) },
          "return=minimal",
        );
      }
    }
  }
}

function createPainPointsWriter(
  client: SupabaseProcessRestClient,
): PainPointsWriter {
  return {
    from: () => ({
      insert: async (rows) => {
        try {
          await client.insertPainPoints(rows);
          return { error: null };
        } catch (error) {
          return { error: { message: errorMessage(error) } };
        }
      },
    }),
  };
}

class RestIdeasSupabaseClient implements IdeasSupabaseClient {
  constructor(private readonly client: SupabaseProcessRestClient) {}

  from(table: "pain_points"): PainPointsTable;
  from(table: "daily_ideas"): DailyIdeasTable;
  from(table: "pain_points" | "daily_ideas"): PainPointsTable | DailyIdeasTable {
    if (table === "pain_points") {
      return {
        select: () => ({
          gte: (_column, fromDate) => ({
            lt: async (_endColumn, toDate): Promise<IdeasQueryResult<TodayPainPointRow[]>> => {
              try {
                const data = await this.client.fetchTodayPainPoints(
                  fromDate,
                  toDate,
                );
                return { data, error: null };
              } catch (error) {
                return { data: null, error: { message: errorMessage(error) } };
              }
            },
          }),
        }),
      };
    }

    return {
      upsert: async (rows): Promise<IdeasQueryResult<unknown>> => {
        try {
          await this.client.upsertDailyIdeas(rows);
          return { data: null, error: null };
        } catch (error) {
          return { data: null, error: { message: errorMessage(error) } };
        }
      },
    };
  }
}

function errorMessage(error: unknown): string {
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

function initialBreakdown(): ProcessBreakdown {
  return {
    status: "running",
    raw_posts_found: 0,
    minimum_raw_posts: PROCESS_CONFIG.minimumRawPosts,
    extraction: null,
    idea_generation: null,
    reason: null,
  };
}

export async function GET(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error("[process] CRON_SECRET is not configured");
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
    console.error("[process] Supabase service credentials are not configured");
    return Response.json(
      { error: "Database connection is not configured" },
      { status: 500 },
    );
  }

  const client = new SupabaseProcessRestClient(supabaseUrl, serviceRoleKey);
  const monitor = new MonitoringRestClient(supabaseUrl, serviceRoleKey);
  const now = new Date();
  const runDate = now.toISOString().slice(0, 10);
  const breakdown = initialBreakdown();
  let cronRunId: string;

  try {
    cronRunId = await client.createCronRun(
      runDate,
      now.toISOString(),
      breakdown,
    );
  } catch (error) {
    console.error(
      `[process] Could not create cron run: ${errorMessage(error)}\n` +
        JSON.stringify(serializeError(error)),
    );
    await recordCronFailure({
      monitor,
      jobName: "process",
      error,
      supabaseUrl,
      serviceRoleKey,
      sourceBreakdown: breakdown,
    });
    return Response.json(
      { error: "Could not initialize process run" },
      { status: 500 },
    );
  }

  try {
    const lookbackStart = new Date(
      now.getTime() - PROCESS_CONFIG.lookbackHours * 60 * 60 * 1_000,
    );
    const unprocessedRawPosts = await client.fetchUnprocessedRawPosts(
      lookbackStart.toISOString(),
      now.toISOString(),
    );
    const rawPosts = unprocessedRawPosts.slice(0, PROCESS_CONFIG.maxRawPostsPerRun);
    breakdown.raw_posts_found = rawPosts.length;

    if (rawPosts.length < PROCESS_CONFIG.minimumRawPosts) {
      const reason =
        `Skipped idea generation: found ${rawPosts.length} unprocessed raw ` +
        `posts; at least ${PROCESS_CONFIG.minimumRawPosts} are required`;
      breakdown.status = "skipped";
      breakdown.reason = reason;
      await client.finalizeCronRun(cronRunId, "completed", breakdown, reason);

      return Response.json({
        cron_run_id: cronRunId,
        status: "completed",
        skipped: true,
        reason,
        raw_posts_found: rawPosts.length,
        minimum_raw_posts: PROCESS_CONFIG.minimumRawPosts,
        pain_points_inserted: 0,
        ideas_inserted: 0,
      });
    }

    const extraction = await extractPainPoints(rawPosts, {
      painPointsWriter: createPainPointsWriter(client),
    });
    breakdown.extraction = {
      batches: extraction.batches,
      posts_processed: extraction.postsProcessed,
      pain_points_inserted: extraction.painPointsInserted,
      errors: extraction.errors,
    };

    let ideas: DailyIdeaInsert[] = [];
    let ideaError: string | null = null;

    try {
      ideas = await generateIdeas({
        supabase: new RestIdeasSupabaseClient(client),
        now,
      });
    } catch (error) {
      ideaError = errorMessage(error);
    }

    breakdown.idea_generation = {
      ideas_inserted: ideas.length,
      error: ideaError,
    };

    const hasExtractionErrors = extraction.errors.length > 0;
    const status: RunStatus = ideaError
      ? extraction.painPointsInserted > 0
        ? "partial"
        : "failed"
      : hasExtractionErrors
        ? "partial"
        : "completed";
    breakdown.status = status;
    breakdown.reason = ideaError;
    const allErrors = [
      ...extraction.errors.map(
        (error) => `batch ${error.batch}/${error.stage}: ${error.message}`,
      ),
      ...(ideaError ? [`idea generation: ${ideaError}`] : []),
    ];
    const combinedErrorMessage = allErrors.length
      ? allErrors.join("\n").slice(0, 20_000)
      : null;

    await client.finalizeCronRun(
      cronRunId,
      status,
      breakdown,
      combinedErrorMessage,
    );

    return Response.json(
      {
        cron_run_id: cronRunId,
        status,
        skipped: false,
        raw_posts_found: rawPosts.length,
        extraction_batches: extraction.batches,
        pain_points_inserted: extraction.painPointsInserted,
        ideas_inserted: ideas.length,
        extraction_errors: extraction.errors,
        idea_generation_error: ideaError,
      },
      { status: status === "failed" ? 500 : 200 },
    );
  } catch (error) {
    const message = errorMessage(error);
    breakdown.status = "failed";
    breakdown.reason = message;
    console.error(
      `[process] Fatal processing error: ${message}\n` +
        JSON.stringify(serializeError(error)),
    );
    await recordCronFailure({
      monitor,
      cronRunId,
      jobName: "process",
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
