interface AuthFormProps {
  /** API endpoint the form posts to: /api/auth/signin or /api/auth/signup. */
  endpoint: string;
  /** Submit button label. */
  buttonLabel: string;
  /** Message shown after the link is sent. */
  successMessage: string;
}

/**
 * Email form for the magic-link auth pages. Submission is handled by
 * /public/auth.js, which reads `data-endpoint` from the form.
 */
export function AuthForm({
  endpoint,
  buttonLabel,
  successMessage,
}: AuthFormProps) {
  return (
    <form className="auth-form" data-endpoint={endpoint}>
      <label className="sr-only" htmlFor="auth-email">
        Email address
      </label>
      <input
        id="auth-email"
        name="email"
        type="email"
        autoComplete="email"
        placeholder="you@company.com"
        required
      />
      <button className="button button-primary" type="submit">
        {buttonLabel}
      </button>
      <p className="auth-status" role="status" aria-live="polite" data-success={successMessage} />
    </form>
  );
}
