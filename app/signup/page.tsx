import { redirect } from "next/navigation";
import { AuthForm } from "../components/AuthForm";
import { getServerUser } from "../../lib/auth/session";

export const metadata = {
  title: "Sign up — Painline",
  description: "Sign up for Painline to get five startup ideas every morning.",
};

export default async function SignUpPage() {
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
        <p className="section-kicker">Start your free briefing</p>
        <h1>Sign up</h1>
        <p className="auth-description">
          Five startup ideas mined from real user pain points, delivered to
          your inbox every morning. Enter your email to begin.
        </p>

        <AuthForm
          endpoint="/api/auth/signup"
          buttonLabel="Get tomorrow’s briefing"
          successMessage="Check your inbox and click the magic link to subscribe."
        />

        <p className="auth-switch">
          Already have an account? <a href="/signin">Sign in</a>
        </p>
      </section>

      <p className="auth-note">
        Once you’re in, your daily ideas appear right on the{" "}
        <a href="/">home page</a>, and every past briefing lives in the{" "}
        <a href="/library">Library</a>.
      </p>

      <script src="/auth.js" defer />
    </main>
  );
}
