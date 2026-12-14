import assert from "node:assert/strict";
import test from "node:test";
import {
  LIVE_HLS_CONFIG,
  MEDIA_RECOVERY_LIMIT,
  NETWORK_RETRY_LIMIT,
  WAITING_RECOVER_MS,
  applyLiveAction,
  initialLiveRecovery,
  onLiveFatal,
  onLivePlaying,
  onWaitingElapsed,
  stallResumePosition,
} from "../src/player/liveHls.ts";

test("live playback stays just behind the edge and catches a late segment without a seek", () => {
  assert.equal(LIVE_HLS_CONFIG.lowLatencyMode, false);
  assert.ok(LIVE_HLS_CONFIG.liveSyncDuration >= 2 && LIVE_HLS_CONFIG.liveSyncDuration <= 4);
  assert.ok(LIVE_HLS_CONFIG.liveMaxLatencyDuration <= 20);
  assert.ok(LIVE_HLS_CONFIG.maxLiveSyncPlaybackRate > 1 && LIVE_HLS_CONFIG.maxLiveSyncPlaybackRate <= 1.1);
  assert.equal(LIVE_HLS_CONFIG.liveDurationInfinity, true);
  assert.equal(LIVE_HLS_CONFIG.liveSyncMode, "buffered");
});

test("live buffer settings stay inside a short IPTV playlist", () => {
  assert.equal(LIVE_HLS_CONFIG.backBufferLength, 15);
  assert.equal(LIVE_HLS_CONFIG.liveBackBufferLength, 15);
  assert.equal(LIVE_HLS_CONFIG.maxBufferLength, 8);
  assert.equal(LIVE_HLS_CONFIG.maxMaxBufferLength, 16);
  assert.equal(LIVE_HLS_CONFIG.maxBufferHole, 1);
  assert.equal(LIVE_HLS_CONFIG.nudgeOffset, 0.2);
  assert.equal(LIVE_HLS_CONFIG.nudgeMaxRetry, 6);
  assert.equal(LIVE_HLS_CONFIG.fragLoadingMaxRetry, 4);
});

test("stall recovery never asks hls.js to jump to the live edge", () => {
  assert.equal(stallResumePosition(12.5), 12.5);
  assert.equal(stallResumePosition(0), 0);
  assert.equal(stallResumePosition(-1), 0);
  assert.equal(stallResumePosition(Number.NaN), 0);
  assert.equal(stallResumePosition(Number.POSITIVE_INFINITY), 0);
  assert.notEqual(stallResumePosition(-1), -1);
});

test("a live media error resets the decoder at most three times per 30 seconds", () => {
  let state = initialLiveRecovery();
  const position = stallResumePosition(18);
  for (let i = 0; i < MEDIA_RECOVERY_LIMIT; i++) {
    const step = onLiveFatal(state, "media", "bufferAppendError", position, 5_000 + i);
    assert.equal(step.action.kind, "recover-media");
    assert.equal(step.action.position, 18);
    state = step.state;
  }
  const blocked = onLiveFatal(state, "media", "bufferAppendError", position, 6_000);
  assert.equal(blocked.action.kind, "fail");

  const later = onLiveFatal(state, "media", "bufferAppendError", position, 5_000 + 30_000);
  assert.equal(later.action.kind, "recover-media");
});

test("a live network error reloads with backoff instead of stopping after one failure", () => {
  let state = initialLiveRecovery();
  const delays = [];
  for (let i = 0; i < NETWORK_RETRY_LIMIT; i++) {
    const step = onLiveFatal(state, "network", "manifestLoadError", stallResumePosition(4), 0);
    assert.equal(step.action.kind, "retry-network");
    assert.equal(step.action.position, 4);
    delays.push(step.action.delayMs);
    state = step.state;
  }
  assert.deepEqual(delays, [500, 1000, 2000, 4000, 8000, 8000]);
  assert.equal(onLiveFatal(state, "network", "manifestLoadError", 4, 0).action.kind, "fail");

  const resumed = onLivePlaying(state);
  const again = onLiveFatal(resumed, "network", "fragLoadError", 4, 0);
  assert.equal(again.action.kind, "retry-network");
  assert.equal(again.action.delayMs, 500);
});

test("waiting longer than twelve seconds, after the picture has started, reloads the playhead", () => {
  assert.equal(WAITING_RECOVER_MS, 12_000);
  const action = onWaitingElapsed(stallResumePosition(11));
  assert.deepEqual(action, { kind: "reload", position: 11 });

  const calls = [];
  const hls = {
    config: { startPosition: -1 },
    startLoad(position) {
      calls.push(["start", position]);
    },
    recoverMediaError() {
      calls.push(["recover", this.config.startPosition]);
    },
  };
  applyLiveAction({ kind: "recover-media", position: 11 }, hls, () => {});
  assert.deepEqual(calls, [["recover", 11]]);
  assert.equal(hls.config.startPosition, 11);

  let scheduled;
  applyLiveAction({ kind: "retry-network", position: 11, delayMs: 500 }, hls, (delay, run) => {
    scheduled = { delay, run };
  });
  assert.equal(scheduled.delay, 500);
  scheduled.run();
  applyLiveAction(action, hls, () => {});
  assert.deepEqual(calls, [
    ["recover", 11],
    ["start", 11],
    ["start", 11],
  ]);
});
