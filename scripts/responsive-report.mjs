/**
 * Writes the coverage matrix of the responsive suite from its result files:
 *   node scripts/responsive-report.mjs <baseline dir> <final dir> <output.md>
 * A directory is the `RESPONSIVE_OUT` of a run. Only combinations with a result are counted.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [baselineDir, finalDir, output] = process.argv.slice(2);
if (!output) throw new Error("Usage: responsive-report.mjs <baseline> <final> <output.md>");

const ENGINES = ["chromium", "firefox", "webkit"];
const KINDS = [
  "page-overflow",
  "offscreen",
  "clipped",
  "truncated",
  "covered",
  "hidden-column",
  "keyboard-scroll",
  "small-target",
];

/** screen → viewport → problems */
function read(dir, engine, folder = "results") {
  const from = path.join(dir, folder, engine);
  const screens = new Map();
  if (!existsSync(from)) return screens;
  for (const file of readdirSync(from).filter((f) => f.endsWith(".json"))) {
    const r = JSON.parse(readFileSync(path.join(from, file), "utf8"));
    const s = screens.get(r.screen) ?? { route: r.route, access: r.access, rows: new Map() };
    for (const row of r.rows) s.rows.set(row.viewport, row.problems);
    screens.set(r.screen, s);
  }
  return screens;
}

const count = (screens, kind) =>
  [...screens.values()].reduce(
    (n, s) =>
      n + [...s.rows.values()].reduce((m, p) => m + p.filter((x) => x.kind === kind).length, 0),
    0,
  );
const combinations = (screens) => [...screens.values()].reduce((n, s) => n + s.rows.size, 0);
const passed = (rows) => [...rows.values()].filter((p) => p.length === 0).length;
const cell = (rows) => {
  if (!rows?.size) return "not run";
  const ok = passed(rows);
  return ok === rows.size ? `${ok}/${rows.size}` : `**${ok}/${rows.size}**`;
};
const table = (head, rows) =>
  [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
  ].join("\n");

const baseline = read(baselineDir, "chromium");
const final = Object.fromEntries(ENGINES.map((e) => [e, read(finalDir, e)]));
const names = [
  ...new Set([...baseline.keys(), ...ENGINES.flatMap((e) => [...final[e].keys()])]),
].sort();
const info = (n) => baseline.get(n) ?? ENGINES.map((e) => final[e].get(n)).find(Boolean);
const viewports = [...new Set([...baseline.values()].flatMap((s) => [...s.rows.keys()]))];
const byViewport = (screens, v) =>
  new Map([...screens].filter(([, s]) => s.rows.has(v)).map(([n, s]) => [n, s.rows.get(v)]));

const failures = ENGINES.flatMap((e) =>
  [...final[e]].flatMap(([n, s]) =>
    [...s.rows].flatMap(([v, p]) => p.map((x) => [e, n, v, x.kind, x.detail.replaceAll("|", "/")])),
  ),
);
const extra = (folder) =>
  ENGINES.map((e) => {
    const r = read(finalDir, e, folder);
    return r.size
      ? `${[...r.values()].reduce((n, s) => n + passed(s.rows), 0)}/${combinations(r)}`
      : "not run";
  });

writeFileSync(
  output,
  `# C7.1 — Responsive coverage matrix

Generated from the result files of the runs by \`scripts/responsive-report.mjs\`. A number such as
\`43/43\` means: measured at 43 viewports, 43 without a problem. A combination that was not executed
is shown as "not run" and is never counted as passed. All engines are emulated on a desktop computer;
**no physical device was tested**.

## Combinations

${table(
  ["Run", "Screens", "Combinations", "Without a problem"],
  [
    [
      "Baseline (`8328eaf`), Chromium",
      baseline.size,
      combinations(baseline),
      [...baseline.values()].reduce((n, s) => n + passed(s.rows), 0),
    ],
    ...ENGINES.map((e) => [
      `Final, ${e}`,
      final[e].size,
      combinations(final[e]),
      [...final[e].values()].reduce((n, s) => n + passed(s.rows), 0),
    ]),
  ],
)}

## Problems by kind

One problem is one element at one viewport, so a single cause can appear many times.

${table(
  ["Kind", "Baseline (Chromium)", ...ENGINES.map((e) => `Final ${e}`)],
  KINDS.map((k) => [
    k,
    count(baseline, k),
    ...ENGINES.map((e) => (final[e].size ? count(final[e], k) : "not run")),
  ]),
)}

## Dialogs, menus and data states

${table(
  ["Group", ...ENGINES],
  [
    ["Dialogs, sheets, menus and popovers × overlay viewports", ...extra("overlay-results")],
    ["Failed, refused and loading data × 18 modules × 4 viewports", ...extra("state-results")],
  ],
)}

## By viewport

Screens without a problem / screens measured.

${table(
  ["Viewport (CSS px)", "Baseline", ...ENGINES],
  viewports.map((v) => [
    v,
    cell(byViewport(baseline, v)),
    ...ENGINES.map((e) => cell(byViewport(final[e], v))),
  ]),
)}

## By screen

Viewports without a problem / viewports measured. The access names are explained in
[01_ROUTE_AND_COMPONENT_INVENTORY.md](./01_ROUTE_AND_COMPONENT_INVENTORY.md).

${table(
  ["Screen", "Route", "Access", "Baseline", ...ENGINES],
  names.map((n) => [
    n,
    `\`${info(n).route}\``,
    info(n).access,
    cell(baseline.get(n)?.rows),
    ...ENGINES.map((e) => cell(final[e].get(n)?.rows)),
  ]),
)}

## Remaining problems in the final runs

${failures.length ? table(["Engine", "Screen", "Viewport", "Kind", "Detail"], failures) : "None."}
`,
);
