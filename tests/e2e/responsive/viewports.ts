/**
 * Viewports of the responsive suite (C7.1), in CSS pixels. `REQUIRED` is the owner's list;
 * the other groups add landscape phones and tablets, both sides of every Tailwind breakpoint
 * the application uses, and the sizes a browser zoom produces.
 */
export interface Viewport {
  id: string;
  width: number;
  height: number;
  /** Emulated touch device (coarse pointer, mobile layout viewport). */
  touch: boolean;
  group: "mobile" | "tablet" | "laptop" | "desktop" | "landscape" | "breakpoint" | "zoom";
}

const vp = (
  group: Viewport["group"],
  touch: boolean,
  sizes: readonly (readonly [number, number])[],
): Viewport[] =>
  sizes.map(([width, height]) => ({ id: `${width}x${height}`, width, height, touch, group }));

export const REQUIRED: Viewport[] = [
  ...vp("mobile", true, [
    [320, 568],
    [360, 640],
    [375, 667],
    [390, 844],
    [393, 852],
    [412, 915],
    [430, 932],
    [480, 800],
  ]),
  ...vp("tablet", true, [
    [600, 960],
    [768, 1024],
    [820, 1180],
    [834, 1194],
    [1024, 768],
    [1180, 820],
    [1194, 834],
  ]),
  ...vp("laptop", false, [
    [1280, 720],
    [1366, 768],
    [1440, 900],
    [1536, 864],
  ]),
  ...vp("desktop", false, [
    [1920, 1080],
    [2560, 1440],
    [3440, 1440],
    [3840, 2160],
  ]),
];

/** Phones and tablets turned sideways: short heights. */
export const LANDSCAPE: Viewport[] = vp("landscape", true, [
  [568, 320],
  [667, 375],
  [844, 390],
  [932, 430],
  [960, 600],
  [1180, 600],
]);

/** One pixel below and exactly at each breakpoint (sm, md, lg, xl, 2xl). */
export const BREAKPOINTS: Viewport[] = vp(
  "breakpoint",
  false,
  [640, 768, 1024, 1280, 1536].flatMap((b) => [[b - 1, 900] as const, [b, 900] as const]),
);

/**
 * Browser zoom shrinks the CSS viewport: 1280×720 at 125, 150 and 200 %, and 1280×1024 at
 * 400 %, which is WCAG 1.4.10 (Reflow) at 320 CSS px.
 */
export const ZOOM: Viewport[] = (
  [
    ["zoom-125", 1024, 576],
    ["zoom-150", 853, 480],
    ["zoom-200", 640, 360],
    ["reflow-400", 320, 256],
  ] as const
).map(([id, width, height]) => ({ id, width, height, touch: false, group: "zoom" }));

export const ALL_VIEWPORTS = [...REQUIRED, ...LANDSCAPE, ...BREAKPOINTS, ...ZOOM];

/** What CI runs on every change; `RESPONSIVE_FULL=1` runs every viewport. */
const SMOKE = new Set([
  "320x568",
  "390x844",
  "768x1024",
  "667x375",
  "1024x768",
  "1280x720",
  "1920x1080",
]);

export const FULL = process.env.RESPONSIVE_FULL === "1";
export const VIEWPORTS = FULL ? ALL_VIEWPORTS : ALL_VIEWPORTS.filter((v) => SMOKE.has(v.id));

/** A phone whose on-screen keyboard leaves about half of the page (`interactive-widget`). */
export const KEYBOARD_OPEN: Viewport = {
  id: "keyboard-390",
  width: 390,
  height: 400,
  touch: true,
  group: "mobile",
};

const OVERLAY = [
  "320x568",
  "390x844",
  "568x320",
  "667x375",
  "820x1180",
  "1180x820",
  "zoom-125",
  "zoom-200",
  "reflow-400",
  "1280x720",
  "1920x1080",
];

/** Dialogs, sheets and menus: small, short and large screens, and an open keyboard. */
export const OVERLAY_VIEWPORTS = [
  ...ALL_VIEWPORTS.filter((v) =>
    FULL ? OVERLAY.includes(v.id) : ["320x568", "667x375", "1280x720"].includes(v.id),
  ),
  ...(FULL ? [KEYBOARD_OPEN] : []),
];
