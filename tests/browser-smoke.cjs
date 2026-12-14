const assert = require("node:assert/strict");
const { chromium, firefox, webkit } = require("playwright");

const engines = { chromium, firefox, webkit };

(async () => {
  const engine = engines[process.env.BROWSER];
  assert.ok(engine, `Unsupported browser: ${process.env.BROWSER}`);
  const browser = await engine.launch({ headless: true });
  const failures = [];
  try {
    for (const viewport of [
      { width: 1365, height: 900, name: "desktop" },
      { width: 390, height: 844, name: "mobile" }
    ]) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        serviceWorkers: "block"
      });
      const page = await context.newPage();
      page.on("pageerror", error => failures.push(`${viewport.name}: ${error.message}`));
      const response = await page.goto("http://127.0.0.1:4173/", { waitUntil: "domcontentloaded" });
      assert.equal(response.status(), 200, "site entry point must load");
      assert.match(await page.title(), /Расписание 9Г/);
      await page.locator("#status").waitFor({ state: "visible", timeout: 15000 });
      await page.locator("#schedule").waitFor({ state: "visible" });
      await page.locator("#days").waitFor({ state: "visible" });

      const scheduleResponse = await page.request.get("http://127.0.0.1:4173/schedule.json");
      assert.equal(scheduleResponse.status(), 200, "published schedule must be served");
      const schedule = await scheduleResponse.json();
      assert.equal(schedule.class, "9Г");
      assert.ok(Array.isArray(schedule.days) && schedule.days.length > 0);

      const next = page.locator("#week-next");
      const previous = page.locator("#week-prev");
      const weekLabel = page.locator("#week-label");
      const initialWeek = (await weekLabel.textContent()).trim();
      if (await next.isEnabled()) {
        await next.click();
        await page.waitForFunction(
          initial => document.querySelector("#week-label").textContent.trim() !== initial,
          initialWeek
        );
        assert.equal(await previous.isEnabled(), true,
          "previous-week control must be available after moving forward");
        await previous.click();
      } else if (await previous.isEnabled()) {
        await previous.click();
        await page.waitForFunction(
          initial => document.querySelector("#week-label").textContent.trim() !== initial,
          initialWeek
        );
        assert.equal(await next.isEnabled(), true,
          "next-week control must be available after moving backward");
        await next.click();
      } else {
        assert.equal((await weekLabel.textContent()).trim(), initialWeek,
          "week label must remain stable when navigation is unavailable");
      }
      assert.equal((await weekLabel.textContent()).trim(), initialWeek,
        "week navigation must return to the original week when available");

      await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
      const audit = await page.evaluate(async () => {
        const results = await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }
        });
        return results.violations.map(item => ({
          id: item.id,
          impact: item.impact,
          description: item.description,
          nodes: item.nodes.length
        }));
      });
      const critical = audit.filter(item => item.impact === "critical");
      assert.deepEqual(critical, [], `Critical accessibility violations: ${JSON.stringify(critical)}`);

      const dimensions = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        content: document.documentElement.scrollWidth
      }));
      assert.ok(dimensions.content <= dimensions.viewport + 1,
        `Unexpected horizontal overflow on ${viewport.name}: ${JSON.stringify(dimensions)}`);

      console.log(JSON.stringify({
        browser: process.env.BROWSER,
        viewport: viewport.name,
        scheduleDays: schedule.days.length,
        accessibilityViolations: audit
      }));
      await context.close();
    }
    assert.deepEqual(failures, [], "browser runtime must not emit uncaught page errors");
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
