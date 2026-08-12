"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

interface LandingUser {
  email: string | null;
}

interface LandingIdea {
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

interface BriefingResponse {
  date?: string;
  ideas?: LandingIdea[];
  error?: string;
}

const SOURCES = [
  ["HN", "Hacker News"],
  ["GH", "GitHub"],
  ["PH", "Product Hunt"],
  ["SO", "Stack Overflow"],
  ["RD", "Reddit"],
] as const;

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

function readableDate(date: string): string {
  const value = new Date(`${date}T00:00:00Z`);
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(value);
}

function sourceNames(sources: string[] | null): string {
  if (!Array.isArray(sources)) return "";
  return [...new Set(sources)].map((source) => SOURCE_LABELS[source] ?? source).join(" · ");
}

async function responsePayload(response: Response): Promise<Record<string, unknown>> {
  return response.json().catch(() => ({})) as Promise<Record<string, unknown>>;
}

export default function LandingPage({ initialUser }: { initialUser: LandingUser | null }) {
  const [user, setUser] = useState<LandingUser | null>(initialUser);
  const [authMode, setAuthMode] = useState<"signup" | "signin">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authStatus, setAuthStatus] = useState("");
  const [authStatusType, setAuthStatusType] = useState<"" | "success" | "error">("");
  const [authPending, setAuthPending] = useState(false);
  const [ideas, setIdeas] = useState<LandingIdea[]>([]);
  const [briefingDate, setBriefingDate] = useState("");
  const [ideasStatus, setIdeasStatus] = useState("");
  const [ideasLoading, setIdeasLoading] = useState(Boolean(initialUser));
  const [scrollProgress, setScrollProgress] = useState(0);
  const [editionDate, setEditionDate] = useState("Today’s edition");
  const [liveClock, setLiveClock] = useState("Connecting");
  const [activeSource, setActiveSource] = useState(0);
  const [activeStage, setActiveStage] = useState(0);
  const mainRef = useRef<HTMLElement>(null);

  const loadIdeas = useCallback(async () => {
    setIdeasLoading(true);
    setIdeasStatus("");
    try {
      const response = await fetch("/api/ideas/today", { cache: "no-store" });
      const payload = (await response.json().catch(() => ({}))) as BriefingResponse;
      if (!response.ok) {
        setIdeas([]);
        setIdeasStatus(payload.error ?? "Your first briefing is being prepared.");
        return;
      }
      setIdeas(payload.ideas ?? []);
      setBriefingDate(payload.date ?? "");
    } catch {
      setIdeasStatus("Could not load the briefing. Please try again shortly.");
    } finally {
      setIdeasLoading(false);
    }
  }, []);

  useEffect(() => {
    setEditionDate(
      new Intl.DateTimeFormat("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
      }).format(new Date()),
    );

    const updateLiveState = () => {
      setLiveClock(
        new Intl.DateTimeFormat("en-US", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }).format(new Date()),
      );
      setActiveSource((current) => (current + 1) % SOURCES.length);
      setActiveStage((current) => (current + 1) % 4);
    };
    updateLiveState();
    const liveTimer = window.setInterval(updateLiveState, 1_600);

    const updateProgress = () => {
      const available = document.documentElement.scrollHeight - window.innerHeight;
      setScrollProgress(available > 0 ? window.scrollY / available : 0);
    };
    const updatePointerGlow = (event: PointerEvent) => {
      const x = `${(event.clientX / window.innerWidth) * 100}%`;
      const y = `${(event.clientY / window.innerHeight) * 100}%`;
      mainRef.current?.style.setProperty("--pointer-x", x);
      mainRef.current?.style.setProperty("--pointer-y", y);
    };

    updateProgress();
    window.addEventListener("scroll", updateProgress, { passive: true });
    window.addEventListener("pointermove", updatePointerGlow, { passive: true });

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) entry.target.classList.add("is-visible");
        }
      },
      { threshold: 0.12 },
    );
    document.querySelectorAll(".reveal").forEach((element) => observer.observe(element));

    return () => {
      window.clearInterval(liveTimer);
      window.removeEventListener("scroll", updateProgress);
      window.removeEventListener("pointermove", updatePointerGlow);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (user) void loadIdeas();
  }, [loadIdeas, user]);

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = fragment.get("access_token");
    const authError = fragment.get("error_description");
    if (!accessToken && !authError) return;

    window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
    if (authError) {
      setAuthStatus(decodeURIComponent(authError));
      setAuthStatusType("error");
      return;
    }

    const intent = new URLSearchParams(window.location.search).get("intent");
    const isSignin = intent === "signin";
    setAuthPending(true);
    setAuthStatus(isSignin ? "Signing you in…" : "Activating your briefing…");

    void fetch(isSignin ? "/api/auth/session" : "/api/auth/subscribe", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    })
      .then(async (response) => {
        const payload = await responsePayload(response);
        if (!response.ok) throw new Error(String(payload.error ?? "Could not activate your account"));
        const activatedEmail = typeof payload.email === "string" ? payload.email : null;
        setUser({ email: activatedEmail });
        setAuthStatus("You’re in. Loading today’s opportunities…");
        setAuthStatusType("success");
        window.setTimeout(() => document.querySelector("#today")?.scrollIntoView({ behavior: "smooth" }), 100);
      })
      .catch((error: unknown) => {
        setAuthStatus(error instanceof Error ? error.message : "Could not activate your account");
        setAuthStatusType("error");
      })
      .finally(() => setAuthPending(false));
  }, []);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!email.trim() || !password) return;
    setAuthPending(true);
    setAuthStatus(authMode === "signup" ? "Creating your account…" : "Signing you in…");
    setAuthStatusType("");

    try {
      const response = await fetch(`/api/auth/${authMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const payload = await responsePayload(response);
      if (!response.ok) throw new Error(String(payload.error ?? "Authentication failed"));
      setAuthStatus(String(payload.message ?? "Authentication successful."));
      setAuthStatusType("success");
      setEmail("");
      setPassword("");
      window.location.assign(typeof payload.redirectTo === "string" ? payload.redirectTo : "/dashboard");
    } catch (error) {
      setAuthStatus(error instanceof Error ? error.message : "Something went wrong. Try again.");
      setAuthStatusType("error");
    } finally {
      setAuthPending(false);
    }
  }

  async function signOut() {
    await fetch("/api/auth/signout", { method: "POST" }).catch(() => undefined);
    setUser(null);
    setIdeas([]);
    setBriefingDate("");
    setAuthStatus("You’ve been signed out.");
    setAuthStatusType("success");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <>
      <div className="scroll-progress" style={{ transform: `scaleX(${scrollProgress})` }} />
      <header className="site-header glass-header">
        <nav className="nav shell" aria-label="Main navigation">
          <a className="brand" href="#top" aria-label="Painline home">
            <span className="brand-mark">P</span>
            <span className="brand-name">Painline</span>
            <span className="brand-tagline">The founder’s daily briefing</span>
          </a>
          <div className="nav-links">
            <a className="nav-secondary" href="#method">Method</a>
            <a className="nav-secondary" href="#sample">Sample</a>
            <a href="/library">Library</a>
            {user ? (
              <>
                <a href="/dashboard">Dashboard</a>
                <button type="button" className="nav-signout" onClick={signOut}>Sign out</button>
              </>
            ) : (
              <>
                <a href="/signin">Sign in</a>
                <a className="button button-small" href="#subscribe">Get the briefing</a>
              </>
            )}
          </div>
        </nav>
      </header>

      <main id="top" ref={mainRef} className="dynamic-landing">
        <section className="hero shell">
          <div className="hero-copy hero-entrance">
            <p className="issue-line">
              <span className="issue-dot" aria-hidden="true" />
              Daily intelligence · <span>{editionDate}</span>
            </p>
            <h1>
              <span>Five startup ideas.</span>
              <em>Mined from where</em>
              <span>the internet</span>
              <span>complains.</span>
            </h1>
            <p className="hero-description">
              Painline reads real frustration across the internet while you sleep,
              finds repeated problems, and turns the strongest signals into five
              practical opportunities—ranked from easiest to hardest to build.
            </p>

            {user ? (
              <div className="signed-in-hero">
                <div className="user-pulse"><span /> Briefing active</div>
                <p>{user.email ? `Welcome back, ${user.email}.` : "Welcome back."}</p>
                <a className="button button-primary" href="#today">Read today’s ideas</a>
                <a className="text-link" href="/library">Open your library <span>→</span></a>
              </div>
            ) : (
              <div className="hero-actions" id="subscribe">
                <div className="auth-tabs" role="tablist" aria-label="Sign up or sign in">
                  {(["signup", "signin"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="tab"
                      className={`auth-tab ${authMode === mode ? "active" : ""}`}
                      aria-selected={authMode === mode}
                      onClick={() => {
                        setAuthMode(mode);
                        setAuthStatus("");
                      }}
                    >
                      {mode === "signup" ? "Start free" : "Sign in"}
                    </button>
                  ))}
                </div>
                <form className="signup-form auth-panel active" onSubmit={submitAuth}>
                  <label className="sr-only" htmlFor="landing-email">Email address</label>
                  <input
                    id="landing-email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    required
                  />
                  <label className="sr-only" htmlFor="landing-password">Password</label>
                  <input
                    id="landing-password"
                    type="password"
                    autoComplete={authMode === "signup" ? "new-password" : "current-password"}
                    placeholder="Password (minimum 8 characters)"
                    minLength={8}
                    maxLength={72}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    required
                  />
                  <button className="button button-primary" type="submit" disabled={authPending}>
                    {authPending ? "Please wait…" : authMode === "signup" ? "Create account" : "Sign in"}
                  </button>
                </form>
                <a className="text-link" href="#sample">Explore a sample <span>→</span></a>
                <p className={`signup-status ${authStatusType}`} role="status" aria-live="polite">
                  {authStatus}
                </p>
              </div>
            )}
          </div>

          <aside className="signal-console hero-entrance-delay" aria-label="Painline signal network">
            <div className="console-topline">
              <span>Signal network · {liveClock}</span>
              <span className="live"><i /> Listening now</span>
            </div>
            <div className="console-orbit" aria-hidden="true">
              <div className="orbit-ring orbit-one" />
              <div className="orbit-ring orbit-two" />
              <div className="orbit-core">P</div>
            </div>
            <div className="source-stack">
              {SOURCES.map(([short, label], index) => (
                <div
                  className={`source-row ${activeSource === index ? "is-scanning" : ""}`}
                  key={short}
                  style={{ animationDelay: `${index * 90}ms` }}
                >
                  <span className="source-icon">{short}</span>
                  <span>{label}</span>
                  <span className="source-wave"><i /><i /><i /><i /></span>
                  <span className="source-state">{activeSource === index ? "Reading" : "Active"}</span>
                </div>
              ))}
            </div>
            <div className="console-footer">
              {["Listen", "Cluster", "Score", "Brief"].map((stage, index) => (
                <span className={activeStage === index ? "is-active" : ""} key={stage}>
                  {stage}{index < 3 && <b>→</b>}
                </span>
              ))}
            </div>
          </aside>
        </section>

        <section className="source-marquee" aria-label="Sources monitored">
          <div className="marquee-track">
            {[...SOURCES, ...SOURCES].map(([short, label], index) => (
              <span key={`${short}-${index}`}><b>{short}</b>{label}<i>•</i></span>
            ))}
          </div>
        </section>

        {user && (
          <section className="today shell reveal" id="today" aria-labelledby="today-title">
            <p className="section-kicker">Your latest briefing</p>
            <div className="today-head">
              <div>
                <h2 id="today-title">Five opportunities, ready to explore.</h2>
                {briefingDate && <p className="muted-line">{readableDate(briefingDate)}</p>}
              </div>
              <a className="text-link" href="/library">Browse every briefing <span>→</span></a>
            </div>
            {ideasLoading ? (
              <div className="ideas-skeleton" aria-label="Loading your briefing">
                {[1, 2, 3].map((item) => <div key={item}><i /><i /><i /></div>)}
              </div>
            ) : ideas.length ? (
              <div className="today-grid">
                {ideas.map((idea) => (
                  <article className="idea-card interactive-card" key={idea.id}>
                    <div className="idea-card-meta">
                      <span className="idea-card-rank">Opportunity {String(idea.rank).padStart(2, "0")}</span>
                      <span>{sourceNames(idea.sources_used)}</span>
                    </div>
                    <div className="idea-card-label">Observed pain</div>
                    <h3 className="idea-card-title">{idea.pain_point_summary}</h3>
                    <div className="idea-card-block">
                      <div className="idea-card-label">The opportunity</div>
                      <p className="idea-card-text">{idea.idea_text}</p>
                    </div>
                    <div className="idea-assessment-grid">
                      <div><span className="idea-card-label">Build</span><strong>{titleCase(idea.build_difficulty)}</strong><p>{idea.build_summary}</p></div>
                      <div><span className="idea-card-label">Demand</span><strong>{titleCase(idea.market_demand)}</strong><p>{idea.market_demand_summary}</p></div>
                    </div>
                    <div className="idea-card-label">Target audience</div>
                    <p className="idea-card-target">{idea.target_user}</p>
                  </article>
                ))}
              </div>
            ) : (
              <div className="empty-briefing"><span>05</span><p>{ideasStatus || "Your first briefing is being prepared."}</p></div>
            )}
          </section>
        )}

        <section className="method shell reveal" id="method">
          <p className="section-kicker">The intelligence loop</p>
          <div className="section-heading-row">
            <h2>Signal, not noise.</h2>
            <p>Thousands of conversations become five decisions worth your attention.</p>
          </div>
          <div className="method-grid dynamic-method">
            {[
              ["01", "Listen", "Continuously watch the places where builders and customers explain what is broken."],
              ["02", "Understand", "Group repeated frustrations, remove duplicates, and preserve the evidence behind each signal."],
              ["03", "Prioritize", "Score urgency, repetition, source diversity, market demand, and realistic build complexity."],
              ["04", "Deliver", "Turn the five clearest opportunities into one calm, useful daily briefing."],
            ].map(([number, title, copy]) => (
              <article className="method-card" key={number}>
                <span>{number}</span><h3>{title}</h3><p>{copy}</p><i aria-hidden="true">↗</i>
              </article>
            ))}
          </div>
        </section>

        <section className="sample shell reveal" id="sample">
          <div className="sample-lead">
            <p className="section-kicker">Inside a Painline idea</p>
            <h2>A returns desk built for small Shopify teams.</h2>
            <div className="sample-rank">Sample opportunity <strong>01</strong></div>
          </div>
          <div className="sample-copy sample-panel">
            <div className="sample-signal"><span /> Repeated problem across three communities</div>
            <p>Merchants lose hours coordinating returns across email, spreadsheets, and carrier portals. One focused workspace can automate approvals, labels, exchanges, and updates.</p>
            <dl className="sample-assessments">
              <div><dt>Build difficulty</dt><dd><strong>Moderate</strong> — one merchant workflow plus Shopify and carrier integrations.</dd></div>
              <div><dt>Market demand</dt><dd><strong>Strong</strong> — repeated, costly operational pain with clear buying users.</dd></div>
              <div><dt>Target audience</dt><dd>Small Shopify teams processing returns manually.</dd></div>
            </dl>
            <a className="text-link" href="#subscribe">Get all five tomorrow <span>→</span></a>
          </div>
        </section>

        <section className="final-cta reveal">
          <div className="shell final-cta-inner">
            <p className="section-kicker">Tomorrow’s opportunity is already being discussed</p>
            <h2>Let Painline find it for you.</h2>
            {user ? (
              <a className="button button-primary" href="/library">Explore your library</a>
            ) : (
              <a className="button button-primary" href="#subscribe">Start your free briefing</a>
            )}
          </div>
        </section>
      </main>

      <footer className="footer shell">
        <div className="brand"><span className="brand-mark">P</span><span className="brand-name">Painline</span></div>
        <p>Five ideas. One useful email. Every morning.</p>
        <p>© {new Date().getFullYear()} Painline</p>
      </footer>
    </>
  );
}
