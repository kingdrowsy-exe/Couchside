import assert from "node:assert/strict";
import http from "node:http";
import { describe, mock, test } from "node:test";
import { armProcessKill, SEGMENT_TRANSCODE_TIMEOUT_MS } from "../dist/audioTranscode.js";
import { createApp } from "../dist/index.js";
import { signHlsPath } from "../dist/hlsAuth.js";
import {
  OUTBOUND_IDLE_MS,
  classifyOutboundError,
  createIdleWatch,
  fetchOutbound,
} from "../dist/outboundUrl.js";

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

describe("outbound timeouts", { concurrency: 1 }, () => {
test("an idle upstream is aborted and a finished one is returned whole", async () => {
  assert.equal(OUTBOUND_IDLE_MS, 15_000);
  const server = http.createServer((req, res) => {
    if (req.url === "/done") {
      res.writeHead(200, { "content-type": "video/mp2t" });
      res.end("segment");
      return;
    }
    res.writeHead(200, { "content-type": "video/mp2t" });
    res.write("x");
  });
  const port = await listen(server);
  try {
    const done = await fetchOutbound(`http://127.0.0.1:${port}/done`, {}, 1_000);
    assert.equal(await done.response.text(), "segment");

    const started = Date.now();
    const hanging = await fetchOutbound(`http://127.0.0.1:${port}/hang`, {}, 200);
    const reader = hanging.response.body.getReader();
    const first = await reader.read();
    assert.equal(Buffer.from(first.value).toString(), "x");
    await assert.rejects(
      reader.read(),
      (err) => classifyOutboundError(err) === "timeout" || classifyOutboundError(err) === "abort",
    );
    assert.ok(Date.now() - started < 2_000);
  } finally {
    server.close();
  }
});

test("activity resets the idle clock and a caller abort is not a timeout", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const watch = createIdleWatch(15_000);
    mock.timers.tick(14_999);
    assert.equal(watch.signal.aborted, false);
    watch.activity();
    mock.timers.tick(14_999);
    assert.equal(watch.signal.aborted, false);
    mock.timers.tick(1);
    assert.equal(watch.signal.aborted, true);
    assert.equal(classifyOutboundError(watch.signal.reason, watch.signal), "timeout");

    const parent = new AbortController();
    const linked = createIdleWatch(15_000, parent.signal);
    parent.abort();
    assert.equal(linked.signal.aborted, true);
    assert.equal(classifyOutboundError(linked.signal.reason, linked.signal), "abort");
  } finally {
    mock.timers.reset();
  }
});

test("closing the client aborts the upstream fetch", async () => {
  let upstreamClosed = false;
  const upstream = http.createServer((req) => {
    req.on("close", () => {
      upstreamClosed = true;
    });
  });
  const upstreamPort = await listen(upstream);
  const app = await createApp();
  const appPort = await app.listen({ port: 0, host: "127.0.0.1" }).then(() => app.server.address().port);
  const controller = new AbortController();
  try {
    const pending = fetch(`http://127.0.0.1:${appPort}${signHlsPath(`http://127.0.0.1:${upstreamPort}/a.ts`)}`, {
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    await pending.catch(() => {});
    const deadline = Date.now() + 1_000;
    while (!upstreamClosed && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(upstreamClosed, true);
  } finally {
    await app.close();
    upstream.close();
  }
});

test("a hung segment transcode is killed so the slot can be reused", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const signals = [];
    const child = {
      kill(signal) {
        signals.push(signal);
        return true;
      },
    };
    const disarm = armProcessKill(child);
    mock.timers.tick(SEGMENT_TRANSCODE_TIMEOUT_MS - 1);
    assert.deepEqual(signals, []);
    disarm();
    mock.timers.tick(SEGMENT_TRANSCODE_TIMEOUT_MS);
    assert.deepEqual(signals, []);

    const hung = [];
    armProcessKill({
      kill(signal) {
        hung.push(signal);
        return true;
      },
    });
    mock.timers.tick(SEGMENT_TRANSCODE_TIMEOUT_MS);
    assert.deepEqual(hung, ["SIGKILL"]);
  } finally {
    mock.timers.reset();
  }
});
});
