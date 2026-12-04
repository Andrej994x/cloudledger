import { ImageResponse } from "next/og";

export const alt = "CloudLedger — Your entire cloud estate. One clear view.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const FEATURES = ["Inventory", "Infrastructure maps", "Costs", "Security", "Changes"];

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 72,
        background: "linear-gradient(135deg, #0b0f17 0%, #151c33 60%, #24318f 100%)",
        color: "#ffffff",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
        <svg width="64" height="64" viewBox="0 0 32 32">
          <rect width="32" height="32" rx="8" fill="#3346d3" />
          <path
            d="M9.5 20.5a4.5 4.5 0 0 1 .9-8.9 6 6 0 0 1 11.4 1.3 3.8 3.8 0 0 1-.3 7.6Z"
            fill="none"
            stroke="#fff"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path d="M12 17h8M12 20.5h8" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <div style={{ fontSize: 40, fontWeight: 700, letterSpacing: -1 }}>CloudLedger</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div style={{ fontSize: 72, fontWeight: 700, letterSpacing: -2, lineHeight: 1.05 }}>
          Your entire cloud estate.
        </div>
        <div
          style={{
            fontSize: 72,
            fontWeight: 700,
            letterSpacing: -2,
            lineHeight: 1.05,
            color: "#8fa0ff",
          }}
        >
          One clear view.
        </div>
        <div style={{ fontSize: 28, color: "#c4cae0", marginTop: 8 }}>
          Read-only, multi-client cloud intelligence for MSPs and IT teams.
        </div>
      </div>
      <div style={{ display: "flex", gap: 14 }}>
        {FEATURES.map((f) => (
          <div
            key={f}
            style={{
              display: "flex",
              fontSize: 22,
              padding: "8px 18px",
              borderRadius: 999,
              border: "1px solid rgba(255,255,255,0.25)",
              color: "#e3e7f5",
            }}
          >
            {f}
          </div>
        ))}
      </div>
    </div>,
    size,
  );
}
