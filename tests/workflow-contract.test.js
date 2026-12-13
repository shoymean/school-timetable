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

test("timetable workflow can only be started manually", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s*schedule:/m);
  assert.doesNotMatch(workflow, /cron:/);
  assert.doesNotMatch(workflow, /schedule_guard/);
  assert.doesNotMatch(workflow, /backup_guard/);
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

test("website does not poll the schedule or refresh on visibility/network events", () => {
  assert.doesNotMatch(site, /setInterval\([^\n]*load\(/);
  assert.doesNotMatch(site, /visibilitychange[^\n]*load\(/);
  assert.doesNotMatch(site, /addEventListener\(["']online["'],\s*load/);
  assert.match(site, /Обновить расписание · владелец/);
  assert.match(site, /class="owner-tag"[^>]*>@shoymean/);
  assert.doesNotMatch(site, /—|–/);
});

test("manifest and README do not promise automatic timetable refresh", () => {
  assert.doesNotMatch(manifest.description, /автоматическ/i);
  assert.doesNotMatch(readme, /^## Обновление расписания/m);
  assert.doesNotMatch(readme, /автоматическ/i);
});
