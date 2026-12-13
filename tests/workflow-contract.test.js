const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const workflow = fs.readFileSync(
  path.join(root, ".github/workflows/update-schedule.yml"),
  "utf8"
);
const site = fs.readFileSync(path.join(root, "docs/index.html"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "docs/manifest.webmanifest"), "utf8"));
const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
const contributing = fs.readFileSync(path.join(root, "CONTRIBUTING.md"), "utf8");

test("timetable workflow runs daily at 18:15 Yekaterinburg time and can be started manually", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /cron:\s*["']15 13 \* \* \*["']/);
  assert.match(workflow, /18:15 Asia\/Yekaterinburg/);
  assert.doesNotMatch(workflow, /15 0 \* \* \*/);
  assert.match(workflow, /ref:\s*main/);
  assert.doesNotMatch(workflow, /^\s*push:/m);
  assert.match(workflow, /contents:\s*write/);
  assert.match(workflow, /python backend\/app\.py/);
  assert.match(workflow, /git push/);
  assert.match(workflow, /group:\s*update-timetable/);
  assert.match(workflow, /cancel-in-progress:\s*false/);
  assert.match(workflow, /timeout-minutes:\s*15/);
  assert.match(workflow, /python backend\/validate_schedule\.py docs\/schedule\.json --max-age-days 1/);
  assert.match(workflow, /pip-audit --requirement backend\/requirements\.txt/);
  assert.match(workflow, /node --test tests\/\*\.test\.js/);
  const parseStep = workflow.indexOf("name: Download and parse the timetable");
  const validationStep = workflow.indexOf("name: Validate timetable before publication");
  const publishStep = workflow.indexOf("name: Publish timetable data");
  assert.ok(parseStep >= 0 && parseStep < validationStep && validationStep < publishStep);
});

test("freshness monitor allows delayed scheduled execution", () => {
  const monitor = fs.readFileSync(path.join(root, ".github/workflows/monitor-schedule.yml"), "utf8");
  assert.match(monitor, /cron:\s*["']30 16 \* \* \*["']/);
  assert.match(monitor, /workflow_dispatch:/);
  assert.match(monitor, /actions\/runs/);
  assert.match(monitor, /GITHUB_TOKEN/);
  assert.match(monitor, /13:15/);
});

test("website does not poll the schedule or refresh on visibility/network events", () => {
  assert.doesNotMatch(site, /setInterval\([^\n]*load\(/);
  assert.doesNotMatch(site, /visibilitychange[^\n]*load\(/);
  assert.doesNotMatch(site, /addEventListener\(["']online["'],\s*load/);
  assert.match(site, /Обновить расписание · владелец/);
  assert.match(site, /class="owner-tag"[^>]*>@shoymean/);
  assert.doesNotMatch(site, /—|–/);
});

test("manifest and documentation describe the app without obsolete refresh time", () => {
  assert.doesNotMatch(manifest.description, /автоматическ/i);
  assert.match(readme, /## Возможности/);
  assert.doesNotMatch(readme, /## Обновление расписания/);
  assert.match(contributing, /18:15/);
  assert.doesNotMatch(contributing, /05:15|00:15|15 0 \* \* \*/);
  assert.doesNotMatch(readme, /05:15|00:15|15 0 \* \* \*/);
});

test("daily timetable run creates a restorable backup artifact", () => {
  assert.match(workflow, /upload-artifact/);
  assert.match(workflow, /retention-days: 90/);
  assert.match(workflow, /download-artifact/);
  assert.match(workflow, /cmp docs\/schedule\.json/);
});
