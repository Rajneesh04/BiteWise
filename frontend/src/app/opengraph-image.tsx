import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

export const alt = "MenuGoblin: seven days of meals, sized to your macros";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image() {
  const serif = await readFile(join(process.cwd(), "public/fonts/instrument-serif-latin-400-normal.woff"));
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#f7f5f0", padding: 72, fontFamily: "Instrument Serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div style={{ width: 56, height: 56, borderRadius: 12, background: "#c85a32" }} />
          <div style={{ fontSize: 52, color: "#1c1b18" }}>MenuGoblin</div>
        </div>
        <div style={{ fontSize: 92, lineHeight: 1.02, color: "#1c1b18", maxWidth: 980 }}>Seven days of meals, sized to your macros.</div>
        <div style={{ display: "flex", gap: 14 }}>
          {days.map((d, i) => (
            <div key={d} style={{ display: "flex", flexDirection: "column", gap: 8, width: 136, padding: 14, borderRadius: 8, border: "2px solid #e6e2d8", background: "#ffffff" }}>
              <div style={{ fontSize: 30, color: "#64605a" }}>{d}</div>
              <div style={{ height: 10, width: "100%", borderRadius: 4, background: ["#c85a32", "#4a6b53", "#d49a35", "#3b5266"][i % 4] }} />
            </div>
          ))}
        </div>
      </div>
    ),
    { ...size, fonts: [{ name: "Instrument Serif", data: serif, style: "normal", weight: 400 }] },
  );
}
