import assert from "node:assert/strict";
import test from "node:test";
import {
  canCatchUp,
  dueToStart,
  expandSeries,
  programTitleKey,
  recordingSecondsLeft,
  timeshiftDurationMinutes,
  timeshiftStamp,
} from "../dist/guidePlan.js";

test("timeshift stamps are UTC and durations are whole minutes", () => {
  assert.equal(timeshiftStamp(Date.UTC(2026, 0, 15, 20, 5, 30)), "2026-01-15:20-05");
  assert.equal(timeshiftDurationMinutes(0, 90_000), 2);
  assert.equal(timeshiftDurationMinutes(0, 0), 1);
});

test("catch-up is a finished program inside the archive", () => {
  const now = 10_000_000;
  assert.equal(canCatchUp(now - 1000, now, true, 7), true);
  assert.equal(canCatchUp(now + 1000, now, true, 7), false);
  assert.equal(canCatchUp(now - 1000, now, false, 7), false);
  assert.equal(canCatchUp(now - 8 * 24 * 60 * 60 * 1000, now, true, 7), false);
});

test("record series keeps future airings of the same title", () => {
  const now = 5_000;
  const jobs = expandSeries(
    12,
    "SportsCenter",
    1_000,
    4_000,
    [
      { title: "SportsCenter", start: 1_000, end: 4_000 },
      { title: "SportsCenter!", start: 6_000, end: 9_000 },
      { title: "Other", start: 6_000, end: 9_000 },
      { title: "SportsCenter", start: 500, end: 900 },
    ],
    now,
  );
  assert.deepEqual(jobs.map((job) => job.start), [6_000]);
  assert.equal(programTitleKey("SportsCenter!"), "sportscenter");
});

test("a recording is due only while it is still on", () => {
  const job = { channelId: 1, title: "Game", start: 1_000, end: 120_000, series: false };
  assert.deepEqual(dueToStart([job], 500), []);
  assert.equal(dueToStart([job], 1_000).length, 1);
  assert.deepEqual(dueToStart([job], 110_000), []);
  assert.equal(recordingSecondsLeft(120_000, 1_000), 119);
  assert.equal(recordingSecondsLeft(10_000, 1_000), 30);
});
