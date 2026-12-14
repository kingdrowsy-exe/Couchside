import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { config } from "./config.js";
import { NotConfiguredError } from "./settingsStore.js";
import { UnsafeUrlError } from "./outboundUrl.js";
import { CONTENT_SECURITY_POLICY, isLoopbackHost, redactSecrets, redactUrl } from "./requestGuards.js";
import { READ_LIMIT, createRateLimiter, isRateLimitedRoute, rateLimitKey } from "./rateLimit.js";
import { onDemandRoutes } from "./routes/ondemand.js";
import { liveRoutes } from "./routes/live.js";
import { streamRoutes } from "./routes/stream.js";
import { settingsRoutes } from "./routes/settings.js";
import { popularRoutes } from "./routes/popular.js";
import { detailsRoutes } from "./routes/details.js";
import { traktRoutes } from "./routes/trakt.js";
import { sportsRoutes } from "./routes/sports.js";
import { guideRoutes } from "./routes/guide.js";
import { startGuideRunner } from "./guideStore.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// A malformed/truncated HTTP response from a flaky upstream provider (Xtream, Plex, etc.)
// can trip an internal assertion in Node's HTTP client (undici) that throws outside of any
// request's own promise chain - Fastify's per-request error handling can't catch that, and
// left unhandled it takes the whole process down over one bad response from one provider.
// Log it and keep serving instead - especially important here since a packaged desktop app
// has no one watching a terminal to notice and restart it.
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception (server staying up):", redactSecrets(err instanceof Error ? err.message : String(err)));
});
process.on("unhandledRejection", (reason) => {
  const text = reason instanceof Error ? reason.message : String(reason);
  console.error("Unhandled rejection (server staying up):", redactSecrets(text));
});

export async function createApp() {
  const app = Fastify({
    logger: {
      serializers: {
        req(request) {
          return {
            method: request.method,
            url: redactUrl(request.url),
            host: request.headers.host,
            remoteAddress: request.ip,
          };
        },
      },
    },
  });

  const readLimiter = createRateLimiter(READ_LIMIT);

  app.addHook("onRequest", async (request, reply) => {
    if (!isLoopbackHost(request.headers.host)) {
      return reply.code(403).send({ error: "forbidden" });
    }
    reply.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    if (request.method === "GET" && isRateLimitedRoute(request.url) && !readLimiter.allow(rateLimitKey(request.url))) {
      reply.header("Retry-After", "1");
      return reply.code(429).send({ error: "slow_down" });
    }
  });

  app.setErrorHandler((err: Error, request, reply) => {
    if (err instanceof NotConfiguredError) {
      reply.code(409).send({ error: "not_configured", service: err.service });
      return;
    }
    if (err instanceof UnsafeUrlError) {
      reply.code(400).send({ error: "That URL is not allowed" });
      return;
    }
    request.log.error({ err: redactSecrets(err.message) }, "request failed");
    reply.code(500).send({ error: "internal_error" });
  });

  await app.register(settingsRoutes);
  await app.register(onDemandRoutes);
  await app.register(popularRoutes);
  await app.register(liveRoutes);
  await app.register(streamRoutes);
  await app.register(detailsRoutes);
  await app.register(traktRoutes);
  await app.register(sportsRoutes);
  await app.register(guideRoutes);

  const webDist = path.join(__dirname, "../../web/dist");
  const indexHtml = path.join(webDist, "index.html");
  if (!fs.existsSync(indexHtml)) {
    const message = `Web bundle missing at ${indexHtml}`;
    app.log.error(message);
    app.setNotFoundHandler((request, reply) => {
      if (request.raw.url?.startsWith("/api")) {
        reply.code(404).send({ error: "Not found" });
        return;
      }
      reply.code(500).type("text/plain; charset=utf-8").send(message);
    });
    return app;
  }

  await app.register(fastifyStatic, { root: webDist, wildcard: false });
  app.setNotFoundHandler((request, reply) => {
    if (request.raw.url?.startsWith("/api")) {
      reply.code(404).send({ error: "Not found" });
      return;
    }
    reply.sendFile("index.html");
  });

  return app;
}

export async function startServer() {
  const app = await createApp();
  startGuideRunner();
  await app.listen({ port: config.port, host: "127.0.0.1" });
  return app;
}

// Runnable standalone (`node dist/index.js`) for testing this copy outside Electron;
// the packaged app instead imports startServer() directly from electron/main.js.
const isMain = path.resolve(process.argv[1] ?? "") === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
