import "./lib/error-capture";
import { createHmac } from "node:crypto";
import handler from "@tanstack/react-start/server-entry";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { db } from "./lib/nexora/core.server";
import { runTick } from "./lib/nexora/settlement.server";
import { ensureTelegramWebhook } from "./lib/nexora/telegram.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

const serverEntry = handler as unknown as ServerEntry;

async function runMiniAppOverviewSelfTest(
  env: { TELEGRAM_BOT_TOKEN?: string },
  ctx: unknown,
): Promise<void> {
  const marker = await db().from("system_settings").select("value").eq("key", "miniapp_self_test").maybeSingle();
  if (marker.data) return;

  let userId: string | null = null;
  const checkedAt = new Date().toISOString();
  try {
    const token = env.TELEGRAM_BOT_TOKEN;
    if (!token) throw new Error("Telegram bot token binding is missing");
    const telegramId = 9876543210123;
    const { data: testUser, error: userError } = await db().from("users").insert({
      telegram_id: telegramId,
      first_name: "LEXORA Integration Test",
      referral_code: "LXTEST" + Date.now().toString(36).toUpperCase(),
    }).select("id").single();
    if (userError || !testUser?.id) throw userError ?? new Error("Could not create temporary test user");
    userId = String(testUser.id);

    const { error: balanceError } = await db().from("balances").insert({ user_id: userId });
    if (balanceError) throw balanceError;

    const authDate = Math.floor(Date.now() / 1000).toString();
    const userJson = JSON.stringify({ id: telegramId, first_name: "LEXORA Integration Test" });
    const dataCheckString = "auth_date=" + authDate + "\nuser=" + userJson;
    const secret = createHmac("sha256", "WebAppData").update(token).digest();
    const hash = createHmac("sha256", secret).update(dataCheckString).digest("hex");
    const initData = new URLSearchParams({ auth_date: authDate, user: userJson, hash }).toString();
    const request = new Request("https://telegram-ai-trade.godwin2000vic.workers.dev/api/miniapp/overview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ initData }),
    });
    const response = await serverEntry.fetch(request, env, ctx);
    const payload = await response.json() as {
      user?: { firstName?: string };
      referrals?: { history?: unknown[] };
      rewards?: { history?: unknown[]; milestones?: unknown[] };
      trades?: unknown[];
      deposits?: unknown[];
      withdrawals?: unknown[];
      transactions?: unknown[];
      error?: string;
    };
    const passed = response.status === 200
      && payload.user?.firstName === "LEXORA Integration Test"
      && Array.isArray(payload.referrals?.history)
      && Array.isArray(payload.rewards?.history)
      && Array.isArray(payload.rewards?.milestones)
      && Array.isArray(payload.trades)
      && Array.isArray(payload.deposits)
      && Array.isArray(payload.withdrawals)
      && Array.isArray(payload.transactions);
    await db().from("system_settings").upsert({
      key: "miniapp_self_test",
      value: {
        checked_at: checkedAt,
        passed,
        http_status: response.status,
        referral_history_count: payload.referrals?.history?.length ?? null,
        reward_history_count: payload.rewards?.history?.length ?? null,
        milestone_count: payload.rewards?.milestones?.length ?? null,
        error: payload.error ?? null,
      },
    });
    console.log("LEXORA Mini App production self-test", { passed, httpStatus: response.status });
  } catch (error) {
    await db().from("system_settings").upsert({
      key: "miniapp_self_test",
      value: { checked_at: checkedAt, passed: false, error: error instanceof Error ? error.message : String(error) },
    });
    console.error("LEXORA Mini App production self-test failed", error);
  } finally {
    if (userId) {
      await db().from("balances").delete().eq("user_id", userId);
      await db().from("users").delete().eq("id", userId);
    }
  }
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
      const response = await serverEntry.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },

  async scheduled(event: { scheduledTime: number; cron: string }, env: { ENABLE_SCHEDULED_TICK?: string; ENABLE_MINIAPP_SELFTEST?: string; TELEGRAM_BOT_TOKEN?: string }, ctx: unknown) {
    if (env.ENABLE_MINIAPP_SELFTEST === "true") await runMiniAppOverviewSelfTest(env, ctx);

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
