"use client";

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error ? (error as Error & { digest?: string }).digest : undefined;
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, sans-serif", background: "#f7f5f0", color: "#1c1b18" }}>
        <main style={{ maxWidth: 560, margin: "15vh auto", padding: "0 24px" }}>
          <h1 style={{ fontFamily: "Georgia, serif", fontWeight: 400, fontSize: 40, margin: 0 }}>MenuGoblin hit a problem.</h1>
          <p style={{ color: "#64605a", fontSize: 14, lineHeight: 1.6 }}>
            Something unexpected went wrong while loading the page. Try again, or reload in a minute.
            {digest ? ` Reference ${digest}.` : ""}
          </p>
          <button
            type="button"
            onClick={() => retry()}
            style={{ background: "#a64522", color: "#fff", border: 0, borderRadius: 6, padding: "10px 16px", fontWeight: 600, cursor: "pointer" }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
