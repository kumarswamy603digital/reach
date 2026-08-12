export const metadata = {
  title: "Painline — Startup ideas from real pain",
  description:
    "Five evidence-backed startup ideas mined daily from Hacker News, GitHub, Product Hunt, Stack Overflow, and Reddit.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600&family=DM+Serif+Display:ital@0;1&family=Roboto+Mono:wght@400;500&display=swap"
          rel="stylesheet"
        />
        <link rel="stylesheet" href="/styles.css" />
      </head>
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
