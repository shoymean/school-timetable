const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const test = require("node:test");

const swSource = fs.readFileSync("docs/sw.js", "utf8");

test("the offline asset cache excludes the README-only preview image", () => {
  assert.equal(swSource.includes("./preview.svg"), false);
});

test("each app release uses a separate shell cache version", () => {
  assert.match(swSource, /const CACHE = "timetable-9g-v39";/);
});

function createWorker(fetchImpl) {
  const listeners = new Map();
  const stores = new Map();
  let now = Date.now();
  const keyOf = key => typeof key === "string" ? key : key.url;
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async match(key) {
          const response = store.get(keyOf(key));
          return response ? response.clone() : undefined;
        },
        async put(key, response) {
          store.set(keyOf(key), response.clone());
        },
        async addAll(keys) {
          const pending = [];
          for (const key of keys) {
            const response = await fetchImpl(key);
            if (!response.ok) throw new Error(`Cache prefetch failed: ${key}`);
            pending.push([key, response.clone()]);
          }
          for (const [key, response] of pending) store.set(keyOf(key), response);
        },
        async delete(key) {
          return store.delete(keyOf(key));
        }
      };
    },
    async keys() {
      return [...stores.keys()];
    },
    async match(key) {
      for (const store of stores.values()) {
        const response = store.get(keyOf(key));
        if (response) return response.clone();
      }
      return undefined;
    },
    async delete(name) {
      return stores.delete(name);
    }
  };
  let skipWaitingCalls = 0, claimCalls = 0;
  const self = {
    location: {origin: "https://example.test"},
    registration: {scope: "https://example.test/"},
    clients: {claim: async () => { claimCalls++; }},
    skipWaiting: async () => { skipWaitingCalls++; },
    addEventListener(name, callback) { listeners.set(name, callback); }
  };
  vm.runInNewContext(swSource, {
    self, caches, fetch: fetchImpl, URL, Response, Headers, Date: {now: () => now, parse: value => Date.parse(value)}, Promise, JSON,
    Array, Number, String
  }, {filename: "sw.js"});
  return {
    advance(ms) { now += ms; },
    cacheNames() { return [...stores.keys()]; },
    async seed(name, key, response) {
      if (!stores.has(name)) stores.set(name, new Map());
      stores.get(name).set(key, response.clone());
    },
    async cached(name, key) {
      const response = stores.get(name)?.get(key);
      return response ? response.clone() : undefined;
    },
    async lifecycle(name) {
      let completion;
      listeners.get(name)({waitUntil(value) { completion = value; }});
      await completion;
    },
    get skipWaitingCalls() { return skipWaitingCalls; },
    get claimCalls() { return claimCalls; },
    async request(path = "/schedule.json?v=1") {
      let responsePromise;
      listeners.get("fetch")({
        request: {method: "GET", url: "https://example.test" + path, mode: path === "/" ? "navigate" : "cors"},
        respondWith(value) { responsePromise = value; }
      });
      return responsePromise;
    }
  };
}

function goodSchedule(updatedAt = new Date().toISOString()) {
  return {
    class: "9Г", status: "ok", updatedAt, days: [{
      date: "2026-12-01", weekday: "Вторник", isSchoolDay: true,
      lessons: [{number: 2, subject: "Физика", start: "09:35", end: "10:15", room: "307"}]
    }]
  };
}

test("failed shell prefetch leaves the previous app cache intact", async () => {
  const worker = createWorker(async url => url === "./icon.svg"
    ? new Response("missing", {status: 404})
    : new Response("asset", {status: 200}));
  await worker.seed("timetable-9g-v38", "./index.html", new Response("previous shell"));
  await assert.rejects(worker.lifecycle("install"), /Cache prefetch failed/);
  const oldShell = await worker.cached("timetable-9g-v38", "./index.html");
  assert.equal(await oldShell.text(), "previous shell");
  assert.equal(worker.skipWaitingCalls, 0);
});

test("successful shell install activates the new cache and preserves last-good data", async () => {
  const worker = createWorker(async () => new Response("asset", {status: 200}));
  const lastGoodKey = "https://example.test/schedule.json";
  const lastGood = new Response(JSON.stringify(goodSchedule()));
  await worker.seed("timetable-9g-last-good-v1", lastGoodKey, lastGood);
  await worker.seed("timetable-9g-v38", "./index.html", new Response("previous shell"));
  await worker.lifecycle("install");
  assert.equal(worker.skipWaitingCalls, 1);
  await worker.seed("timetable-9g-v38", "./index.html", new Response("previous shell"));
  await worker.lifecycle("activate");
  const names = worker.cacheNames();
  assert.ok(names.includes("timetable-9g-v39"));
  assert.ok(names.includes("timetable-9g-last-good-v1"));
  assert.equal(names.includes("timetable-9g-v38"), false);
  assert.equal(worker.claimCalls, 1);
  const saved = await worker.cached("timetable-9g-last-good-v1", lastGoodKey);
  assert.equal((await saved.json()).status, "ok");
});

test("successful response becomes the last-known-good copy", async () => {
  const worker = createWorker(async () => new Response(JSON.stringify(goodSchedule()), {status: 200}));
  const response = await worker.request();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
});

test("unavailable online response falls back to the last successful schedule", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    if (calls === 1) return new Response(JSON.stringify(goodSchedule()), {status: 200});
    return new Response(JSON.stringify({
      class: "9Г", status: "unavailable", updatedAt: null, days: [],
      message: "Расписание временно недоступно."
    }), {status: 200});
  });
  await worker.request();
  const response = await worker.request("/schedule.json?v=2");
  const data = await response.json();
  assert.equal(data.status, "stale");
  assert.equal(data.days.length, 1);
  assert.equal(response.headers.get("X-Schedule-Source"), "last-good-cache");
});

test("offline response is explicitly marked and retains the last good data", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    if (calls === 1) return new Response(JSON.stringify(goodSchedule()), {status: 200});
    throw new Error("offline");
  });
  await worker.request();
  const response = await worker.request("/schedule.json?v=2");
  const data = await response.json();
  assert.equal(data.status, "stale");
  assert.equal(data.days.length, 1);
  assert.equal(response.headers.get("X-Schedule-Source"), "offline-cache");
});

test("last-known-good data remains available through a long school break", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    if (calls === 1) return new Response(JSON.stringify(goodSchedule()), {status: 200});
    throw new Error("offline");
  });
  await worker.request();
  worker.advance(30 * 24 * 60 * 60 * 1000);
  const response = await worker.request("/schedule.json?v=2");
  const data = await response.json();
  assert.equal(data.status, "stale");
  assert.equal(data.days.length, 1);
  assert.equal(response.headers.get("X-Schedule-Source"), "offline-cache");
});

test("last-known-good data older than one school year is rejected", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    if (calls === 1) return new Response(JSON.stringify(goodSchedule()), {status: 200});
    throw new Error("offline");
  });
  await worker.request();
  worker.advance(371 * 24 * 60 * 60 * 1000);
  const response = await worker.request("/schedule.json?v=2");
  const data = await response.json();
  assert.equal(data.status, "unavailable");
  assert.deepEqual(data.days, []);
});

test("old successful network data is downgraded to stale instead of shown as current", async () => {
  const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const worker = createWorker(async () => new Response(JSON.stringify(goodSchedule(old)), {status: 200}));
  const response = await worker.request();
  const data = await response.json();
  assert.equal(data.status, "stale");
  assert.match(data.message, /старше 7 дней/);
});

test("old successful network data beyond one school year is unavailable", async () => {
  const old = new Date(Date.now() - 371 * 24 * 60 * 60 * 1000).toISOString();
  const worker = createWorker(async () => new Response(JSON.stringify(goodSchedule(old)), {status: 200}));
  const response = await worker.request();
  const data = await response.json();
  assert.equal(data.status, "unavailable");
  assert.deepEqual(data.days, []);
});

test("future-dated schedules are not stored as last-known-good data", async () => {
  let calls = 0;
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const worker = createWorker(async () => {
    calls++;
    if (calls === 1) return new Response(JSON.stringify(goodSchedule(future)), {status: 200});
    throw new Error("offline");
  });
  await worker.request();
  const response = await worker.request("/schedule.json?v=2");
  const data = await response.json();
  assert.equal(data.status, "unavailable");
  assert.deepEqual(data.days, []);
});

test("malformed lesson data is not stored as last-known-good data", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    if (calls === 1) {
      const malformed = goodSchedule();
      malformed.days[0].lessons[0].subject = null;
      return new Response(JSON.stringify(malformed), {status: 200});
    }
    throw new Error("offline");
  });
  await worker.request();
  const response = await worker.request("/schedule.json?v=2");
  const data = await response.json();
  assert.equal(data.status, "unavailable");
  assert.deepEqual(data.days, []);
});

test("non-canonical schedule paths are not intercepted", async () => {
  const worker = createWorker(async () => new Response("ordinary", {status: 200}));
  const response = await worker.request("/nested/schedule.json");
  assert.equal(response, undefined);
});

test("invalid lesson numbers are not cached as last-known-good data", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    if (calls === 1) {
      const malformed = goodSchedule();
      malformed.days[0].lessons[0].number = "2";
      return new Response(JSON.stringify(malformed), {status: 200});
    }
    throw new Error("offline");
  });
  await worker.request();
  const response = await worker.request("/schedule.json?v=2");
  const data = await response.json();
  assert.equal(data.status, "unavailable");
  assert.deepEqual(data.days, []);
});


test("zero-based first lesson is accepted and cached as a valid schedule", async () => {
  const schedule = goodSchedule();
  schedule.days[0].lessons[0].number = 0;
  const worker = createWorker(async () => new Response(JSON.stringify(schedule), {status: 200}));
  const response = await worker.request();
  const data = await response.json();
  assert.equal(data.status, "ok");
  assert.equal(data.days[0].lessons[0].number, 0);
});
