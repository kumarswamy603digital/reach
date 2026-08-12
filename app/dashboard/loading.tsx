export default function DashboardLoading() {
  return (
    <main
      style={{
        minHeight: "100vh",
        padding: "48px 20px",
        background: "#f3ecdc",
        color: "#211e19",
        fontFamily: "Arial, sans-serif",
      }}
    >
      <section
        aria-busy="true"
        aria-label="Loading dashboard ideas"
        style={{ maxWidth: "1120px", margin: "0 auto" }}
      >
        <div style={{ fontFamily: "Georgia, serif", fontSize: "20px" }}>
          Painline
        </div>
        <h1
          style={{
            margin: "28px 0 8px",
            fontFamily: "Georgia, serif",
            fontSize: "42px",
            fontWeight: 400,
          }}
        >
          Loading your ideas…
        </h1>
        <p style={{ margin: 0, color: "#70695e", fontSize: "14px" }}>
          Pulling the latest briefings.
        </p>
      </section>
    </main>
  );
}
