interface AuthFormProps {
  /** API endpoint the form posts to: /api/auth/signin or /api/auth/signup. */
  endpoint: string;
  /** Submit button label. */
  buttonLabel: string;
  /** Message shown after authentication succeeds. */
  successMessage: string;
}

/**
 * Email/password form shared by the sign-in and sign-up pages. Submission is
 * handled by /public/auth.js, which reads `data-endpoint` from the form.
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
      <label className="sr-only" htmlFor="auth-password">
        Password
      </label>
      <input
        id="auth-password"
        name="password"
        type="password"
        autoComplete={endpoint.endsWith("signup") ? "new-password" : "current-password"}
        placeholder="Password (minimum 8 characters)"
        minLength={8}
        maxLength={72}
        required
      />
      <button className="button button-primary" type="submit">
        {buttonLabel}
      </button>
      <p className="auth-status" role="status" aria-live="polite" data-success={successMessage} />
    </form>
  );
}
