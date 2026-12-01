import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { db } from "./lib/nexora/core.server";
import { runTick } from "./lib/nexora/settlement.server";
import { ensureTelegramWebhook } from "./lib/nexora/telegram.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;
  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;
  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },

  async scheduled(event: { scheduledTime: number; cron: string }, env: { ENABLE_SCHEDULED_TICK?: string }) {
    try {
      const webhookStatus = await ensureTelegramWebhook();
      await db().from("system_settings").upsert({
        key: "telegram_webhook_health",
        value: { checked_at: new Date().toISOString(), ...webhookStatus },
      });
      console.log("Telegram webhook check", webhookStatus);
    } catch (error) {
      console.error("Telegram webhook registration check failed", error);
    }

    if (env.ENABLE_SCHEDULED_TICK !== "true") return;

    try {
      const result = await runTick();
      console.log("LEXORA scheduled tick completed", {
        cron: event.cron,
        scheduledTime: event.scheduledTime,
        ...result,
      });
    } catch (error) {
      console.error("LEXORA scheduled tick failed", error);
      throw error;
    }
  },
};
