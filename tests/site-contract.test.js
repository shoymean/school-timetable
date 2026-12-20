const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const read = file => {
  const content = fs.readFileSync(path.join(root, file), "utf8");
  if (file === "docs/index.html") {
    return content + "\n" + fs.readFileSync(path.join(root, "docs/app.js"), "utf8");
  }
  return content;
};
const exists = file => fs.existsSync(path.join(root, file));

test("site entry point references its required app assets", () => {
  const html = read("docs/index.html");
  for (const fragment of [
    'let payload=null,selected=0,weekIndex=0,displayedWeekStart=null,loadSequence=0,activeLoadController=null,userSelectedDay=false,lastEkaterinburgDate=null;',
    'const requestId=++loadSequence;',
    "function todayEkaterinburg(){",
    'timeZone:"Asia/Yekaterinburg",year:"numeric",month:"2-digit",day:"2-digit"',
    'function ekaterinburgClock(){',
    'timeZone:"Asia/Yekaterinburg"',
    'lastEkaterinburgDate',
    'signal:controller.signal',
    'requestId!==loadSequence',
    'data.class!=="9Г"',
    'Number.isInteger(lesson.number)',
    'String(l.number).padStart(2,"0")',
    'http-equiv="Content-Security-Policy"',
    'src="./app.js" defer',
    "script-src 'self';",
    'const esc=s=>String(s??"-").replace(/[&<>"\']/g',
    '<html lang="ru">',
    '<link rel="manifest" href="./manifest.webmanifest">',
    'const API="./schedule.json";',
    'navigator.serviceWorker.register("./sw.js"',
    'id="week-prev"',
    'id="week-next"',
    'displayedWeekStart',
    'На эту неделю расписание ещё не опубликовано',
    '$("week-next").disabled=currentWeekIndex<0||currentWeekIndex>=weeks.length-1;',
    'function adjacentAvailableWeek(weeks,current,direction){',
    'id="days"',
    'id="schedule"',
    'typeof l.room==="string"&&l.room.trim()?l.room.trim():"-"',
    'id="status"',
    'function preferredDayIndex(days,today){',
    'function syncEkaterinburgDate(){',
    'if(index>=0)b.onclick=()=>selectDay(index);',
    '<span class="room-label">Кабинет</span>',
    '<span>КАБИНЕТ</span>',
    'id="widget-next"',
    'id="widget-next-room"',
    'id="widget-timer"',
    'function updateDashboardWidgets(){',
    'function updateLessonTimer(day,now,state=getLessonState(day,now)){',
    'function activateDashboardWidgets(){',
    'button.addEventListener("click"',
  ]) {
    assert.ok(html.includes(fragment), `Missing site contract: ${fragment}`);
  }

  assert.ok(!read("docs/index.html").includes("<script>"), "the page must not keep an inline script");
  for (const asset of [
    "docs/app.js",
    "docs/manifest.webmanifest",
    "docs/sw.js",
    "docs/icon.svg",
    "docs/hero.svg",
    "docs/preview.svg",
    "docs/schedule.json"
  ]) {
    assert.ok(exists(asset), `Required asset is missing: ${asset}`);
  }
});

test("web app manifest has a valid local start path and existing icons", () => {
  const manifest = JSON.parse(read("docs/manifest.webmanifest"));
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);

  for (const icon of manifest.icons) {
    assert.ok(icon.src && !/^https?:/i.test(icon.src));
    assert.ok(exists(path.join("docs", icon.src)), `Missing manifest icon: ${icon.src}`);
  }
});

test("subject abbreviations expand to official names and lesson notes stay separate", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes('"рмг":"Россия — мои горизонты"'));
  assert.ok(html.includes('"ров":"Разговоры о важном"'));
  assert.ok(html.includes('"обзр":"Основы безопасности и защиты Родины"'));
  assert.ok(html.includes('"стат":"Вероятность и статистика"'));
  assert.ok(html.includes('"труд":"Технология"'));
  assert.ok(html.includes('"техн":"Технология"'));
  assert.ok(html.includes('const lessonNotes=lesson=>'));
  assert.ok(html.includes('class="subject-note"'));
  assert.ok(html.includes('const normalizeSubjectKey=value=>'));
});

test("published schedule follows the frontend data contract", () => {
  const data = JSON.parse(read("docs/schedule.json"));
  assert.equal(data.class, "9Г");
  assert.ok(["ok", "stale", "unavailable"].includes(data.status));
  assert.ok(Array.isArray(data.days));

  if (data.status === "ok" || data.status === "stale") {
    assert.ok(Number.isFinite(Date.parse(data.updatedAt)), "A usable schedule needs updatedAt");
    assert.ok(data.days.length > 0, "A usable schedule needs at least one day");
  }

  for (const day of data.days) {
    assert.ok(day && typeof day === "object");
    assert.ok(day.date === null || /^\d{4}-\d{2}-\d{2}$/.test(day.date));
    assert.ok(Array.isArray(day.lessons));
    for (const lesson of day.lessons) {
      assert.ok(Number.isInteger(lesson.number) && lesson.number >= 0);
      assert.ok(typeof lesson.subject === "string" && lesson.subject.trim().length > 0);
      for (const key of ["start", "end"]) {
        assert.ok(
          lesson[key] === null || lesson[key] === undefined || /^\d{2}:\d{2}$/.test(lesson[key]),
          `Invalid lesson ${key}: ${lesson[key]}`
        );
      }
      assert.ok(lesson.room === null || lesson.room === undefined || typeof lesson.room === "string");
    }
  }
});


test("timetable refresh workflow runs daily and can also be started manually", () => {
  const workflow = read(".github/workflows/update-schedule.yml");
  assert.ok(workflow.includes("workflow_dispatch:"));
  assert.ok(workflow.includes("\n  schedule:"));
  assert.ok(workflow.includes('cron: "15 13 * * *"'));
  assert.ok(!workflow.includes("schedule_guard"));
  assert.ok(!workflow.includes("backup_guard"));
  assert.ok(workflow.includes("python backend/app.py"));
  assert.ok(workflow.includes("python backend/validate_schedule.py docs/schedule.json --max-age-days 1"));
  assert.ok(workflow.includes("git push"));
});

test("website refreshes and synchronizes its date when resumed or reconnected", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes("setInterval(updateCurrentLesson,30*1000);"));
  assert.ok(html.includes('document.addEventListener("visibilitychange",()=>{'));
  assert.ok(html.includes('if(document.visibilityState==="visible")updateCurrentLesson();'));
  assert.ok(html.includes('window.addEventListener("online",()=>load());'));
});

test("week navigation stops at weeks with published schedule", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes('const currentWeekIndex=weeks.indexOf(start);'));
  assert.ok(html.includes('$("week-prev").disabled=currentWeekIndex<=0;'));
  assert.ok(html.includes('$("week-next").disabled=currentWeekIndex<0||currentWeekIndex>=weeks.length-1;'));
  const start = html.indexOf("function adjacentAvailableWeek(weeks,current,direction){");
  const end = html.indexOf("\nfunction renderCalendar", start);
  const adjacentAvailableWeek = require("node:vm").runInNewContext(
    html.slice(start, end) + "\nadjacentAvailableWeek"
  );
  const weeks = ["2026-12-14", "2026-12-21", "2027-01-04"];
  assert.equal(adjacentAvailableWeek(weeks, weeks[0], -1), null);
  assert.equal(adjacentAvailableWeek(weeks, weeks[0], 1), weeks[1]);
  assert.equal(adjacentAvailableWeek(weeks, weeks[1], -1), weeks[0]);
  assert.equal(adjacentAvailableWeek(weeks, weeks[2], 1), null);
  assert.equal(adjacentAvailableWeek(weeks, "2026-12-28", 1), null);
});

test("date selection advances after the last lesson only when the user has not chosen a date", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes('if(!userSelectedDay&&day?.date===today&&schoolDayIsOver){'));
  assert.ok(html.includes('entry.item.date>today'));
  assert.ok(html.includes('selected=next.index;'));
  assert.ok(html.includes('if(dateChanged||!displayedWeekStart)displayedWeekStart=weekStart(payload.days[selected]?.date);'));
  assert.ok(html.includes('function syncEkaterinburgDate(){'));
  assert.ok(html.includes('if(lastEkaterinburgDate===today)return false;'));
  assert.ok(html.includes('if(dateChanged)lastEkaterinburgDate=today;'));
  assert.ok(html.includes('if(!userSelectedDay&&payload?.days?.length){'));
  assert.ok(html.includes('document.addEventListener("visibilitychange"'));
  assert.ok(html.includes('window.addEventListener("online",()=>load());'));
  assert.ok(html.includes('displayedWeekStart=weekStart(next.item.date);'));
  assert.ok(html.includes('const retained=payload.days.findIndex(day=>day.date===previousSelectedDate);'));
  assert.ok(html.includes('if(retained>=0&&!isWeekendDay(payload.days[retained]))selected=retained;'));
  assert.ok(html.includes('setInterval(updateCurrentLesson,30*1000);'));
});

test("static schedule cadence is not exposed in the page metrics", () => {
  const html = read("docs/index.html");
  assert.ok(!html.includes("Каждый час · 12:17-23:17 МСК"));
  assert.ok(!html.includes("Понедельник - пятница"));
  assert.ok(html.includes('aria-label="Информация на сегодня"'));
});

test("dashboard contains only the remaining lesson widgets", () => {
  const html = read("docs/index.html");
  const positions = ["widget-next", "widget-timer"].map(id => html.indexOf('id="' + id + '"'));
  assert.ok(positions.every(position => position >= 0));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  assert.ok(!html.includes('id="widget-count"'));
  assert.ok(!html.includes('id="widget-break"'));
  assert.ok(!html.includes("function updateBreakWidget("));
  assert.ok(html.includes(".metrics{grid-template-columns:repeat(2,minmax(0,1fr))}"));
  assert.ok(html.includes(".metrics{grid-template-columns:1fr}"));
  assert.ok(!html.includes("function fmtDate("));
  assert.ok(!html.includes("DAYS_SHORT"));
  assert.ok(!html.includes("\\n.scroll-progress"));
});

test("date picker uses the same compact bold labels on desktop and mobile", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes('function fmtCompactDate(s){'));
  assert.ok(html.includes('month:"short"'));
  assert.ok(html.includes('const shortNames=["Пн.","Вт.","Ср.","Чт.","Пт."];'));
  assert.ok(html.includes("b.innerHTML='<span class=\"daynav-name\">'+shortNames[i]+'</span><small>'+esc(fmtCompactDate(iso))+'</small>';"));
  assert.ok(!html.includes('class="daynav-name-full"'));
  assert.ok(!html.includes('class="daynav-date-full"'));
  assert.ok(html.includes("grid-template-columns:repeat(5,minmax(0,1fr))!important"));
  assert.ok(!html.includes("repeat(7,minmax(0,1fr))"));
  assert.ok(html.includes("font:800 9px/1.1 var(--mono)!important"));
  assert.ok(html.includes("font:800 12px/1.1 var(--sans)!important"));
});;


test("weekly plan hides weekends and automatically selects a school day", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes("function isWeekendDay(day){"));
  assert.ok(html.includes("for(let i=0;i<5;i++){"));
  assert.ok(html.includes("&&!isWeekendDay(entry.item)"));
  assert.ok(html.includes("&&!isWeekendDay(day)"));
  assert.ok(html.includes("endDate.setUTCDate(endDate.getUTCDate()+4)"));
  assert.ok(html.includes("!isWeekendDay(entry.item)"));

  const start = html.indexOf("function isWeekendDay(day){");
  const end = html.indexOf("\nfunction selectDay", start);
  const helpers = html.slice(start, end);
  const {isWeekendDay, preferredDayIndex} = require("node:vm").runInNewContext(helpers + "\n({isWeekendDay,preferredDayIndex})");
  const days = [
    {date:"2026-12-18",weekday:"Пятница"},
    {date:"2026-12-19",weekday:"Суббота"},
    {date:"2026-12-20",weekday:"Воскресенье"},
    {date:"2026-12-21",weekday:"Понедельник"}
  ];
  assert.equal(isWeekendDay(days[0]), false);
  assert.equal(isWeekendDay(days[1]), true);
  assert.equal(isWeekendDay(days[2]), true);
  assert.equal(preferredDayIndex(days, "2026-12-19"), 3);
  assert.equal(preferredDayIndex(days, "2026-12-20"), 3);
  assert.equal(preferredDayIndex(days, "2026-12-22"), 3);
  assert.equal(preferredDayIndex(days, "2026-12-17"), 0);
});

test("remaining mobile dashboard widgets keep their vertical order", () => {
  const html = read("docs/index.html");
  const order = [html.indexOf("#widget-next{order:1}"), html.indexOf("#widget-timer{order:2}")];
  assert.ok(order.every(index => index >= 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("dashboard separates current and next lessons and keeps both timers", () => {
  const html = read("docs/index.html");
  for (const fragment of [
    'id="widget-current-value"', 'id="widget-current-room"',
    'id="widget-next-value"', 'id="widget-next-room"',
    'id="widget-timer-end"', 'id="widget-timer-next"',
    'function getLessonState(day,now){',
    'item.start<=now&&now<item.end',
    'item.start>now',
    'function formatRemainingMinutes(minutes){',
    'active.end-now',
    'next.start-now',
    'Каб. \"+roomText(item.lesson)'
  ]) assert.ok(html.includes(fragment), `Missing dashboard behavior: ${fragment}`);
});
test("cafeteria appears once after the ordinal lesson and other gaps show a break", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes('const cafeteriaAfterIndex={"Понедельник":1,"Вторник":1,"Четверг":1,"Среда":2,"Пятница":2};'));
  assert.ok(html.includes('lessons.indexOf(previous)===targetIndex'));
  assert.ok(html.includes('const breakInProgress=!!(!active&&previous&&next&&previous.end<=now&&now<next.start);'));
  assert.ok(html.includes('else if(state.cafeteria){'));
  assert.ok(html.includes('currentValue.textContent="Столовая";'));
  assert.ok(html.includes('else if(state.breakInProgress){'));
  assert.ok(html.includes('currentValue.textContent="Перемена идет";'));
  assert.ok(html.includes('return {lessons,active,next,previous,cafeteria,breakInProgress};'));

  const start = html.indexOf("function getLessonState(day,now){");
  const end = html.indexOf("\nfunction updateDashboardWidgets", start);
  const source = html.slice(start, end);
  const getLessonState = require("node:vm").runInNewContext(
    'const timeToMinutes=value=>typeof value==="string"&&/^\\d{2}:\\d{2}$/.test(value)?Number(value.slice(0,2))*60+Number(value.slice(3)):null;\n' +
    source + "\ngetLessonState"
  );
  const lessons = [
    {number: 2, start: "09:00", end: "09:40"},
    {number: 4, start: "09:50", end: "10:30"},
    {number: 5, start: "10:40", end: "11:20"},
    {number: 6, start: "11:30", end: "12:10"}
  ];
  const state = (weekday, now) => getLessonState({weekday, lessons}, now);
  assert.equal(state("Вторник", 9 * 60 + 45).cafeteria, null);
  assert.equal(state("Вторник", 9 * 60 + 45).breakInProgress, true);
  assert.ok(state("Вторник", 10 * 60 + 35).cafeteria);
  assert.equal(state("Среда", 10 * 60 + 35).cafeteria, null);
  assert.ok(state("Среда", 11 * 60 + 25).cafeteria);
  assert.ok(state("Пятница", 11 * 60 + 25).cafeteria);
  assert.ok(state("Понедельник", 10 * 60 + 35).cafeteria);
  assert.ok(state("Четверг", 10 * 60 + 35).cafeteria);
  assert.equal(state("Суббота", 9 * 60 + 45).cafeteria, null);
  assert.equal(state("Вторник", 12 * 60 + 15).breakInProgress, false);
});
test("today timetable highlights both the active and next lesson", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes('data-lesson-index='));
  assert.ok(html.includes('.lesson.next{'));
  assert.ok(html.includes('.next-badge{'));
  assert.ok(html.includes('const nextLessonIndex=state.next?day.lessons.indexOf(state.next.lesson):-1;'));
  assert.ok(html.includes('Number(el.dataset.lessonIndex)===nextLessonIndex'));
  assert.ok(html.includes('nextBadge.textContent="СЛЕДУЮЩИЙ"'));
  assert.ok(html.includes('currentBadge.textContent="СЕЙЧАС"'));
});

test("Russian count formatting uses correct noun forms for lesson and schedule-day counts", () => {
  const html = read("docs/index.html");
  assert.ok(html.includes('const rules=new Intl.PluralRules("ru");'));
  assert.ok(html.includes('const formatCount=(n,forms)=>\u0060${n} ${plural(n,forms)}\u0060;'));
  const start = html.indexOf('const rules=new Intl.PluralRules("ru");');
  const end = html.indexOf("\nfunction todayEkaterinburg", start);
  const declarations = html.slice(start, end);
  assert.ok(declarations.includes("const formatCount="), "The page must define one shared Russian count formatter.");
  const format = require("node:vm").runInNewContext(declarations + "; formatCount");
  const forms = ["урок", "урока", "уроков"];
  const expected = ["0 уроков","1 урок","2 урока","3 урока","4 урока","5 уроков","6 уроков","7 уроков","8 уроков","9 уроков","10 уроков","11 уроков","12 уроков","13 уроков","14 уроков","15 уроков","16 уроков","17 уроков","18 уроков","19 уроков","20 уроков","21 урок","22 урока","23 урока","24 урока","25 уроков"];
  expected.forEach((value, number) => assert.equal(format(number, forms), value));
  assert.equal(format(101, forms), "101 урок");
  assert.equal(format(104, forms), "104 урока");
  assert.ok(html.includes('formatCount(lessons.length,["урок","урока","уроков"])'));
  assert.ok(html.includes('formatCount(daysInWeek,["день с расписанием","дня с расписанием","дней с расписанием"])'));
});
