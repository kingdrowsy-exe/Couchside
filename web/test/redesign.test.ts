import assert from "node:assert/strict";
import test from "node:test";
import { homeRoute } from "../src/homeRoute.ts";
import { createVisiblePoll } from "../src/utils/visiblePoll.ts";

test("Sports is home when any service is connected", () => {
  const blank = { plex: false, silo: false, emby: false, xtream: false };
  assert.equal(homeRoute(blank), "/settings");
  assert.equal(homeRoute({ ...blank, xtream: true }), "/sports");
  assert.equal(homeRoute({ ...blank, plex: true }), "/sports");
  assert.equal(homeRoute({ ...blank, silo: true }), "/sports");
  assert.equal(homeRoute({ ...blank, emby: true }), "/sports");
});

test("a hidden tab does not schedule scoreboard polling", () => {
  let visible = false;
  let loads = 0;
  const scheduled: Array<() => void> = [];
  const cancelled: number[] = [];
  const poll = createVisiblePoll(
    () => {
      loads += 1;
    },
    60_000,
    () => visible,
    (fn) => {
      scheduled.push(fn);
      return scheduled.length;
    },
    (id) => {
      cancelled.push(id);
    },
  );

  poll.start();
  assert.equal(loads, 0);
  assert.equal(scheduled.length, 0);

  poll.onVisibilityChange();
  assert.equal(loads, 0);
  assert.equal(scheduled.length, 0);

  visible = true;
  poll.onVisibilityChange();
  assert.equal(loads, 1);
  assert.equal(scheduled.length, 1);

  scheduled[0]?.();
  assert.equal(loads, 2);

  visible = false;
  poll.onVisibilityChange();
  assert.equal(cancelled.length, 1);
  assert.equal(scheduled.length, 1);
  assert.equal(loads, 2);
});
