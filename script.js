const currentYear = new Date().getFullYear();
const yearElement = document.querySelector("#year");
const signupForm = document.querySelector("#signup-form");
const signupStatus = document.querySelector("#signup-status");

if (yearElement) {
  yearElement.textContent = String(currentYear);
}

function showSignupStatus(message, type = "") {
  if (!signupStatus) return;
  signupStatus.textContent = message;
  signupStatus.className = `signup-status ${type}`.trim();
}

async function responseBody(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

if (signupForm) {
  signupForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = signupForm.querySelector("input[type='email']");
    const button = signupForm.querySelector("button[type='submit']");
    const email = input?.value.trim();

    if (!email || !button) return;

    button.disabled = true;
    showSignupStatus("Sending your secure sign-in link…");

    try {
      const response = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const payload = await responseBody(response);

      if (!response.ok) {
        throw new Error(payload.error || "Could not send the magic link");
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
  });
}

async function activateMagicLink() {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const accessToken = fragment.get("access_token");
  const authError = fragment.get("error_description");

  if (!accessToken && !authError) return;

  // Remove credentials from browser history before making another request.
  window.history.replaceState({}, document.title, window.location.pathname + window.location.search);

  if (authError) {
    showSignupStatus(decodeURIComponent(authError), "error");
    return;
  }

  showSignupStatus("Confirming your subscription…");

  try {
    const response = await fetch("/api/auth/subscribe", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const payload = await responseBody(response);

    if (!response.ok) {
      throw new Error(payload.error || "Could not activate your subscription");
    }

    showSignupStatus(
      payload.message || "You're subscribed to the daily briefing.",
      "success",
    );
    document.querySelector("#subscribe")?.scrollIntoView({ block: "center" });

    if (payload.dashboard_url) {
      window.setTimeout(() => window.location.assign(payload.dashboard_url), 800);
    }
  } catch (error) {
    showSignupStatus(error.message || "Could not confirm the magic link.", "error");
  }
}

void activateMagicLink();
