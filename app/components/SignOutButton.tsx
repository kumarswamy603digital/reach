"use client";

import { useCallback, useState } from "react";

interface SignOutButtonProps {
  /** Inline style applied to the button (server pages use inline styles). */
  style?: React.CSSProperties;
}

/** Signs the user out via the API route, then returns to the home page. */
export default function SignOutButton({ style }: SignOutButtonProps) {
  const [signingOut, setSigningOut] = useState(false);

  const handleClick = useCallback(async () => {
    setSigningOut(true);
    try {
      await fetch("/api/auth/signout", { method: "POST" });
    } finally {
      window.location.assign("/");
    }
  }, []);

  return (
    <button
      type="button"
      disabled={signingOut}
      onClick={handleClick}
      style={{
        ...style,
        cursor: "pointer",
        opacity: signingOut ? 0.6 : 1,
      }}
    >
      {signingOut ? "Signing out…" : "Sign out"}
    </button>
  );
}
