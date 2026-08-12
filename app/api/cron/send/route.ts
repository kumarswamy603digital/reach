import {
  dailyIdeasEmailSubject,
  renderDailyIdeasEmail,
  type DailyIdeaEmailRow,
} from "../../../../lib/email/dailyIdeasTemplate";
import { MonitoringRestClient } from "../../../../lib/monitoring/cronRunsClient";
import { serializeError } from "../../../../lib/monitoring/errorSerializer";
import { recordCronFailure } from "../../../../lib/monitoring/recordCronFailure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const RESEND_EMAIL_ENDPOINT = "https://api.resend.com/emails";
const DEFAULT_FROM_EMAIL = "Painline <onboarding@resend.dev>";
const RESEND_TIMEOUT_MS = 20_000;
const SUBSCRIBER_PAGE_SIZE = 500;
const SEND_BATCH_SIZE = 10;

type RunStatus = "completed" | "partial" | "failed";
type DeliveryType = "daily-ideas" | "fallback" | "none";

interface RecipientFailure {
  user_id: string;
  email: string;
  error: string;
}

interface SendBreakdown {
  status: "running" | "completed" | "partial" | "failed" | "skipped";
  ideas_found: number;
  delivery_type: DeliveryType;
  recipient_total: number;
  recipient_success_count: number;
  recipient_failure_count: number;
  recipient_failures: RecipientFailure[];
  ideas_marked_sent: number;
  reason: string | null;
}

interface Subscriber {
  id: string;
  email: string;
}

interface ResendResponse {
  id?: string;
  message?: string;
  name?: string;
}

class SupabaseSendRestClient {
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
    breakdown: SendBreakdown,
  ): Promise<string> {
    const rows = await this.request<Array<{ id: string }>>(
      "/cron_runs?select=id",
      {
        method: "POST",
        body: JSON.stringify({
          run_date: runDate,
          status: "running",
          started_at: startedAt,
          job_name: "send",
          source_breakdown: { send: breakdown },
        }),
      },
      "return=representation",
    );
    const id = rows[0]?.id;

    if (!id) {
      throw new Error("Supabase did not return an id for the send cron run");
    }
    return id;
  }

  async fetchDailyIdeas(date: string): Promise<DailyIdeaEmailRow[]> {
    const params = new URLSearchParams({
      select:
        "id,date,idea_text,pain_point_summary,target_user,build_difficulty," +
        "build_summary,market_demand,market_demand_summary,sources_used,rank,sent_at",
      date: `eq.${date}`,
      order: "rank.asc",
    });

    return this.request<DailyIdeaEmailRow[]>(
      `/daily_ideas?${params.toString()}`,
      { method: "GET" },
    );
  }

  async fetchDailySubscribers(): Promise<Subscriber[]> {
    const subscribers: Subscriber[] = [];

    for (let offset = 0; ; offset += SUBSCRIBER_PAGE_SIZE) {
      const params = new URLSearchParams({
        select: "id,email",
        subscribed: "eq.true",
        email_frequency: "eq.daily",
        order: "id.asc",
        limit: String(SUBSCRIBER_PAGE_SIZE),
        offset: String(offset),
      });
      const rows = await this.request<Array<{ id: unknown; email: unknown }>>(
        `/users?${params.toString()}`,
        { method: "GET" },
      );

      for (const row of rows) {
        subscribers.push({
          id: String(row.id),
          email: typeof row.email === "string" ? row.email.trim() : "",
        });
      }

      if (rows.length < SUBSCRIBER_PAGE_SIZE) {
        return subscribers;
      }
    }
  }

  async markIdeasSent(date: string, sentAt: string): Promise<number> {
    const params = new URLSearchParams({
      date: `eq.${date}`,
      select: "id",
    });
    const rows = await this.request<Array<{ id: string }>>(
      `/daily_ideas?${params.toString()}`,
      { method: "PATCH", body: JSON.stringify({ sent_at: sentAt }) },
      "return=representation",
    );

    return rows.length;
  }

  async finalizeCronRun(
    id: string,
    status: RunStatus,
    breakdown: SendBreakdown,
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
          source_breakdown: { send: breakdown },
        }),
      },
      "return=minimal",
    );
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

function renderFallbackEmail(date: string, reason: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>No startup ideas today</title>
  </head>
  <body style="margin:0;padding:24px;background:#eee7d8;font-family:Arial,sans-serif;color:#211e19;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr>
        <td align="center">
          <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background:#f7f1e5;border:1px solid #cfc5b3;">
            <tr>
              <td style="padding:28px 24px;">
                <div style="font-family:Georgia,serif;font-size:24px;line-height:30px;margin-bottom:14px;">No startup ideas today</div>
                <div style="font-size:15px;line-height:23px;color:#4d473e;margin-bottom:16px;">Today’s five ideas were not available, so the briefing could not be generated.</div>
                <div style="font-size:14px;line-height:22px;color:#70695e;">Check the collection and processing entries in <strong>cron_runs</strong> for ${escapeHtml(date)}.</div>
                <div style="margin-top:20px;padding-top:16px;border-top:1px solid #d8cfbd;font-size:11px;line-height:17px;color:#8b8376;">Reason: ${escapeHtml(reason)}</div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function sendWithResend(options: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
  idempotencyKey: string;
}): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESEND_TIMEOUT_MS);

  try {
    const response = await fetch(RESEND_EMAIL_ENDPOINT, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": options.idempotencyKey,
      },
      body: JSON.stringify({
        from: options.from,
        to: [options.to],
        subject: options.subject,
        html: options.html,
      }),
      cache: "no-store",
      signal: controller.signal,
    });
    const payload = (await response.json()) as ResendResponse;

    if (!response.ok) {
      throw new Error(
        `Resend returned HTTP ${response.status}: ` +
          (payload.message ?? payload.name ?? "unknown error"),
      );
    }
    if (!payload.id) {
      throw new Error("Resend accepted the request but returned no email id");
    }

    return payload.id;
  } finally {
    clearTimeout(timeout);
  }
}

function initialBreakdown(): SendBreakdown {
  return {
    status: "running",
    ideas_found: 0,
    delivery_type: "none",
    recipient_total: 0,
    recipient_success_count: 0,
    recipient_failure_count: 0,
    recipient_failures: [],
    ideas_marked_sent: 0,
    reason: null,
  };
}

async function sendToSubscribers(options: {
  subscribers: Subscriber[];
  apiKey: string;
  from: string;
  subject: string;
  html: string;
  deliveryType: Exclude<DeliveryType, "none">;
  date: string;
}): Promise<{ successCount: number; failures: RecipientFailure[] }> {
  let successCount = 0;
  const failures: RecipientFailure[] = [];

  for (
    let batchStart = 0;
    batchStart < options.subscribers.length;
    batchStart += SEND_BATCH_SIZE
  ) {
    const batch = options.subscribers.slice(
      batchStart,
      batchStart + SEND_BATCH_SIZE,
    );
    const results = await Promise.allSettled(
      batch.map((subscriber) => {
        if (!subscriber.email) {
          return Promise.reject(new Error("Subscriber has no email address"));
        }

        return sendWithResend({
          apiKey: options.apiKey,
          from: options.from,
          to: subscriber.email,
          subject: options.subject,
          html: options.html,
          idempotencyKey:
            `painline-${options.date}-${options.deliveryType}-` + subscriber.id,
        });
      }),
    );

    results.forEach((result, index) => {
      const subscriber = batch[index];
      if (result.status === "fulfilled") {
        successCount += 1;
      } else {
        failures.push({
          user_id: subscriber.id,
          email: subscriber.email,
          error: errorMessage(result.reason),
        });
      }
    });
  }

  return { successCount, failures };
}

export async function GET(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error("[send] CRON_SECRET is not configured");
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
    console.error("[send] Supabase service credentials are not configured");
    return Response.json(
      { error: "Database connection is not configured" },
      { status: 500 },
    );
  }

  const breakdown = initialBreakdown();
  const client = new SupabaseSendRestClient(supabaseUrl, serviceRoleKey);
  const monitor = new MonitoringRestClient(supabaseUrl, serviceRoleKey);
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  let cronRunId: string;

  try {
    cronRunId = await client.createCronRun(date, now.toISOString(), breakdown);
  } catch (error) {
    console.error(
      `[send] Could not create cron run: ${errorMessage(error)}\n` +
        JSON.stringify(serializeError(error)),
    );
    await recordCronFailure({
      monitor,
      jobName: "send",
      error,
      supabaseUrl,
      serviceRoleKey,
      sourceBreakdown: breakdown,
    });
    return Response.json(
      { error: "Could not initialize send run" },
      { status: 500 },
    );
  }

  try {
    const [ideas, subscribers] = await Promise.all([
      client.fetchDailyIdeas(date),
      client.fetchDailySubscribers(),
    ]);
    breakdown.ideas_found = ideas.length;
    breakdown.recipient_total = subscribers.length;

    if (subscribers.length === 0) {
      const reason = "No subscribed daily email recipients";
      breakdown.status = "skipped";
      breakdown.reason = reason;
      await client.finalizeCronRun(cronRunId, "completed", breakdown, null);

      return Response.json({
        cron_run_id: cronRunId,
        status: "completed",
        skipped: true,
        reason,
        ideas_found: ideas.length,
        ideas_marked_sent: 0,
        recipient_total: 0,
        recipient_success_count: 0,
        recipient_failure_count: 0,
        recipient_failures: [],
      });
    }

    if (ideas.length === 5 && ideas.every((idea) => idea.sent_at !== null)) {
      const reason = "Today's five ideas were already marked as sent";
      breakdown.status = "skipped";
      breakdown.reason = reason;
      await client.finalizeCronRun(cronRunId, "completed", breakdown, null);

      return Response.json({
        cron_run_id: cronRunId,
        status: "completed",
        skipped: true,
        reason,
        ideas_found: ideas.length,
        ideas_marked_sent: 0,
        recipient_total: breakdown.recipient_total,
        recipient_success_count: 0,
        recipient_failure_count: 0,
        recipient_failures: [],
      });
    }

    const resendApiKey = process.env.RESEND_API_KEY?.trim();
    const fromEmail =
      process.env.RESEND_FROM_EMAIL?.trim() || DEFAULT_FROM_EMAIL;
    if (!resendApiKey) {
      throw new Error("RESEND_API_KEY must be configured");
    }

    let delivery: {
      html: string;
      subject: string;
      type: Exclude<DeliveryType, "none">;
    } | null = null;
    let fallbackReason: string | null = null;

    if (ideas.length !== 5) {
      fallbackReason =
        `Expected 5 daily_ideas rows for ${date}, but found ${ideas.length}. ` +
        "The upstream processing step may have failed.";
    } else if (ideas.some((idea) => idea.sent_at !== null)) {
      fallbackReason =
        "The daily ideas have an inconsistent sent_at state; check database logs.";
    }

    if (!fallbackReason) {
      try {
        delivery = {
          html: renderDailyIdeasEmail(ideas),
          subject: dailyIdeasEmailSubject(date),
          type: "daily-ideas",
        };
      } catch (error) {
        fallbackReason = `Today's idea rows were invalid: ${errorMessage(error)}`;
      }
    }

    if (fallbackReason) {
      delivery = {
        html: renderFallbackEmail(date, fallbackReason),
        subject: `No startup ideas today — ${date}`,
        type: "fallback",
      };
    }
    if (!delivery) {
      throw new Error("Could not construct an email delivery payload");
    }

    breakdown.delivery_type = delivery.type;
    breakdown.reason = fallbackReason;
    const sendResult = await sendToSubscribers({
      subscribers,
      apiKey: resendApiKey,
      from: fromEmail,
      subject: delivery.subject,
      html: delivery.html,
      deliveryType: delivery.type,
      date,
    });
    breakdown.recipient_success_count = sendResult.successCount;
    breakdown.recipient_failure_count = sendResult.failures.length;
    breakdown.recipient_failures = sendResult.failures;

    if (sendResult.failures.length > 0) {
      const status: RunStatus =
        sendResult.successCount > 0 ? "partial" : "failed";
      const reason =
        `${sendResult.failures.length} of ${subscribers.length} recipient ` +
        "deliveries failed";
      breakdown.status = status;
      breakdown.reason = fallbackReason
        ? `${fallbackReason} ${reason}`
        : reason;
      await client.finalizeCronRun(
        cronRunId,
        status,
        breakdown,
        breakdown.reason,
      );

      return Response.json(
        {
          cron_run_id: cronRunId,
          status,
          delivery_type: delivery.type,
          ideas_found: ideas.length,
          ideas_marked_sent: 0,
          recipient_total: breakdown.recipient_total,
          recipient_success_count: breakdown.recipient_success_count,
          recipient_failure_count: breakdown.recipient_failure_count,
          recipient_failures: breakdown.recipient_failures,
          fallback_reason: fallbackReason,
          error: reason,
        },
        { status: 502 },
      );
    }

    if (delivery.type === "daily-ideas") {
      const sentAt = new Date().toISOString();
      breakdown.ideas_marked_sent = await client.markIdeasSent(date, sentAt);

      if (breakdown.ideas_marked_sent !== 5) {
        const reason =
          `Emails were delivered to all ${subscribers.length} recipients, but ` +
          `only ${breakdown.ideas_marked_sent} of 5 ideas were updated with sent_at`;
        breakdown.status = "partial";
        breakdown.reason = reason;
        await client.finalizeCronRun(cronRunId, "partial", breakdown, reason);

        return Response.json(
          {
            cron_run_id: cronRunId,
            status: "partial",
            delivery_type: delivery.type,
            ideas_found: ideas.length,
            ideas_marked_sent: breakdown.ideas_marked_sent,
            recipient_total: breakdown.recipient_total,
            recipient_success_count: breakdown.recipient_success_count,
            recipient_failure_count: 0,
            recipient_failures: [],
            error: reason,
          },
          { status: 500 },
        );
      }
    }

    const status: RunStatus =
      delivery.type === "fallback" ? "partial" : "completed";
    breakdown.status = status;
    await client.finalizeCronRun(
      cronRunId,
      status,
      breakdown,
      fallbackReason,
    );

    return Response.json({
      cron_run_id: cronRunId,
      status,
      delivery_type: delivery.type,
      ideas_found: ideas.length,
      ideas_marked_sent: breakdown.ideas_marked_sent,
      recipient_total: breakdown.recipient_total,
      recipient_success_count: breakdown.recipient_success_count,
      recipient_failure_count: breakdown.recipient_failure_count,
      recipient_failures: breakdown.recipient_failures,
      fallback_reason: fallbackReason,
    });
  } catch (error) {
    const message = errorMessage(error);
    breakdown.status = "failed";
    breakdown.reason = message;
    console.error(
      `[send] Fatal email error: ${message}\n` +
        JSON.stringify(serializeError(error)),
    );
    await recordCronFailure({
      monitor,
      cronRunId,
      jobName: "send",
      error,
      supabaseUrl,
      serviceRoleKey,
      sourceBreakdown: breakdown,
    });
    return Response.json(
      {
        cron_run_id: cronRunId,
        status: "failed",
        delivery_type: breakdown.delivery_type,
        ideas_found: breakdown.ideas_found,
        ideas_marked_sent: breakdown.ideas_marked_sent,
        recipient_total: breakdown.recipient_total,
        recipient_success_count: breakdown.recipient_success_count,
        recipient_failure_count: breakdown.recipient_failure_count,
        recipient_failures: breakdown.recipient_failures,
        error: message,
      },
      { status: 500 },
    );
  }
}
