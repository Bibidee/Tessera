// Browser smoke: renders every route at 5 widths, checks no horizontal overflow/console errors, identity flow, and offline cold reload via the service worker.
const { chromium } = require("playwright");
const base = process.env.WEB_URL || "http://localhost:4173/";
const out = process.env.SHOT_DIR || "evidence/local/screens";
(async () => {
  const b = await chromium.launch(); const results = []; let fail = 0;
  const ok = (n, c, d = "") => { results.push(`${c ? "PASS" : "FAIL"} ${n} ${d}`); if (!c) fail++; };
  const ctx = await b.newContext({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 1, serviceWorkers: "allow" });
  const page = await ctx.newPage(); const errs = [];
  page.on("pageerror", (e) => errs.push(String(e))); page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_|fetch/.test(m.text())) errs.push(m.text()); });
  await page.goto(base); await page.waitForSelector("h1");
  for (const w of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const r of ["/", "/explore", "/benefits", "/provider", "/sponsor", "/identity", "/help", "/verify"]) {
      await page.evaluate((x) => (location.hash = x), r); await page.waitForTimeout(150);
      const over = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
      ok(`no horizontal overflow ${r} @${w}`, !over);
    }
    await page.evaluate(() => (location.hash = "/")); await page.waitForTimeout(100);
    await page.screenshot({ path: `${out}/home-${w}.png` });
  }
  // identity: create, gate, backup, restore
  await page.setViewportSize({ width: 390, height: 900 });
  await page.evaluate(() => (location.hash = "/identity")); await page.click("text=Create identity"); await page.waitForSelector("text=Not backed up");
  ok("identity created, backup gate shown", true);
  await page.fill("#p1", "correct horse battery"); await page.fill("#p2", "correct horse battery");
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }), page.click("text=Download encrypted backup")]);
  const path = await dl.path(); const text = require("fs").readFileSync(path, "utf8");
  ok("backup file has no plaintext key", !/PRIVATE|pkcs8/i.test(text) && JSON.parse(text).v === 1);
  await page.waitForSelector("text=Saved");
  await page.screenshot({ path: `${out}/identity-390.png` });
  // service worker offline cold reload
  await page.evaluate(() => (location.hash = "/")); await page.waitForTimeout(500);
  await page.evaluate(() => navigator.serviceWorker.ready); await page.reload(); await page.waitForTimeout(800);
  await ctx.setOffline(true); await page.reload(); await page.waitForSelector("h1", { timeout: 8000 });
  ok("offline cold reload renders from service worker", (await page.textContent("h1")).length > 5);
  ok("offline banner shown", await page.isVisible("text=You are offline"));
  await page.evaluate(() => (location.hash = "/provider")); await page.waitForSelector("h1");
  await page.screenshot({ path: `${out}/offline-provider-390.png` });
  ok("no uncaught console errors", errs.length === 0, errs.join(" | ").slice(0, 300));
  require("fs").writeFileSync(`${out}/../web-smoke.txt`, results.join("\n") + "\n");
  console.log(results.join("\n")); await b.close(); process.exit(fail ? 1 : 0);
})();
