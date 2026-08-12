import { GROQ_MODEL } from "../ai/client";
import { MonitoringRestClient } from "./cronRunsClient";
import { errorMessage } from "./errorSerializer";
import { CRON_JOB_NAMES, type CronJobName, type CronRunRow } from "./types";

const LAST_RUN_WINDOW_MS = 24 * 60 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 5_000;

export interface CronJobHealth {
  jobName: CronJobName;
  healthy: boolean;
  /** Most recent non-failed run in the last 24h, if any. */
  lastRun: CronRunRow | null;
  error?: string;
}

export interface DependencyHealth {
  name: "supabase" | "groq" | "resend";
  configured: boolean;
  reachable: boolean;
  error?: string;
}

export interface HealthResult {
  ok: boolean;
  cronJobs: CronJobHealth[];
  dependencies: DependencyHealth[];
  checkedAt: string;
}

/**
 * Check that all three cron jobs ran successfully in the last 24h and that
 * the external providers are reachable. Never returns credentials or raw
 * provider payloads; failures surface as booleans plus a short message.
 */
export async function checkSystemHealth(options: {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  groqApiKey?: string;
  resendApiKey?: string;
}): Promise<HealthResult> {
  const monitor = new MonitoringRestClient(
    options.supabaseUrl,
    options.supabaseServiceRoleKey,
  );
  const since = new Date(Date.now() - LAST_RUN_WINDOW_MS).toISOString();

  const cronJobs = await Promise.all(
    CRON_JOB_NAMES.map(async (jobName) => {
      try {
        const rows = await monitor.fetchMostRecentSuccessfulRun(jobName, since);
        const lastRun = rows[0] ?? null;
        return { jobName, healthy: lastRun !== null, lastRun };
      } catch (error) {
        return {
          jobName,
          healthy: false,
          lastRun: null,
          error: errorMessage(error),
        };
      }
    }),
  );

  const dependencies = await Promise.all([
    checkSupabase(options.supabaseUrl, options.supabaseServiceRoleKey),
    checkGroq(options.groqApiKey),
    checkResend(options.resendApiKey),
  ]);

  const ok =
    cronJobs.every((job) => job.healthy) &&
    dependencies.every((dep) => dep.configured && dep.reachable);

  return {
    ok,
    cronJobs,
    dependencies,
    checkedAt: new Date().toISOString(),
  };
}

async function checkSupabase(
  supabaseUrl: string,
  serviceRoleKey: string,
): Promise<DependencyHealth> {
  if (!supabaseUrl || !serviceRoleKey) {
    return { name: "supabase", configured: false, reachable: false };
  }

  try {
    const response = await withTimeout(
      fetch(`${supabaseUrl.replace(/\/$/, "")}/rest/v1/cron_runs?select=id&limit=1`, {
        method: "GET",
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
        cache: "no-store",
      }),
      PROVIDER_TIMEOUT_MS,
    );
    return { name: "supabase", configured: true, reachable: response.ok };
  } catch (error) {
    return {
      name: "supabase",
      configured: true,
      reachable: false,
      error: errorMessage(error),
    };
  }
}

async function checkGroq(groqApiKey?: string): Promise<DependencyHealth> {
  if (!groqApiKey) {
    return { name: "groq", configured: false, reachable: false };
  }

  try {
    const response = await withTimeout(
      fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${groqApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: GROQ_MODEL,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1,
        }),
        cache: "no-store",
      }),
      PROVIDER_TIMEOUT_MS,
    );
    return { name: "groq", configured: true, reachable: response.ok };
  } catch (error) {
    return {
      name: "groq",
      configured: true,
      reachable: false,
      error: errorMessage(error),
    };
  }
}

async function checkResend(resendApiKey?: string): Promise<DependencyHealth> {
  if (!resendApiKey) {
    return { name: "resend", configured: false, reachable: false };
  }

  try {
    const response = await withTimeout(
      fetch("https://api.resend.com/domains", {
        method: "GET",
        headers: { Authorization: `Bearer ${resendApiKey}` },
        cache: "no-store",
      }),
      PROVIDER_TIMEOUT_MS,
    );
    return { name: "resend", configured: true, reachable: response.ok };
  } catch (error) {
    return {
      name: "resend",
      configured: true,
      reachable: false,
      error: errorMessage(error),
    };
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Request timed out after ${ms}ms`)),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
