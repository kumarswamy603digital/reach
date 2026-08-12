import { MonitoringRestClient } from "./cronRunsClient";
import { errorMessage, serializeError } from "./errorSerializer";
import type { CronJobName } from "./types";

/**
 * Free-tier alerting: post to a Slack incoming webhook when a cron job has
 * failed twice in a row. Configure with SLACK_CRON_ALERT_WEBHOOK_URL.
 * Safe to call after every failed run; it is a no-op when the webhook URL is
 * unset, when fewer than two runs exist, or when the previous run succeeded.
 * Alert delivery failures are logged and never thrown.
 */
export async function maybeSendCronAlert(options: {
  jobName: CronJobName;
  error: unknown;
  supabaseUrl: string;
  serviceRoleKey: string;
}): Promise<void> {
  const webhookUrl = process.env.SLACK_CRON_ALERT_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    return;
  }

  const monitor = new MonitoringRestClient(
    options.supabaseUrl,
    options.serviceRoleKey,
  );

  let recentRuns;
  try {
    recentRuns = await monitor.fetchMostRecentRuns(options.jobName, 2);
  } catch (lookupError) {
    console.error(
      `[alert] Could not read recent cron runs for ${options.jobName}: ` +
        errorMessage(lookupError),
    );
    return;
  }

  if (
    recentRuns.length < 2 ||
    recentRuns.some((run) => run.status !== "failed")
  ) {
    return;
  }

  const serialized = serializeError(options.error);
  const details = [
    `*Job:* ${options.jobName}`,
    `*Error:* ${escapeMrkdwn(serialized.message)}`,
    `*Failed at:* ${new Date().toISOString()}`,
  ];
  if (serialized.stack) {
    details.push(`*Stack:*\n\`\`\`${serialized.stack.slice(0, 1800)}\`\`\``);
  }

  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `Painline cron alert: ${options.jobName} failed twice in a row`,
        blocks: [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text:
                `🚨 *Painline cron alert*: \`${options.jobName}\` failed ` +
                "twice in a row",
            },
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: details.join("\n"),
            },
          },
        ],
      }),
      cache: "no-store",
    });

    if (!response.ok) {
      console.error(
        `[alert] Slack webhook returned ${response.status} for ${options.jobName}`,
      );
    }
  } catch (sendError) {
    console.error(
      `[alert] Could not send Slack alert for ${options.jobName}: ` +
        errorMessage(sendError),
    );
  }
}

/** Escape the few characters Slack mrkdwn treats specially. */
function escapeMrkdwn(text: string): string {
  return text.replace(/[&<>]/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      default:
        return "&gt;";
    }
  });
}
