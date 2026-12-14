import type { FastifyInstance } from "fastify";
import { addRecording, addReminder, listGuide, removeRecording, removeReminder } from "../guideStore.js";

export async function guideRoutes(app: FastifyInstance) {
  app.get("/api/live/guide", async () => listGuide());

  app.post("/api/live/reminders", async (request, reply) => {
    const body = request.body as { channelId?: number; channelName?: string; title?: string; start?: number; end?: number };
    if (!body?.channelId || !body.title || !body.start || !body.end) {
      return reply.code(400).send({ error: "channel, title, start, and end are required" });
    }
    return addReminder({
      channelId: Number(body.channelId),
      channelName: body.channelName ?? "",
      title: body.title,
      start: Number(body.start),
      end: Number(body.end),
    });
  });

  app.delete("/api/live/reminders/:id", async (request) => {
    removeReminder((request.params as { id: string }).id);
    return { ok: true };
  });

  app.post("/api/live/recordings", async (request, reply) => {
    const body = request.body as { channelId?: number; title?: string; start?: number; end?: number; series?: boolean };
    if (!body?.channelId || !body.title || !body.start || !body.end) {
      return reply.code(400).send({ error: "channel, title, start, and end are required" });
    }
    const recordings = await addRecording({
      channelId: Number(body.channelId),
      title: body.title,
      start: Number(body.start),
      end: Number(body.end),
      series: body.series === true,
    });
    return { recordings };
  });

  app.delete("/api/live/recordings/:id", async (request) => {
    removeRecording((request.params as { id: string }).id);
    return { ok: true };
  });
}
