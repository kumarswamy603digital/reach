import { maybeSendCronAlert } from "./alerting";
import { MonitoringRestClient } from "./cronRunsClient";
import { errorMessage } from "./errorSerializer";
import type { CronJobName } from "./types";

/**
 * Persist a failed run to cron_runs with full error details and then fire the
 * optional consecutive-failure Slack alert. Safe to call on any failure path:
 * it never throws and never masks the original error. Pass a cronRunId when
 * the run row already exists (finalize it as failed); otherwise a failed run
 * row is inserted.
 */
export async function recordCronFailure(options: {
  monitor: MonitoringRestClient;
  jobName: CronJobName;
  error: unknown;
  supabaseUrl: string;
  serviceRoleKey: string;
  cronRunId?: string;
  sourceBreakdown?: unknown;
}): Promise<void> {
  try {
    if (options.cronRunId) {
      await options.monitor.finalizeCronRunAsFailed({
        id: options.cronRunId,
        error: options.error,
        sourceBreakdown: options.sourceBreakdown,
      });
    } else {
      await options.monitor.createFailedCronRun({
        jobName: options.jobName,
        runDate: new Date().toISOString().slice(0, 10),
        startedAt: new Date().toISOString(),
        error: options.error,
        sourceBreakdown: options.sourceBreakdown,
      });
    }
  } catch (recordError) {
    console.error(
      `[monitor] Could not record failed ${options.jobName} run: ` +
        errorMessage(recordError),
    );
  }

  await maybeSendCronAlert({
    jobName: options.jobName,
    error: options.error,
    supabaseUrl: options.supabaseUrl,
    serviceRoleKey: options.serviceRoleKey,
  });
}
