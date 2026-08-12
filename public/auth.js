// Shared handler for the Sign In / Sign Up email/password forms.
// The form exposes its API endpoint via data-endpoint (see AuthForm).
(function () {
  const form = document.querySelector(".auth-form");
  if (!form) return;

  const emailInput = form.querySelector("input[type='email']");
  const passwordInput = form.querySelector("input[type='password']");
  const button = form.querySelector("button[type='submit']");
  const status = form.querySelector(".auth-status");
  const endpoint = form.dataset.endpoint;
  const successMessage = status?.dataset.success || "Check your inbox.";

  function showStatus(message, type = "") {
    if (!status) return;
    status.textContent = message;
    status.className = `auth-status ${type}`.trim();
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = emailInput?.value.trim();
    const password = passwordInput?.value;
    if (!email || !password || !button || !endpoint) return;

    button.disabled = true;
    showStatus(endpoint.endsWith("signup") ? "Creating your account…" : "Signing you in…");

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const payload = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(payload.error || "Could not send the link");
      }

      showStatus(payload.message || successMessage, "success");
      form.classList.add("sent");
      window.location.assign(payload.redirectTo || "/dashboard");
    } catch (error) {
      showStatus(error.message || "Something went wrong. Try again.", "error");
    } finally {
      button.disabled = false;
    }
  });
})();
