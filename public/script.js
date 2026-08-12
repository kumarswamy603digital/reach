// ── Utilities ────────────────────────────────────────────────────────────────

const now = new Date();
const currentYear = now.getFullYear();
const yearElement = document.querySelector("#year");
if (yearElement) {
  yearElement.textContent = String(currentYear);
}

const issueDateElement = document.querySelector("#issue-date");
if (issueDateElement) {
  issueDateElement.dateTime = now.toISOString().slice(0, 10);
  issueDateElement.textContent = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(now);
}

async function responseBody(response) {
  try { return await response.json(); } catch { return {}; }
}

const SOURCE_LABELS = {
  reddit: "Reddit",
  hn: "Hacker News",
  github: "GitHub",
  producthunt: "Product Hunt",
  stackoverflow: "Stack Overflow",
};

function sourceNames(sources) {
  if (!Array.isArray(sources) || sources.length === 0) return "";
  return [...new Set(sources)]
    .map((s) => SOURCE_LABELS[s] || s)
    .join(" · ");
}

function formatDate(dateStr) {
  const value = new Date(dateStr + "T00:00:00Z");
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(value);
}

// ── DOM elements ────────────────────────────────────────────────────────────

const signupStatus = document.querySelector("#signup-status");
const signupForm = document.querySelector("#signup-form");
const signinForm = document.querySelector("#signin-form");
const todaySection = document.querySelector("#today");
const todayGrid = document.querySelector("#today-grid");
const todayDate = document.querySelector("#today-date");
const todayStatus = document.querySelector("#today-status");
const welcomeBanner = document.querySelector("#welcome-banner");
const welcomeGreeting = document.querySelector("#welcome-greeting");

function showSignupStatus(message, type = "") {
  if (!signupStatus) return;
  signupStatus.textContent = message;
  signupStatus.className = `signup-status ${type}`.trim();
}

// ── Auth tabs ───────────────────────────────────────────────────────────────

function switchAuthTab(tabName) {
  // Update tabs
  document.querySelectorAll(".auth-tab").forEach((tab) => {
    const selected = tab.dataset.tab === tabName;
    tab.classList.toggle("active", selected);
    tab.setAttribute("aria-selected", String(selected));
  });
  // Update panels
  document.querySelectorAll(".auth-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.dataset.authPanel === tabName);
  });
  // Clear status
  showSignupStatus("");
}

document.querySelectorAll(".auth-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    switchAuthTab(tab.dataset.tab);
  });
});

// ── Form submissions ───────────────────────────────────────────────────────

async function submitAuthForm(form, endpoint, inputId) {
  const input = form.querySelector(`#${inputId}`);
  const button = form.querySelector("button[type='submit']");
  const email = input?.value.trim();
  if (!email || !button) return;

  button.disabled = true;
  showSignupStatus("Sending your secure link…");

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const payload = await responseBody(response);

    if (!response.ok) {
      throw new Error(payload.error || "Could not send the link");
    }

    showSignupStatus(
      payload.message || "Check your inbox for the magic link.",
      "success",
    );
    input.value = "";
  } catch (error) {
    showSignupStatus(error.message || "Something went wrong. Try again.", "error");
  } finally {
    button.disabled = false;
  }
}

if (signupForm) {
  signupForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submitAuthForm(signupForm, "/api/auth/signup", "signup-email");
  });
}

if (signinForm) {
  signinForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submitAuthForm(signinForm, "/api/auth/signin", "signin-email");
  });
}

// ── Auth state management ──────────────────────────────────────────────────

function setAuthState(signedIn, email) {
  document.querySelectorAll("[data-auth]").forEach((el) => {
    const visible = el.dataset.auth === "in" ? signedIn : !signedIn;
    el.hidden = !visible;
    if (visible) {
      el.removeAttribute("hidden");
    } else {
      el.setAttribute("hidden", "");
    }
  });

  if (signedIn) {
    if (welcomeGreeting) {
      welcomeGreeting.textContent = email ? `Welcome back, ${email}` : "Welcome back!";
    }
    if (welcomeBanner) {
      welcomeBanner.hidden = false;
      welcomeBanner.removeAttribute("hidden");
    }
  }
}

async function checkSession() {
  try {
    const response = await fetch("/api/auth/me", { cache: "no-store" });
    if (!response.ok) return false;
    const data = await response.json();
    if (data.user) {
      setAuthState(true, data.user.email);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// ── Today's ideas ──────────────────────────────────────────────────────────

function titleCase(value) {
  return typeof value === "string" && value
    ? value.charAt(0).toUpperCase() + value.slice(1)
    : "Not assessed";
}

function renderIdeaCard(idea) {
  return `
    <article class="idea-card">
      <div class="idea-card-meta">
        <span class="idea-card-rank">#${idea.rank}</span>
        <span class="idea-card-sources">${sourceNames(idea.sources_used)}</span>
      </div>
      <div class="idea-card-label">Pain point</div>
      <h3 class="idea-card-title">${escapeHTML(idea.pain_point_summary)}</h3>
      <div class="idea-card-block">
        <div class="idea-card-label">The idea</div>
        <p class="idea-card-text">${escapeHTML(idea.idea_text)}</p>
      </div>
      <div class="idea-assessment-grid">
        <div>
          <span class="idea-card-label">Build difficulty</span>
          <strong>${escapeHTML(titleCase(idea.build_difficulty))}</strong>
          <p>${escapeHTML(idea.build_summary)}</p>
        </div>
        <div>
          <span class="idea-card-label">Market demand</span>
          <strong>${escapeHTML(titleCase(idea.market_demand))}</strong>
          <p>${escapeHTML(idea.market_demand_summary)}</p>
        </div>
      </div>
      <div class="idea-card-label">Target audience</div>
      <p class="idea-card-target">${escapeHTML(idea.target_user)}</p>
    </article>
  `;
}

function escapeHTML(str) {
  const div = document.createElement("div");
  div.appendChild(document.createTextNode(String(str ?? "")));
  return div.innerHTML;
}

async function loadTodayIdeas() {
  if (!todayGrid || !todayDate) return;

  todayGrid.innerHTML = '<div class="loading-spinner" aria-label="Loading your briefing…"></div>';
  todayStatus.textContent = "";

  try {
    const response = await fetch("/api/ideas/today", { cache: "no-store" });

    if (response.status === 401) {
      todayStatus.textContent = "Your session has expired. Please sign in again.";
      todayStatus.className = "today-status error";
      setAuthState(false, null);
      return;
    }

    if (response.status === 404 || !response.ok) {
      const payload = await responseBody(response);
      todayStatus.textContent = payload.error || "No briefing has been generated yet.";
      todayStatus.className = "today-status info";
      todayGrid.innerHTML = "";
      return;
    }

    const data = await response.json();

    if (!data.ideas || data.ideas.length === 0) {
      todayStatus.textContent = "No briefing available yet. Check back soon.";
      todayStatus.className = "today-status info";
      todayGrid.innerHTML = "";
      return;
    }

    todayDate.textContent = formatDate(data.date);
    todayGrid.innerHTML = data.ideas.map(renderIdeaCard).join("");
    todayStatus.textContent = "";
    todayStatus.className = "today-status";
  } catch (error) {
    todayStatus.textContent = "Could not load the briefing. Please try again.";
    todayStatus.className = "today-status error";
    todayGrid.innerHTML = "";
  }
}

// ── Magic link handler ─────────────────────────────────────────────────────

async function activateMagicLink() {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const accessToken = fragment.get("access_token");
  const authError = fragment.get("error_description");

  if (!accessToken && !authError) return;

  // Remove credentials from browser history
  window.history.replaceState({}, document.title, window.location.pathname + window.location.search);

  if (authError) {
    showSignupStatus(decodeURIComponent(authError), "error");
    return;
  }

  // Detect signin vs signup intent from URL
  const searchParams = new URLSearchParams(window.location.search);
  const intent = searchParams.get("intent");
  const isSignin = intent === "signin";

  showSignupStatus(isSignin ? "Signing you in…" : "Confirming your subscription…");

  try {
    const endpoint = isSignin ? "/api/auth/session" : "/api/auth/subscribe";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const payload = await responseBody(response);

    if (!response.ok) {
      throw new Error(payload.error || "Could not activate your session");
    }

    showSignupStatus(
      isSignin ? "You're signed in." : (payload.message || "You're subscribed to the daily briefing."),
      "success",
    );

    // Set auth state and load today's ideas
    const email = payload.email || payload.user?.email || "";
    setAuthState(true, email);

    // Show today's ideas
    if (todaySection) {
      todaySection.hidden = false;
      todaySection.removeAttribute("hidden");
      todaySection.scrollIntoView({ block: "start", behavior: "smooth" });
    }

    await loadTodayIdeas();
  } catch (error) {
    showSignupStatus(error.message || "Could not confirm the magic link.", "error");
  }
}

// ── Sign out ───────────────────────────────────────────────────────────────

async function signOut() {
  try {
    await fetch("/api/auth/signout", { method: "POST" });
  } catch {
    // Sign-out is best-effort
  }
  setAuthState(false, null);
  if (todayGrid) todayGrid.innerHTML = "";
  if (todayDate) todayDate.textContent = "";
}

document.querySelector("#welcome-signout")?.addEventListener("click", signOut);
document.querySelector("#signout-button")?.addEventListener("click", signOut);

// ── Startup ────────────────────────────────────────────────────────────────

async function init() {
  // Check if there's a magic link to process (before session check)
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  if (fragment.get("access_token")) {
    await activateMagicLink();
    return;
  }

  // Check session and load ideas
  const signedIn = await checkSession();
  if (signedIn) {
    await loadTodayIdeas();
  }
}

void init();
