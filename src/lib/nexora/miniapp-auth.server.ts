import { env } from "cloudflare:workers";
import { createHmac, timingSafeEqual } from "node:crypto";
import { db } from "./core.server";

const workerEnv = env as unknown as { TELEGRAM_BOT_TOKEN?: string };

function verify(initData: string, token: string): Record<string, string> | null {
  if (!initData || initData.length > 8192) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;
  const authDate = Number(params.get("auth_date"));
  const now = Date.now() / 1000;
  if (!Number.isFinite(authDate) || authDate > now + 60 || now - authDate > 86400) return null;
  const check = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => key + "=" + value)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const expected = createHmac("sha256", secret).update(check).digest();
  const supplied = Buffer.from(hash, "hex");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  return Object.fromEntries(params.entries());
}

export async function authenticateMiniApp(initData: string) {
  const token = workerEnv.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false as const, status: 503, error: "Telegram authentication is not configured." };
  const verified = verify(initData, token);
  if (!verified) return { ok: false as const, status: 401, error: "Telegram session is invalid or expired. Reopen LEXORA from Telegram." };
  let telegramUser: { id?: number };
  try { telegramUser = JSON.parse(verified["user"] || "{}") as typeof telegramUser; }
  catch { return { ok: false as const, status: 401, error: "Telegram user details are invalid." }; }
  if (!Number.isSafeInteger(telegramUser.id) || Number(telegramUser.id) <= 0) {
    return { ok: false as const, status: 401, error: "Telegram account could not be verified." };
  }
  const { data: user, error } = await db().from("users")
    .select("id,telegram_id,status,bonus_claimed")
    .eq("telegram_id", telegramUser.id)
    .maybeSingle();
  if (error) return { ok: false as const, status: 500, error: "Could not load your LEXORA account." };
  if (!user) return { ok: false as const, status: 404, error: "Your LEXORA account was not found. Start the bot first, then reopen the Mini App." };
  if (user.status === "blocked") return { ok: false as const, status: 403, error: "This LEXORA account is restricted." };
  return { ok: true as const, user: user as { id: string; telegram_id: number; status: string; bonus_claimed: boolean } };
}
