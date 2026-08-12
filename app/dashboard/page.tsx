import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { MonitoringRestClient } from "../../lib/monitoring/cronRunsClient";
import { errorMessage } from "../../lib/monitoring/errorSerializer";
import {
  CRON_JOB_NAMES,
  type CronJobName,
  type CronRunRow,
} from "../../lib/monitoring/types";
import { enforceRateLimit } from "../../lib/rate-limit/apply";
import type { RateLimitConfig } from "../../lib/rate-limit/limiter";

interface AuthUser {
  id: string;
  email?: string;
}

interface DashboardIdea {
  id: string;
  date: string;
  idea_text: string;
  pain_point_summary: string;
  target_user: string;
  build_difficulty: "easy" | "moderate" | "advanced";
  build_summary: string;
  market_demand: "emerging" | "validated" | "strong";
  market_demand_summary: string;
  sources_used: string[];
  rank: number;
}

interface IdeaInterest {
  idea_id: string;
  interested: boolean;
}

interface AuthContext {
  accessToken: string;
  anonKey: string;
  supabaseUrl: string;
  user: AuthUser;
}

const DASHBOARD_RATE_LIMIT: RateLimitConfig = {
  name: "dashboard",
  limit: 30,
  windowSeconds: 60, // 1 minute
};

async function getAuthContext(): Promise<AuthContext | null> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get("painline-access-token")?.value;
  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!accessToken || !supabaseUrl || !anonKey) {
    return null;
  }

  const normalizedUrl = supabaseUrl.replace(/\/$/, "");
  const response = await fetch(`${normalizedUrl}/auth/v1/user`, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`,
    },
    cache: "no-store",
  });

  if (!response.ok) {
    return null;
  }

  const user = (await response.json()) as AuthUser;
  return user.id
    ? { accessToken, anonKey, supabaseUrl: normalizedUrl, user }
    : null;
}

function authenticatedHeaders(auth: AuthContext): Record<string, string> {
  return {
    apikey: auth.anonKey,
    Authorization: `Bearer ${auth.accessToken}`,
    "Content-Type": "application/json",
  };
}

async function loadIdeas(auth: AuthContext): Promise<{
  ideas: DashboardIdea[];
  interestedIdeaIds: Set<string>;
}> {
  const startDate = new Date();
  startDate.setUTCDate(startDate.getUTCDate() - 13);
  const dateFloor = startDate.toISOString().slice(0, 10);
  const ideaParams = new URLSearchParams({
    select:
      "id,date,idea_text,pain_point_summary,target_user,build_difficulty," +
      "build_summary,market_demand,market_demand_summary,sources_used,rank",
    date: `gte.${dateFloor}`,
    order: "date.desc,rank.asc",
  });
  const interestParams = new URLSearchParams({
    select: "idea_id,interested",
    user_id: `eq.${auth.user.id}`,
    interested: "eq.true",
  });
  const [ideasResponse, interestsResponse] = await Promise.all([
    fetch(`${auth.supabaseUrl}/rest/v1/daily_ideas?${ideaParams}`, {
      headers: authenticatedHeaders(auth),
      cache: "no-store",
    }),
    fetch(
      `${auth.supabaseUrl}/rest/v1/user_idea_interest?${interestParams}`,
      {
        headers: authenticatedHeaders(auth),
        cache: "no-store",
      },
    ),
  ]);

  if (!ideasResponse.ok || !interestsResponse.ok) {
    throw new Error("Could not load dashboard ideas");
  }

  const ideas = (await ideasResponse.json()) as DashboardIdea[];
  const interests = (await interestsResponse.json()) as IdeaInterest[];

  return {
    ideas,
    interestedIdeaIds: new Set(
      interests.filter((item) => item.interested).map((item) => item.idea_id),
    ),
  };
}

/** Monitoring client used only for writing dashboard failures and reading cron runs. */
function getMonitoringClient(): MonitoringRestClient | null {
  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return null;
  }
  return new MonitoringRestClient(supabaseUrl, serviceRoleKey);
}

/** Record a dashboard load failure in cron_runs with full error details. */
async function recordDashboardFailure(
  monitor: MonitoringRestClient | null,
  error: unknown,
): Promise<void> {
  if (!monitor) {
    return;
  }
  try {
    await monitor.createFailedCronRun({
      jobName: "dashboard",
      runDate: new Date().toISOString().slice(0, 10),
      startedAt: new Date().toISOString(),
      error,
    });
  } catch (recordError) {
    console.error(
      `[dashboard] Could not record dashboard failure: ${errorMessage(recordError)}`,
    );
  }
}

/** Latest cron run per pipeline job for the status panel; null when unavailable. */
async function loadDashboardDiagnostics(
  monitor: MonitoringRestClient | null,
): Promise<Map<CronJobName, CronRunRow> | null> {
  if (!monitor) {
    return null;
  }
  try {
    return await monitor.fetchLatestRunPerJob();
  } catch (error) {
    console.error(
      `[dashboard] Could not load pipeline diagnostics: ${errorMessage(error)}`,
    );
    return null;
  }
}

function isWithinLast24Hours(timestamp: string): boolean {
  return Date.now() - new Date(timestamp).getTime() < 24 * 60 * 60 * 1000;
}

function formatRelativeTime(timestamp: string): string {
  const minutes = Math.max(
    1,
    Math.round((Date.now() - new Date(timestamp).getTime()) / 60_000),
  );
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return `${Math.round(hours / 24)}d ago`;
}

function PipelineStatus({
  diagnostics,
}: {
  diagnostics: Map<CronJobName, CronRunRow>;
}) {
  return (
    <section style={styles.diagnostics} aria-label="Pipeline status">
      <h2 style={styles.diagnosticsTitle}>Pipeline status</h2>
      <div style={styles.diagnosticsGrid}>
        {CRON_JOB_NAMES.map((jobName) => {
          const run = diagnostics.get(jobName);
          const fresh = run ? isWithinLast24Hours(run.started_at) : false;
          const dotColor = !run
            ? "#8b8376"
            : run.status === "failed"
              ? "#9a4933"
              : fresh
                ? "#3d7a4f"
                : "#d9a441";
          return (
            <div key={jobName} style={styles.diagnosticItem}>
              <span style={{ ...styles.statusDot, background: dotColor }} />
              <div>
                <div style={styles.diagnosticName}>{jobName}</div>
                <div style={styles.muted}>
                  {run
                    ? `${run.status} · ${formatRelativeTime(run.started_at)}`
                    : "No recent run"}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

async function toggleIdeaInterest(formData: FormData): Promise<void> {
  "use server";

  const auth = await getAuthContext();
  if (!auth) {
    redirect("/#subscribe");
  }

  const ideaId = String(formData.get("idea_id") ?? "");
  const interested = formData.get("interested") === "true";
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(ideaId)) {
    throw new Error("Invalid idea id");
  }

  const params = new URLSearchParams({
    on_conflict: "user_id,idea_id",
  });
  const response = await fetch(
    `${auth.supabaseUrl}/rest/v1/user_idea_interest?${params}`,
    {
      method: "POST",
      headers: {
        ...authenticatedHeaders(auth),
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify({
        user_id: auth.user.id,
        idea_id: ideaId,
        interested,
        updated_at: new Date().toISOString(),
      }),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    throw new Error("Could not update idea interest");
  }

  revalidatePath("/dashboard");
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatDate(date: string): string {
  const value = new Date(`${date}T00:00:00Z`);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(value);
}

export default async function DashboardPage() {
  const auth = await getAuthContext();
  if (!auth) {
    redirect("/#subscribe");
  }

  const h = await headers();
  const blocked = await enforceRateLimit(h, DASHBOARD_RATE_LIMIT, {
    userId: auth.user.id,
  });
  if (blocked) {
    return (
      <main style={styles.page}>
        <header style={styles.header}>
          <div>
            <a href="/" style={styles.brand}>Painline</a>
            <h1 style={styles.heading}>Slow down</h1>
            <p style={styles.muted}>You're refreshing too quickly. Please wait a moment.</p>
          </div>
          <div style={styles.account}>{auth.user.email ?? "Signed in"}</div>
        </header>
      </main>
    );
  }

  const monitor = getMonitoringClient();
  const [dashboardData, diagnostics] = await Promise.all([
    loadIdeas(auth).catch(async (error) => {
      await recordDashboardFailure(monitor, error);
      return null;
    }),
    loadDashboardDiagnostics(monitor),
  ]);

  const header = (
    <header style={styles.header}>
      <div>
        <a href="/" style={styles.brand}>Painline</a>
        <h1 style={styles.heading}>Your daily ideas</h1>
        <p style={styles.muted}>The last 14 days, newest first.</p>
      </div>
      <div style={styles.account}>{auth.user.email ?? "Signed in"}</div>
    </header>
  );

  if (!dashboardData) {
    return (
      <main style={styles.page}>
        {header}
        {diagnostics && <PipelineStatus diagnostics={diagnostics} />}
        <section style={styles.stateCard}>
          <h1 style={styles.stateTitle}>Couldn’t load your ideas</h1>
          <p style={styles.muted}>
            Please refresh in a moment. If this continues, check the pipeline
            status above.
          </p>
        </section>
      </main>
    );
  }

  return (
    <main style={styles.page}>
      {header}
      {diagnostics && <PipelineStatus diagnostics={diagnostics} />}
      {dashboardData.ideas.length === 0 ? (
        <section style={styles.stateCard}>
          <h2 style={styles.stateTitle}>No ideas yet</h2>
          <p style={styles.muted}>Your first briefing will appear here after the next daily run.</p>
        </section>
      ) : (
        <section style={styles.grid} aria-label="Daily startup ideas">
          {dashboardData.ideas.map((idea) => {
            const isInterested = dashboardData.interestedIdeaIds.has(idea.id);

            return (
              <article key={idea.id} style={styles.card}>
                <div style={styles.cardMeta}>
                  <span>{formatDate(idea.date)}</span>
                  <span>#{idea.rank}</span>
                </div>

                <div style={styles.label}>Pain point</div>
                <h2 style={styles.cardTitle}>{idea.pain_point_summary}</h2>

                <div style={styles.ideaBlock}>
                  <div style={styles.label}>The idea</div>
                  <p style={styles.ideaText}>{idea.idea_text}</p>
                </div>

                <div style={styles.assessmentGrid}>
                  <div style={styles.assessmentItem}>
                    <div style={styles.label}>Build difficulty</div>
                    <strong style={styles.assessmentValue}>
                      {titleCase(idea.build_difficulty)}
                    </strong>
                    <p style={styles.assessmentText}>{idea.build_summary}</p>
                  </div>
                  <div style={styles.assessmentItem}>
                    <div style={styles.label}>Market demand</div>
                    <strong style={styles.assessmentValue}>
                      {titleCase(idea.market_demand)}
                    </strong>
                    <p style={styles.assessmentText}>{idea.market_demand_summary}</p>
                  </div>
                </div>

                <div style={styles.label}>Target audience</div>
                <p style={styles.targetUser}>{idea.target_user}</p>

                <div style={styles.cardFooter}>
                  <span style={styles.sources}>
                    {Array.isArray(idea.sources_used)
                      ? idea.sources_used.join(" · ")
                      : ""}
                  </span>
                  <form action={toggleIdeaInterest}>
                    <input type="hidden" name="idea_id" value={idea.id} />
                    <input
                      type="hidden"
                      name="interested"
                      value={String(!isInterested)}
                    />
                    <button
                      type="submit"
                      aria-pressed={isInterested}
                      style={{
                        ...styles.interestButton,
                        ...(isInterested ? styles.interestButtonActive : {}),
                      }}
                    >
                      {isInterested ? "★ Interested" : "☆ Mark interested"}
                    </button>
                  </form>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </main>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    background: "#f3ecdc",
    color: "#211e19",
    padding: "32px clamp(16px, 4vw, 56px) 64px",
    fontFamily: "Arial, sans-serif",
  },
  header: {
    maxWidth: "1120px",
    margin: "0 auto 32px",
    paddingBottom: "24px",
    borderBottom: "1px solid rgba(33, 30, 25, 0.35)",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: "20px",
  },
  brand: {
    color: "#211e19",
    fontFamily: "Georgia, serif",
    fontSize: "20px",
    fontWeight: 700,
    textDecoration: "none",
  },
  heading: {
    margin: "24px 0 6px",
    fontFamily: "Georgia, serif",
    fontSize: "clamp(32px, 5vw, 52px)",
    fontWeight: 400,
    lineHeight: 1,
  },
  muted: {
    margin: 0,
    color: "#70695e",
    fontSize: "14px",
    lineHeight: 1.6,
  },
  account: {
    color: "#70695e",
    fontSize: "12px",
    paddingTop: "4px",
    wordBreak: "break-word",
    textAlign: "right",
  },
  grid: {
    width: "100%",
    maxWidth: "1120px",
    margin: "0 auto",
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))",
    gap: "18px",
    alignItems: "start",
  },
  card: {
    background: "#f8f2e7",
    border: "1px solid rgba(33, 30, 25, 0.28)",
    padding: "20px",
  },
  cardMeta: {
    display: "flex",
    justifyContent: "space-between",
    marginBottom: "24px",
    color: "#8b8376",
    fontFamily: "monospace",
    fontSize: "11px",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
  },
  label: {
    color: "#9a4933",
    fontFamily: "monospace",
    fontSize: "10px",
    textTransform: "uppercase",
    letterSpacing: "0.12em",
    marginBottom: "6px",
  },
  cardTitle: {
    margin: "0 0 20px",
    fontFamily: "Georgia, serif",
    fontSize: "22px",
    fontWeight: 400,
    lineHeight: 1.3,
  },
  ideaBlock: {
    borderLeft: "2px solid #d8cfbd",
    paddingLeft: "12px",
    marginBottom: "18px",
  },
  ideaText: {
    margin: 0,
    color: "#39352f",
    fontSize: "14px",
    lineHeight: 1.55,
    whiteSpace: "pre-line",
  },
  assessmentGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
    gap: "1px",
    marginBottom: "18px",
    border: "1px solid rgba(33, 30, 25, 0.14)",
    background: "rgba(33, 30, 25, 0.14)",
  },
  assessmentItem: {
    padding: "12px",
    background: "#f1e9da",
  },
  assessmentValue: {
    display: "block",
    marginBottom: "6px",
    fontFamily: "Georgia, serif",
    fontSize: "18px",
    fontWeight: 400,
  },
  assessmentText: {
    margin: 0,
    color: "#5c554b",
    fontSize: "12px",
    lineHeight: 1.5,
  },
  targetUser: {
    margin: 0,
    color: "#5c554b",
    fontSize: "14px",
    lineHeight: 1.5,
  },
  cardFooter: {
    marginTop: "22px",
    paddingTop: "14px",
    borderTop: "1px solid rgba(33, 30, 25, 0.14)",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "12px",
  },
  sources: {
    color: "#8b8376",
    fontSize: "10px",
    lineHeight: 1.4,
  },
  interestButton: {
    border: "1px solid #81796d",
    background: "transparent",
    color: "#514c44",
    padding: "8px 10px",
    cursor: "pointer",
    fontSize: "11px",
    whiteSpace: "nowrap",
  },
  interestButtonActive: {
    background: "#211e19",
    borderColor: "#211e19",
    color: "#f3ecdc",
  },
  stateCard: {
    maxWidth: "620px",
    margin: "80px auto",
    padding: "32px",
    textAlign: "center",
    border: "1px solid rgba(33, 30, 25, 0.28)",
    background: "#f8f2e7",
  },
  stateTitle: {
    margin: "0 0 10px",
    fontFamily: "Georgia, serif",
    fontSize: "28px",
    fontWeight: 400,
  },
  diagnostics: {
    maxWidth: "1120px",
    margin: "0 auto 28px",
    padding: "16px 20px",
    border: "1px solid rgba(33, 30, 25, 0.28)",
    background: "#f8f2e7",
  },
  diagnosticsTitle: {
    margin: "0 0 12px",
    fontFamily: "Georgia, serif",
    fontSize: "16px",
    fontWeight: 400,
    color: "#4d473e",
  },
  diagnosticsGrid: {
    display: "flex",
    flexWrap: "wrap",
    gap: "20px",
  },
  diagnosticItem: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    minWidth: "150px",
  },
  statusDot: {
    width: "10px",
    height: "10px",
    borderRadius: "50%",
    flexShrink: 0,
  },
  diagnosticName: {
    fontFamily: "monospace",
    fontSize: "12px",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    marginBottom: "2px",
  },
} as const;
