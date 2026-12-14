import assert from "node:assert/strict";
import test from "node:test";
import { guideBox, nowAndNext, scoreEvent } from "../src/player/programs.ts";

const hour = 60 * 60 * 1000;

test("now and next follow the clock", () => {
  const listings = [
    { id: "a", title: "First", start: "1000", end: "2000" },
    { id: "b", title: "Second", start: "2000", end: "3000" },
    { id: "c", title: "Third", start: "3000", end: "4000" },
  ];
  const hit = nowAndNext(listings, 2500 * 1000);
  assert.equal(hit.now?.title, "Second");
  assert.equal(hit.next?.title, "Third");
  assert.equal(nowAndNext(listings, 500 * 1000).now, null);
  assert.equal(nowAndNext(listings, 500 * 1000).next?.title, "First");
});

test("a listing is placed inside the visible guide window", () => {
  const window = { start: 0, end: 6 * hour };
  const box = guideBox({ id: "a", title: "Game", start: String(hour / 1000), end: String((3 * hour) / 1000) }, window);
  assert.ok(box);
  assert.ok(Math.abs(box.left - (100 / 6)) < 0.01);
  assert.ok(Math.abs(box.width - (200 / 6)) < 0.01);
  assert.equal(guideBox({ id: "b", title: "Old", start: "1", end: "2" }, { start: 10_000, end: 20_000 }), null);
});

test("a score card fires when a side's score goes up, not on the first reading", () => {
  const game = {
    id: "1",
    league: "nhl",
    startTime: "",
    state: "in",
    detail: "3rd",
    away: { abbr: "TBL", name: "Lightning", short: "Lightning", score: 1 },
    home: { abbr: "STL", name: "Blues", short: "Blues", score: 2 },
    featured: true,
  };
  const first = scoreEvent(null, game);
  assert.equal(first?.card, "");
  assert.equal(scoreEvent(first.snap, game), null);
  const next = scoreEvent(first.snap, { ...game, away: { ...game.away, score: 2 } });
  assert.equal(next?.card, "TBL scores · TBL 2, STL 2");
});
