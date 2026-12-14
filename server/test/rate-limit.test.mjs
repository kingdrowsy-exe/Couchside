import assert from "node:assert/strict";
import test from "node:test";
import { READ_LIMIT, createRateLimiter, isRateLimitedRoute } from "../dist/rateLimit.js";
import { createApp } from "../dist/index.js";

test("a read limiter allows a normal burst and then rejects the same key", () => {
  let now = 1_000_000;
  const limiter = createRateLimiter({ capacity: 3, refillPerSecond: 1, now: () => now });
  assert.equal(limiter.allow("/api/sports/scoreboard?league=nfl"), true);
  assert.equal(limiter.allow("/api/sports/scoreboard?league=nfl"), true);
  assert.equal(limiter.allow("/api/sports/scoreboard?league=nfl"), true);
  assert.equal(limiter.allow("/api/sports/scoreboard?league=nfl"), false);
  assert.equal(limiter.allow("/api/sports/scoreboard?league=mlb"), true);
  now += 1000;
  assert.equal(limiter.allow("/api/sports/scoreboard?league=nfl"), true);
});

test("playback and settings are not rate limited routes", () => {
  assert.equal(isRateLimitedRoute("/api/sports/scoreboard?league=nfl"), true);
  assert.equal(isRateLimitedRoute("/api/ondemand"), true);
  assert.equal(isRateLimitedRoute("/api/popular/expand?type=movie"), true);
  assert.equal(isRateLimitedRoute("/api/details/movie/1"), true);
  assert.equal(isRateLimitedRoute("/api/live/channels"), true);
  assert.equal(isRateLimitedRoute("/api/settings/status"), false);
  assert.equal(isRateLimitedRoute("/api/stream/live/12"), false);
  assert.equal(isRateLimitedRoute("/api/hls?u=http%3A%2F%2Fcdn%2Fa.ts"), false);
});

test("the local API slows a repeated scoreboard read and still serves settings", async () => {
  const app = await createApp();
  const codes = [];
  for (let i = 0; i < READ_LIMIT.capacity + 1; i += 1) {
    const res = await app.inject({ method: "GET", url: "/api/sports/scoreboard?league=nope" });
    codes.push(res.statusCode);
  }
  assert.equal(codes.slice(0, READ_LIMIT.capacity).every((code) => code === 400), true);
  assert.equal(codes[READ_LIMIT.capacity], 429);

  const otherLeague = await app.inject({ method: "GET", url: "/api/sports/scoreboard?league=also-nope" });
  assert.equal(otherLeague.statusCode, 400);

  for (let i = 0; i < READ_LIMIT.capacity + 2; i += 1) {
    const res = await app.inject({ method: "GET", url: "/api/settings/status" });
    assert.equal(res.statusCode, 200);
  }

  await app.close();
});
