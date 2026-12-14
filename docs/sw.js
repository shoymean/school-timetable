const CACHE = "timetable-9g-v44";
const GOOD_CACHE = "timetable-9g-last-good-v1";
const ASSETS = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg", "./icon-180.png", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png", "./hero.svg", "./theme.css", "./preview.svg"];
const SCHEDULE_URL = new URL("./schedule.json", self.registration.scope).href;
const SCHEDULE_PATH = new URL(SCHEDULE_URL).pathname;
const STATIC_URLS = new Set(ASSETS.map(asset => new URL(asset, self.registration.scope).href));
const MAX_FRESH_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_STALE_AGE_MS = 370 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;

function hasScheduleShape(data) {
  if (!data || typeof data !== "object" || data.class !== "9Г" ||
      !Array.isArray(data.days) || data.days.length === 0) return false;
  return data.days.every(day => {
    if (!day || typeof day !== "object" || !Array.isArray(day.lessons)) return false;
    if (day.date != null && !/^\d{4}-\d{2}-\d{2}$/.test(day.date)) return false;
    return day.lessons.every(lesson => lesson && Number.isInteger(lesson.number) &&
      lesson.number >= 0 && typeof lesson.subject === "string" && lesson.subject.trim().length > 0 &&
      ["start", "end"].every(key => lesson[key] == null || /^\d{2}:\d{2}$/.test(lesson[key])) &&
      (lesson.room == null || typeof lesson.room === "string"));
  });
}

function isFreshTimestamp(value) {
  if (typeof value !== "string") return false;
  const updated = Date.parse(value);
  const age = Date.now() - updated;
  return Number.isFinite(updated) && age >= -MAX_FUTURE_SKEW_MS && age <= MAX_FRESH_AGE_MS;
}
function isUsableStaleTimestamp(value) {
  if (typeof value !== "string") return false;
  const updated = Date.parse(value);
  const age = Date.now() - updated;
  return Number.isFinite(updated) && age >= -MAX_FUTURE_SKEW_MS && age <= MAX_STALE_AGE_MS;
}

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // Migrate the previously cached successful timetable from v10 before clearing the old cache.
    try {
      const legacy = await caches.open("timetable-9g-v10");
      const saved = await legacy.match(SCHEDULE_URL);
      if (saved) {
        const data = await saved.clone().json();
        if (data.status === "ok" && hasScheduleShape(data) && isUsableStaleTimestamp(data.updatedAt)) {
          const good = await caches.open(GOOD_CACHE);
          await good.put(SCHEDULE_URL, saved);
        }
      }
    } catch {}
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith("timetable-9g-v") && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
function responseFromData(data, source) {
  return new Response(JSON.stringify(data), {status: 200, headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Schedule-Source": source
  }});
}
async function lastGoodResponse(source, message) {
  const cache = await caches.open(GOOD_CACHE);
  const saved = await cache.match(SCHEDULE_URL);
  if (!saved) return null;
  try {
    const data = await saved.clone().json();
    if (data.status !== "ok" || !hasScheduleShape(data) || !isUsableStaleTimestamp(data.updatedAt)) {
      await cache.delete(SCHEDULE_URL);
      return null;
    }
    data.status = "stale";
    data.message = message;
    data.warnings = [...(Array.isArray(data.warnings) ? data.warnings : []), message];
    return responseFromData(data, source);
  } catch {
    await cache.delete(SCHEDULE_URL);
    return null;
  }
}
self.addEventListener("fetch", event => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname === SCHEDULE_PATH) {
    event.respondWith((async () => {
      const goodCache = await caches.open(GOOD_CACHE);
      try {
        const response = await fetch(request, {cache: "no-store"});
        if (response.ok) {
          let data;
          try { data = await response.clone().json(); } catch { data = null; }
          if (data && data.status === "ok" && hasScheduleShape(data)) {
            if (isFreshTimestamp(data.updatedAt)) {
              await goodCache.put(SCHEDULE_URL, response.clone());
              return response;
            }
            if (isUsableStaleTimestamp(data.updatedAt)) {
              data.status = "stale";
              data.message = "Данные расписания старше 7 дней. Показана последняя доступная копия.";
              data.warnings = [...(Array.isArray(data.warnings) ? data.warnings : []), data.message];
              return responseFromData(data, "stale-network");
            }
            const fallback = await lastGoodResponse("last-good-cache", "Полученные данные слишком старые. Показана последняя доступная копия.");
            return fallback || responseFromData({
              class: "9Г", updatedAt: null, days: [], status: "unavailable",
              message: "Расписание недоступно: последняя копия старше 370 дней."
            }, "unavailable");
          }
          if (data && data.status === "stale" && hasScheduleShape(data)) {
            if (isUsableStaleTimestamp(data.updatedAt)) return response;
            const fallback = await lastGoodResponse("last-good-cache", "Сохранённая копия устарела. Показана последняя доступная копия.");
            return fallback || responseFromData({
              class: "9Г", updatedAt: null, days: [], status: "unavailable",
              message: "Расписание недоступно: последняя копия старше 370 дней."
            }, "unavailable");
          }
          const fallback = await lastGoodResponse("last-good-cache", "Обновление не удалось. Показана последняя успешная копия.");
          return fallback || response;
        }
      } catch {}
      const fallback = await lastGoodResponse("offline-cache", "Нет подключения к интернету. Показаны сохранённые данные.");
      return fallback || responseFromData({
        class: "9Г", updatedAt: null, days: [], status: "unavailable",
        message: "Расписание недоступно: нет подключения и сохранённой копии за последние 370 дней."
      }, "unavailable");
    })());
    return;
  }
  if (!STATIC_URLS.has(request.url) && request.mode !== "navigate") return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request, {cache: "no-store"});
      if (response.ok) {
        const cache = await caches.open(CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      return (await caches.match(request)) ||
        (request.mode === "navigate" && await caches.match("./index.html")) ||
        Response.error();
    }
  })());
});
