const assert = require("node:assert/strict");
const fs = require("node:fs");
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
      page.on("pageerror", error => failures.push(viewport.name + ": " + error.message));
      page.on("console", message => {
        if (message.type() === "error") failures.push(viewport.name + " console: " + message.text());
      });
      page.on("requestfailed", request => failures.push(
        viewport.name + " request " + request.url() + ": " + request.failure()?.errorText
      ));
      await page.route("http://127.0.0.1:4173/", async route => {
        const response = await route.fetch();
        const html = await response.text();
        await route.fulfill({
          response,
          body: html.replace("; upgrade-insecure-requests", "")
        });
      });
      const response = await page.goto("http://127.0.0.1:4173/", { waitUntil: "domcontentloaded" });
      assert.equal(response.status(), 200, "site entry point must load");
      assert.match(await page.title(), /Расписание 9Г/);
      await page.locator("#status").waitFor({ state: "visible", timeout: 15000 });
      try {
        await page.waitForFunction(
          () => {
            const hint = document.querySelector("#week-hint")?.textContent.trim();
            return hint && hint !== "Загружаем доступные даты…";
          },
          null,
          { timeout: 15000 }
        );
      } catch (error) {
        const state = await page.evaluate(() => ({
          status: document.querySelector("#status")?.textContent,
          weekHint: document.querySelector("#week-hint")?.textContent,
          scripts: Array.from(document.scripts, script => ({ src: script.src, ready: script.readyState }))
        }));
        throw new Error("Timed out waiting for timetable render: " + JSON.stringify(state) +
          "; browser errors: " + failures.join(" | ") + "; " + error.message);
      }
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

      await page.evaluate(async () => {
        await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {})));
      });
      const axeUrl = "http://127.0.0.1:4173/axe-core.min.js";
      await page.route(axeUrl, route => route.fulfill({
        status: 200,
        contentType: "application/javascript; charset=utf-8",
        body: fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8")
      }));
      await page.addScriptTag({ url: axeUrl });
      const audit = await page.evaluate(async () => {
        const results = await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] }
        });
        return results.violations.map(item => ({
          id: item.id,
          impact: item.impact,
          description: item.description,
          nodes: item.nodes.map(node => {
            const element = document.querySelector(node.target[0]);
            const style = element && getComputedStyle(element);
            const ancestors = [];
            for (let parent = element?.parentElement; parent; parent = parent.parentElement) {
              const parentStyle = getComputedStyle(parent);
              ancestors.push({
                tag: parent.tagName,
                className: parent.className,
                color: parentStyle.color,
                backgroundColor: parentStyle.backgroundColor,
                opacity: parentStyle.opacity,
                filter: parentStyle.filter,
                mixBlendMode: parentStyle.mixBlendMode
              });
            }
            return {
              target: node.target,
              html: node.html,
              failureSummary: node.failureSummary,
              computed: style ? {
                color: style.color,
                backgroundColor: style.backgroundColor,
                opacity: style.opacity,
                filter: style.filter,
                backgroundImage: style.backgroundImage,
                before: getComputedStyle(element, "::before").backgroundColor,
                after: getComputedStyle(element, "::after").backgroundColor,
                ancestors
              } : null
            };
          })
        }));
      });
      const blocking = audit.filter(item => ["critical", "serious"].includes(item.impact));
      assert.deepEqual(blocking, [],
        `Serious or critical accessibility violations: ${JSON.stringify(blocking)}`);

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
    const transitionContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: "block"
    });
    const transitionPage = await transitionContext.newPage();
    transitionPage.on("pageerror", error => failures.push(`rollover: ${error.message}`));
    await transitionPage.addInitScript(() => {
      const NativeDate = Date;
      let currentTime = NativeDate.parse("2026-12-17T06:00:00Z");
      class ControlledDate extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [currentTime])); }
        static now() { return currentTime; }
        static parse(value) { return NativeDate.parse(value); }
        static UTC(...args) { return NativeDate.UTC(...args); }
      }
      window.Date = ControlledDate;
      window.setControlledTime = value => { currentTime = NativeDate.parse(value); };
    });
    const fixture = {
      class: "9Г",
      status: "ok",
      updatedAt: "2026-12-17T06:00:00Z",
      days: ["2026-12-17", "2026-12-18", "2026-12-21"].map((date, index) => ({
        date,
        weekday: ["Четверг", "Пятница", "Понедельник"][index],
        isSchoolDay: true,
        lessons: [{ number: 1, subject: "Проверка", start: "08:00", end: "23:59", room: "101" }]
      }))
    };
    let scheduleRequests = 0;
    await transitionPage.route("**/schedule.json*", async route => {
      scheduleRequests++;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(fixture) });
    });
    await transitionPage.goto("http://127.0.0.1:4173/", { waitUntil: "domcontentloaded" });
    await transitionPage.locator("#schedule .day-summary").waitFor({ state: "visible" });
    assert.match(await transitionPage.locator(".day-date").textContent(), /17/);
    await transitionPage.evaluate(() => window.setControlledTime("2026-12-17T19:00:00Z"));
    await transitionPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await transitionPage.waitForFunction(
      () => document.querySelector(".day-date")?.textContent.includes("18")
    );
    assert.ok(scheduleRequests >= 2, "resuming after midnight must refresh the schedule");
    const transitionNext = transitionPage.locator("#week-next");
    const transitionPrevious = transitionPage.locator("#week-prev");
    assert.equal(await transitionNext.isEnabled(), true,
      "the next published week remains available");
    await transitionNext.click();
    assert.equal(await transitionNext.isEnabled(), false,
      "future weeks without published dates must be disabled");
    await transitionPrevious.click();
    assert.equal(await transitionNext.isEnabled(), true,
      "returning to the previous published week restores forward navigation");
    await transitionPage.locator("#days button").nth(3).click();
    const manualRefresh = transitionPage.waitForResponse(response =>
      response.url().includes("schedule.json")
    );
    await transitionPage.evaluate(() => window.setControlledTime("2026-12-18T19:00:00Z"));
    await transitionPage.evaluate(() => updateCurrentLesson());
    await manualRefresh;
    await transitionPage.waitForFunction(
      () => document.querySelector("#status")?.textContent.includes("ОБНОВЛЕНО")
    );
    assert.match(await transitionPage.locator(".day-date").textContent(), /17/,
      "a manually selected date must remain selected after another midnight");
    await transitionContext.close();

    assert.deepEqual(failures, [], "browser runtime must not emit uncaught page errors");
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
