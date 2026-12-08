// O-04 replay: the S4 audit's /demo/map sequence (domcontentloaded, 900 ms, widths 320-1440 at 100 ms)
// against `pnpm dev` (Turbopack, styled). Run: node o04-react-flow-replay.cjs (dev server on :3000).
const { chromium } = require(process.cwd() + "/node_modules/@playwright/test");
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const p = await ctx.newPage();
  let warn = 0;
  p.on("console", (m) => { if (/parent container/i.test(m.text())) warn++; });
  p.on("framenavigated", (f) => { if (f === p.mainFrame()) console.log("  nav", f.url()); });
  await p.addInitScript(() => localStorage.setItem("cloudledger.demo.tour.v1", "done"));
  for (let round = 0; round < 2; round++) {
    await p.goto("http://localhost:3000/demo/map", { waitUntil: "domcontentloaded", timeout: 120000 }).catch((e) => console.log("goto", String(e).slice(0, 80)));
    await p.waitForTimeout(900);
    console.log("round", round, "loaded", warn);
    for (const width of [320, 375, 768, 1024, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      await p.waitForTimeout(100);
      const dims = await p.evaluate(() => { const r = document.querySelector(".react-flow"); return r ? `${r.clientWidth}x${r.clientHeight}` : "none"; }).catch(() => "nav");
      console.log(" ", width, dims, warn);
    }
    await p.waitForTimeout(3000);
    console.log("round", round, "end", warn);
  }
  await b.close();
})();
