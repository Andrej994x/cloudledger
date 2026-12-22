import { ImageResponse } from "next/og";

export const alt =
  "CloudLedger — Your cloud. Connected. Understood. Three client clouds flow into one ledger.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Colors of the hero illustration (dark surface of the brand). */
const CLIENTS = ["#8fa2ff", "#12b896", "#f0a928"];
const RULES = Array.from({ length: 13 }, (_, i) => 48 * (i + 1));

/** The social preview (LinkedIn, X, chat apps): brand, headline and an abstract ledger. */
export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        position: "relative",
        background: "#0f1729",
        color: "#ffffff",
        fontFamily: "sans-serif",
      }}
    >
      <svg
        width="1200"
        height="630"
        viewBox="0 0 1200 630"
        style={{ position: "absolute", top: 0, left: 0 }}
      >
        <defs>
          <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#3346d3" stopOpacity="0.75" />
            <stop offset="1" stopColor="#3346d3" stopOpacity="0" />
          </radialGradient>
        </defs>
        {RULES.map((y) => (
          <path key={y} d={`M0 ${y}H1200`} stroke="#ffffff" strokeOpacity="0.05" />
        ))}
        <circle cx="868" cy="315" r="330" fill="url(#glow)" />
        {CLIENTS.map((color, i) => {
          const y = 165 + i * 150;
          return (
            <g key={color}>
              <path
                d={`M752 ${y}C800 ${y} 790 315 868 315`}
                fill="none"
                stroke={color}
                strokeOpacity="0.75"
                strokeWidth="3"
              />
              <rect
                x="668"
                y={y - 34}
                width="84"
                height="68"
                rx="14"
                fill="#1d2740"
                stroke="#ffffff"
                strokeOpacity="0.2"
              />
              <circle cx="710" cy={y} r="11" fill={color} />
            </g>
          );
        })}
        <path d="M868 315H952" stroke="#ffffff" strokeOpacity="0.75" strokeWidth="3" />
        <rect
          x="952"
          y="135"
          width="188"
          height="360"
          rx="18"
          fill="#1d2740"
          stroke="#ffffff"
          strokeOpacity="0.2"
        />
        {[0, 1, 2, 3, 4].map((i) => {
          const y = 135 + i * 72;
          return (
            <g key={i}>
              {i > 0 && <path d={`M952 ${y}H1140`} stroke="#ffffff" strokeOpacity="0.14" />}
              <circle cx="978" cy={y + 36} r="7" fill={CLIENTS[i % 3]} />
              <rect
                x="998"
                y={y + 24}
                width={[64, 48, 58, 44, 54][i]}
                height="9"
                rx="4.5"
                fill="#ffffff"
              />
              <rect x="998" y={y + 42} width="38" height="7" rx="3.5" fill="#8b96b3" />
              <rect x="1084" y={y + 31} width="34" height="10" rx="5" fill="#c7d0ff" />
            </g>
          );
        })}
        <g transform="translate(820 267) scale(3)">
          <rect width="32" height="32" rx="8" fill="#3346d3" />
          <path
            d="M9.5 20.5a4.5 4.5 0 0 1 .9-8.9 6 6 0 0 1 11.4 1.3 3.8 3.8 0 0 1-.3 7.6Z"
            fill="none"
            stroke="#ffffff"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path d="M12 17h8M12 20.5h8" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
        </g>
      </svg>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "66px 0 62px 72px",
          width: 600,
        }}
      >
        <div style={{ display: "flex", fontSize: 38, fontWeight: 700, letterSpacing: -1 }}>
          CloudLedger
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            fontSize: 84,
            fontWeight: 700,
            letterSpacing: -3.5,
            lineHeight: 1.06,
            // The built-in font has one weight: a thin outline makes the headline semibold.
            WebkitTextStrokeWidth: 2.5,
          }}
        >
          <span style={{ WebkitTextStrokeColor: "#ffffff" }}>Your cloud.</span>
          <span style={{ WebkitTextStrokeColor: "#ffffff" }}>Connected.</span>
          <span style={{ color: "#8fa2ff", WebkitTextStrokeColor: "#8fa2ff" }}>Understood.</span>
        </div>
        <div
          style={{ display: "flex", fontSize: 27, lineHeight: 1.4, color: "#c4cae0", width: 520 }}
        >
          Infrastructure, costs, security and operations of every client. Read-only.
        </div>
      </div>
    </div>,
    size,
  );
}
