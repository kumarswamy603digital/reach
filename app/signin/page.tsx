import { redirect } from "next/navigation";
import { AuthForm } from "../components/AuthForm";
import { getServerUser } from "../../lib/auth/session";

export const metadata = {
  title: "Sign in — Painline",
  description: "Sign in to Painline to read today's startup ideas.",
};

export default async function SignInPage() {
  const user = await getServerUser();
  if (user) {
    redirect("/");
  }

  return (
    <main className="auth-page">
      <a className="auth-brand" href="/">
        <span className="brand-name">Painline</span>
        <span className="brand-tagline">The founder’s daily briefing</span>
      </a>

      <section className="auth-card">
        <p className="section-kicker">Welcome back</p>
        <h1>Sign in</h1>
        <p className="auth-description">
          Enter your email and we’ll send you a secure sign-in link. No
          password to remember.
        </p>

        <AuthForm
          endpoint="/api/auth/signin"
          buttonLabel="Send sign-in link"
          successMessage="Check your inbox for the sign-in link."
        />

        <p className="auth-switch">
          New here? <a href="/signup">Create an account</a>
        </p>
      </section>

      <p className="auth-note">
        Already subscribed? Signing in also unlocks the{" "}
        <a href="/library">Library</a> of every past briefing.
      </p>

      <script src="/auth.js" defer />
    </main>
  );
}
