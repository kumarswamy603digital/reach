export const metadata = {
  title: "Painline",
  description: "Five startup ideas mined from real user pain points.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <head>
        {/* Shared stylesheet: also used by the static landing page (public/index.html). */}
        <link rel="stylesheet" href="/styles.css" />
      </head>
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
