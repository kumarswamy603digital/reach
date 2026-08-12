import { errorMessage, serializeError } from "./errorSerializer";
import type { CronJobName, CronRunRow } from "./types";

/**
 * Minimal Supabase REST client for the cron_runs table, mirroring the
 * fetch-based clients used by the cron routes. Used for failure persistence,
 * health checks, and consecutive-failure detection.
 */
export class MonitoringRestClient {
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

  /** Insert a failed run (used when the run could not be created normally). */
  async createFailedCronRun(options: {
    jobName: CronJobName;
    runDate: string;
    startedAt: string;
    error: unknown;
    sourceBreakdown?: unknown;
  }): Promise<string> {
    const rows = await this.request<Array<{ id: string }>>(
      "/cron_runs?select=id",
      {
        method: "POST",
        body: JSON.stringify({
          run_date: options.runDate,
          status: "failed",
          started_at: options.startedAt,
          completed_at: new Date().toISOString(),
          job_name: options.jobName,
          error_message: errorMessage(options.error),
          error_details: serializeError(options.error),
          source_breakdown: options.sourceBreakdown ?? {},
        }),
      },
      "return=representation",
    );

    const id = rows[0]?.id;
    if (!id) {
      throw new Error("Supabase did not return an id for the failed cron run");
    }
    return id;
  }

  /** Mark an already-created run as failed with full error details. */
  async finalizeCronRunAsFailed(options: {
    id: string;
    error: unknown;
    sourceBreakdown?: unknown;
  }): Promise<void> {
    await this.request<void>(
      `/cron_runs?id=eq.${encodeURIComponent(options.id)}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          status: "failed",
          completed_at: new Date().toISOString(),
          error_message: errorMessage(options.error),
          error_details: serializeError(options.error),
          source_breakdown: options.sourceBreakdown ?? {},
        }),
      },
      "return=minimal",
    );
  }

  /** Most recent N runs for a job, newest first. */
  async fetchMostRecentRuns(
    jobName: CronJobName,
    limit: number,
  ): Promise<CronRunRow[]> {
    const params = new URLSearchParams({
      select: "id,status,started_at,completed_at,job_name",
      job_name: `eq.${jobName}`,
      order: "started_at.desc",
      limit: String(limit),
    });
    return this.request<CronRunRow[]>(`/cron_runs?${params.toString()}`, {
      method: "GET",
    });
  }

  /** Most recent non-failed run for a job since a cutoff timestamp. */
  async fetchMostRecentSuccessfulRun(
    jobName: CronJobName,
    since: string,
  ): Promise<CronRunRow[]> {
    const params = new URLSearchParams({
      select: "id,status,started_at,completed_at,job_name",
      job_name: `eq.${jobName}`,
      status: "in.(completed,partial)",
      started_at: `gte.${since}`,
      order: "started_at.desc",
      limit: "1",
    });
    return this.request<CronRunRow[]>(`/cron_runs?${params.toString()}`, {
      method: "GET",
    });
  }

  /** Latest run for each pipeline job, newest first, one query. */
  async fetchLatestRunPerJob(): Promise<Map<CronJobName, CronRunRow>> {
    const params = new URLSearchParams({
      select: "id,status,started_at,completed_at,job_name",
      job_name: "in.(collect,process,send)",
      order: "started_at.desc",
      limit: "30",
    });
    const rows = await this.request<CronRunRow[]>(
      `/cron_runs?${params.toString()}`,
      { method: "GET" },
    );

    const latest = new Map<CronJobName, CronRunRow>();
    for (const row of rows) {
      const jobName = row.job_name as CronJobName;
      if (jobName === "collect" || jobName === "process" || jobName === "send") {
        if (!latest.has(jobName)) {
          latest.set(jobName, row);
        }
      }
    }
    return latest;
  }
}
