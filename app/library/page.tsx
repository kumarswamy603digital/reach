import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getServerUser } from "../../lib/auth/session";
import SignOutButton from "../components/SignOutButton";
import ShareIdeaButton from "../components/ShareIdeaButton";

export const metadata = {
  title: "Library — Painline",
  description: "Every past Painline briefing, organized by day.",
};

export const dynamic = "force-dynamic";

interface LibraryIdea {
  id: string;
  date: string;
  idea_text: string;
  pain_point_summary: string;
  target_user: string;
  build_difficulty: "easy" | "moderate" | "advanced";
  build_summary: string;
  market_demand: "emerging" | "validated" | "strong";
  market_demand_summary: string;
  sources_used: string[] | null;
  rank: number;
}

const SOURCE_LABELS: Record<string, string> = {
  reddit: "Reddit",
  hn: "Hacker News",
  github: "GitHub",
  producthunt: "Product Hunt",
  stackoverflow: "Stack Overflow",
};

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatDate(date: string): string {
  const value = new Date(`${date}T00:00:00Z`);
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(value);
}

function formatDateShort(date: string): string {
  const value = new Date(`${date}T00:00:00Z`);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(value);
}

function sourceNames(sources: string[] | null): string {
  if (!Array.isArray(sources)) {
    return "";
  }
  return [...new Set(sources)]
    .map((source) => SOURCE_LABELS[source] ?? source)
    .join(" · ");
}

async function loadLibrary(accessToken: string): Promise<{
  grouped: Map<string, LibraryIdea[]>;
  totalDays: number;
  totalIdeas: number;
}> {
  const supabaseUrl =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey =
    process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !anonKey) {
    throw new Error("Supabase is not configured");
  }

  const params = new URLSearchParams({
    select:
      "id,date,idea_text,pain_point_summary,target_user,build_difficulty," +
      "build_summary,market_demand,market_demand_summary,sources_used,rank",
    order: "date.desc,rank.asc",
  });

  const response = await fetch(
    `${supabaseUrl.replace(/\/$/, "")}/rest/v1/daily_ideas?${params.toString()}`,
    {
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
    },
  );

  if (!response.ok) {
    throw new Error(`Could not load the library (${response.status})`);
  }

  const rows = (await response.json()) as LibraryIdea[];
  const grouped = new Map<string, LibraryIdea[]>();

  for (const idea of rows) {
    const day = grouped.get(idea.date) ?? [];
    day.push(idea);
    grouped.set(idea.date, day);
  }

  return { grouped, totalDays: grouped.size, totalIdeas: rows.length };
}

export default async function LibraryPage() {
  const user = await getServerUser();
  if (!user) {
    redirect("/signin");
  }

  const cookieStore = await cookies();
  const accessToken = cookieStore.get("painline-access-token")?.value;

  let grouped: Map<string, LibraryIdea[]> | null = null;
  let totalIdeas = 0;
  let totalDays = 0;
  let loadError: string | null = null;

  if (accessToken) {
    try {
      const result = await loadLibrary(accessToken);
      grouped = result.grouped;
      totalIdeas = result.totalIdeas;
      totalDays = result.totalDays;
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
    }
  }

  const dates = grouped ? [...grouped.keys()] : [];

  const header = (
    <header className="library-header" style={styles.header}>
      <div>
        <a href="/" style={styles.brand}>Painline</a>
        <h1 style={styles.heading}>The Library</h1>
        {totalDays > 0 && (
          <p style={styles.muted}>
            {totalIdeas} {totalIdeas === 1 ? "idea" : "ideas"} across{" "}
            {totalDays} {totalDays === 1 ? "day" : "days"}, newest first
          </p>
        )}
      </div>
      <nav className="library-nav" style={styles.nav} aria-label="Account navigation">
        <a href="/" style={styles.navLink}>Home</a>
        <a href="/dashboard" style={styles.navLink}>Dashboard</a>
        <span style={styles.navCurrent}>Library</span>
        <span style={styles.account}>{user.email ?? "Signed in"}</span>
        <SignOutButton
          style={{
            border: "1px solid #81796d",
            background: "transparent",
            color: "#514c44",
            padding: "6px 10px",
            fontSize: "11px",
            fontFamily: "monospace",
            cursor: "pointer",
          }}
        />
      </nav>
    </header>
  );

  if (loadError) {
    return (
      <main className="library-page" style={styles.page}>
        {header}
        <section style={styles.stateCard}>
          <h2 style={styles.stateTitle}>Couldn’t load the library</h2>
          <p style={styles.muted}>Please refresh in a moment.</p>
        </section>
      </main>
    );
  }

  if (!grouped || grouped.size === 0) {
    return (
      <main className="library-page" style={styles.page}>
        {header}
        <section style={styles.stateCard}>
          <h2 style={styles.stateTitle}>No briefings yet</h2>
          <p style={styles.muted}>
            Your first briefing will appear here after the next daily run.
          </p>
        </section>
      </main>
    );
  }

  return (
    <main id="top" className="library-page" style={styles.page}>
      {header}

      <div className="library-layout" style={styles.layout}>
        {/* Sidebar: date navigation */}
        <aside className="library-sidebar" style={styles.sidebar} aria-label="Date navigation">
          <h3 style={styles.sidebarTitle}>Jump to date</h3>
          <ul style={styles.sidebarList}>
            {dates.map((date) => (
              <li key={date}>
                <a href={`#date-${date}`} style={styles.sidebarLink}>
                  <span style={styles.sidebarDate}>{formatDateShort(date)}</span>
                  <span style={styles.sidebarCount}>
                    {(grouped!.get(date) ?? []).length}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </aside>

        {/* Main content: briefings by day */}
        <div style={styles.main} aria-label="Briefings by day">
          {[...grouped.entries()].map(([date, ideas]) => (
            <section
              key={date}
              id={`date-${date}`}
              style={styles.daySection}
              aria-label={formatDate(date)}
            >
              <header style={styles.dayHeader}>
                <div>
                  <h2 style={styles.dayTitle}>{formatDate(date)}</h2>
                  <span style={styles.dayCount}>
                    {ideas.length} {ideas.length === 1 ? "idea" : "ideas"}
                  </span>
                </div>
                <a href="#top" style={styles.backToTop} aria-label="Back to top">
                  ↑ Top
                </a>
              </header>

              <div className="library-day-cards" style={styles.dayCards}>
                {ideas.map((idea) => (
                  <article className="library-card" key={idea.id} style={styles.card}>
                    <div style={styles.cardMeta}>
                      <span style={styles.rank}>#{idea.rank}</span>
                      {idea.sources_used?.length ? (
                        <span style={styles.sources}>
                          {sourceNames(idea.sources_used)}
                        </span>
                      ) : null}
                    </div>

                    <div style={styles.label}>Pain point</div>
                    <h3 style={styles.cardTitle}>{idea.pain_point_summary}</h3>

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
                        <p style={styles.assessmentText}>
                          {idea.market_demand_summary}
                        </p>
                      </div>
                    </div>

                    <div style={styles.label}>Target audience</div>
                    <p style={styles.targetUser}>{idea.target_user}</p>

                    <ShareIdeaButton
                      idea={{
                        date: formatDate(idea.date),
                        ideaText: idea.idea_text,
                        painPoint: idea.pain_point_summary,
                        targetUser: idea.target_user,
                        buildDifficulty: titleCase(idea.build_difficulty),
                        buildSummary: idea.build_summary,
                        marketDemand: titleCase(idea.market_demand),
                        marketDemandSummary: idea.market_demand_summary,
                        sources: sourceNames(idea.sources_used),
                      }}
                    />
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}

const styles = {
  page: {
    minHeight: "100vh",
    background: "#f3ecdc",
    color: "#211e19",
    padding: "32px clamp(16px, 3vw, 48px) 64px",
    fontFamily: "Arial, sans-serif",
    scrollBehavior: "smooth",
  },
  header: {
    maxWidth: "1440px",
    margin: "0 auto 28px",
    paddingBottom: "20px",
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
    margin: "20px 0 6px",
    fontFamily: "Georgia, serif",
    fontSize: "clamp(28px, 4vw, 48px)",
    fontWeight: 400,
    lineHeight: 1,
  },
  muted: {
    margin: 0,
    color: "#70695e",
    fontSize: "14px",
    lineHeight: 1.6,
  },
  nav: {
    display: "flex",
    alignItems: "center",
    gap: "16px",
    flexWrap: "wrap",
    justifyContent: "flex-end",
  },
  navLink: {
    color: "#211e19",
    fontSize: "12px",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
  },
  navCurrent: {
    color: "#9a4933",
    fontSize: "12px",
    fontWeight: 700,
  },
  account: {
    color: "#70695e",
    fontSize: "12px",
    wordBreak: "break-word",
    maxWidth: "180px",
  },
  layout: {
    display: "grid",
    gridTemplateColumns: "200px 1fr",
    gap: "40px",
    maxWidth: "1440px",
    margin: "0 auto",
    alignItems: "start",
  },
  sidebar: {
    position: "sticky",
    top: "32px",
    padding: "20px 18px",
    border: "1px solid rgba(33, 30, 25, 0.28)",
    background: "#f8f2e7",
    maxHeight: "calc(100vh - 100px)",
    overflowY: "auto",
  },
  sidebarTitle: {
    margin: "0 0 14px",
    fontFamily: "monospace",
    fontSize: "11px",
    textTransform: "uppercase",
    letterSpacing: "0.12em",
    color: "#9a4933",
  },
  sidebarList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  sidebarLink: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "6px 8px",
    color: "#211e19",
    textDecoration: "none",
    fontSize: "12px",
    borderRadius: "2px",
    transition: "background 120ms ease",
  },
  sidebarDate: {
    fontFamily: "monospace",
    fontSize: "11px",
    letterSpacing: "0.04em",
  },
  sidebarCount: {
    fontFamily: "monospace",
    fontSize: "10px",
    color: "#8b8376",
    backgroundColor: "rgba(33, 30, 25, 0.06)",
    padding: "1px 6px",
    borderRadius: "3px",
  },
  main: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "48px",
  },
  daySection: {
    scrollMarginTop: "32px",
  },
  dayHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-end",
    gap: "16px",
    paddingBottom: "14px",
    marginBottom: "18px",
    borderBottom: "1px solid rgba(33, 30, 25, 0.28)",
  },
  dayTitle: {
    margin: "0 0 4px",
    fontFamily: "Georgia, serif",
    fontSize: "clamp(22px, 3.5vw, 32px)",
    fontWeight: 400,
    lineHeight: 1.2,
    scrollMarginTop: "32px",
  },
  dayCount: {
    color: "#8b8376",
    fontFamily: "monospace",
    fontSize: "11px",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    whiteSpace: "nowrap",
  },
  backToTop: {
    color: "#8b8376",
    fontFamily: "monospace",
    fontSize: "10px",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    textDecoration: "none",
    whiteSpace: "nowrap",
    padding: "2px 0",
    transition: "color 120ms ease",
  },
  dayCards: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 320px), 1fr))",
    gap: "16px",
    alignItems: "start",
  },
  card: {
    background: "#f8f2e7",
    border: "1px solid rgba(33, 30, 25, 0.28)",
    padding: "18px",
  },
  cardMeta: {
    display: "flex",
    justifyContent: "space-between",
    gap: "10px",
    marginBottom: "16px",
    color: "#8b8376",
    fontFamily: "monospace",
    fontSize: "10px",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
  },
  rank: {
    color: "#9a4933",
  },
  sources: {
    textAlign: "right",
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
    margin: "0 0 16px",
    fontFamily: "Georgia, serif",
    fontSize: "20px",
    fontWeight: 400,
    lineHeight: 1.3,
  },
  ideaBlock: {
    borderLeft: "2px solid #d8cfbd",
    paddingLeft: "12px",
    marginBottom: "14px",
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
    gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
    gap: "1px",
    marginBottom: "14px",
    border: "1px solid rgba(33, 30, 25, 0.14)",
    background: "rgba(33, 30, 25, 0.14)",
  },
  assessmentItem: {
    padding: "11px",
    background: "#f1e9da",
  },
  assessmentValue: {
    display: "block",
    marginBottom: "5px",
    fontFamily: "Georgia, serif",
    fontSize: "17px",
    fontWeight: 400,
  },
  assessmentText: {
    margin: 0,
    color: "#5c554b",
    fontSize: "12px",
    lineHeight: 1.45,
  },
  targetUser: {
    margin: 0,
    color: "#5c554b",
    fontSize: "14px",
    lineHeight: 1.5,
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
} as const;
