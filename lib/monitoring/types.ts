/** Pipeline stages that record runs in the cron_runs table. */
export type CronJobName = "collect" | "process" | "send" | "dashboard";

/** Jobs the health endpoint and dashboard care about. */
export const CRON_JOB_NAMES: CronJobName[] = [
  "collect",
  "process",
  "send",
] as const;

/** A fully serialized error, safe to store in cron_runs.error_details. */
export interface SerializedError {
  name: string;
  message: string;
  stack?: string;
  cause?: unknown;
}

/** Row shape for cron_runs queries used by health checks and alerts. */
export interface CronRunRow {
  id: string;
  status: string;
  started_at: string;
  completed_at: string | null;
  job_name: string;
}
