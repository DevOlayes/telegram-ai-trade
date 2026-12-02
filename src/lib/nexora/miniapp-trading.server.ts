import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "cloudflare:workers";
import { applyBalance, db, getBalance, getSettings, toCents, track } from "./core.server";
import { decideOutcome, planTrade, sizeTrade, type TradePlan } from "./engine.server";
const workerEnv = env as unknown as { TELEGRAM_BOT_TOKEN?: string };
const RISK = "balanced";
const platforms = ["whatsapp", "telegram", "x", "facebook"] as const;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const sign = (value: string) => createHmac("sha256", workerEnv.TELEGRAM_BOT_TOKEN || "").update(value).digest("base64url");
function makeToken(payload: Record<string, unknown>) { const body = encode(payload); return body + "." + sign(body); }
function readToken(token: string, userId: string): TradePlan | null {
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expected = Buffer.from(sign(body));
  const supplied = Buffer.from(signature);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString()) as { userId: string; expires: number; plan: TradePlan };
    if (data.userId !== userId || data.expires < Date.now() || !data.plan?.symbol || !["LONG", "SHORT"].includes(data.plan.direction)) return null;
    return data.plan;
  } catch { return null; }
}
async function shareGate(userId: string) {
  const { data: user } = await db().from("users").select("trade_unlock_until,share_platforms").eq("id", userId).maybeSingle();
  if (user?.trade_unlock_until && new Date(String(user.trade_unlock_until)).getTime() > Date.now()) return { locked: false, done: [] as string[] };
  const { count, error } = await db().from("trades").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "settled").eq("result", "win");
  if (error) throw error;
  if (!count) return { locked: false, done: [] as string[] };
  return { locked: true, done: Array.isArray(user?.share_platforms) ? user.share_platforms as string[] : [] };
}
export async function miniAppTrade(userId: string, input: { action?: string; platform?: string; token?: string; amount?: number }) {
  const action = input.action || "plan";
  if (action === "share") {
    if (!platforms.includes(input.platform as typeof platforms[number])) throw new Error("Choose a supported sharing platform.");
    const gate = await shareGate(userId);
    if (!gate.locked) return { unlocked: true };
    if (gate.done.includes(input.platform!)) throw new Error("That platform is already counted. Choose another.");
    const next = [...gate.done, input.platform!];
    if (next.length < 2) {
      await db().from("users").update({ share_platforms: next }).eq("id", userId);
      return { unlocked: false, shared: next.length };
    }
    const until = new Date(Date.now() + 24 * 3600000).toISOString();
    await db().from("users").update({ share_platforms: [], trade_unlock_until: until }).eq("id", userId);
    await track(userId, "trading_unlocked", { platforms: next, source: "miniapp" });
    return { unlocked: true, until };
  }
  if (action === "plan") {
    const gate = await shareGate(userId);
    if (gate.locked) return { locked: true, shared: gate.done, required: 2 };
    const settings = await getSettings();
    const balance = await getBalance(userId);
    if (toCents(balance.balance) < 100) throw new Error("You need at least $1.00 in your cash balance to start a trade. Deposit or invite friends to top up.");
    const plan = await planTrade(settings);
    const factor = settings.risk_profiles[RISK] ?? 0.25;
    const recommendation = sizeTrade(Number(balance.balance), factor, plan.confidence, settings);
    await track(userId, "ai_recommendation", { ...plan, source: "miniapp" });
    const preview = sizeTrade(recommendation.amount, 1, plan.confidence, settings);
    const maxStake = Number((settings as unknown as { max_stake?: number }).max_stake ?? 500);
    return { plan, recommendedAmount: recommendation.amount, recommendedPotentialProfit: preview.potential_profit, recommendedPotentialLoss: preview.potential_loss, maxStake, balance: Number(balance.balance), token: makeToken({ userId, expires: Date.now() + 10 * 60_000, plan }) };
  }
  if (action === "execute") {
    const plan = readToken(String(input.token || ""), userId);
    if (!plan) throw new Error("This trade recommendation has expired. Generate a new one.");
    const gate = await shareGate(userId);
    if (gate.locked) throw new Error("Trading access has expired. Complete the two-platform share requirement to continue.");
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || toCents(amount) < 100) throw new Error("Enter a valid trade amount of at least $1.00.");
    const settings = await getSettings();
    const balance = await getBalance(userId);
    if (toCents(amount) > toCents(balance.balance)) throw new Error("Your available cash balance has changed. Refresh and try again.");
    const maxStake = Number((settings as unknown as { max_stake?: number }).max_stake ?? 500);
    if (toCents(amount) > toCents(maxStake)) throw new Error("The maximum amount per trade is " + maxStake.toFixed(2) + " USDT.");
    const { data: duplicate, error: duplicateError } = await db().from("trades").select("id").eq("user_id", userId).eq("status", "active").gte("opened_at", new Date(Date.now() - 15000).toISOString()).limit(1);
    if (duplicateError) throw duplicateError;
    if (duplicate?.length) throw new Error("A trade was just opened on your account. Refresh Activity before starting another.");
    const factor = settings.risk_profiles[RISK] ?? 0.25;
    const sized = sizeTrade(amount, 1, plan.confidence, settings);
    const leverage = factor >= 0.4 ? 10 : factor >= 0.2 ? 5 : 2;
    const { data: recent, error: recentError } = await db().from("trades").select("result").eq("user_id", userId).eq("status", "settled").order("settled_at", { ascending: false }).limit(50);
    if (recentError) throw recentError;
    const now = Date.now();
    const id = crypto.randomUUID();
    const { data: trade, error } = await db().from("trades").insert({
      id, user_id: userId, symbol: plan.symbol, direction: plan.direction, amount, leverage,
      risk_profile: RISK, entry_price: plan.entry_price, take_profit: plan.take_profit,
      stop_loss: plan.stop_loss, current_price: plan.entry_price, confidence: plan.confidence,
      duration_minutes: plan.duration_minutes, potential_profit: sized.potential_profit,
      potential_loss: sized.potential_loss,
      target_outcome: decideOutcome(plan.confidence, settings, { settled: recent?.length ?? 0, lastResult: recent?.[0]?.result ?? null }),
      expires_at: new Date(now + plan.duration_minutes * 60000).toISOString(),
    }).select("*").single();
    if (error) throw error;
    const bonusSpent = Math.min(Number(balance.bonus ?? 0), amount);
    await applyBalance(userId, { balance: -amount, bonus: -bonusSpent }, { kind: "trade_open", amount: -amount, ref_id: id });
    if (bonusSpent > 0 && toCents(Number(balance.bonus ?? 0)) - toCents(bonusSpent) <= 0) {
      await db().from("users").update({ bonus_used: true, bonus_used_at: new Date().toISOString() }).eq("id", userId);
    }
    await track(userId, "trade_opened", { symbol: trade.symbol, amount: trade.amount, risk: RISK, accepted_ai: true, source: "miniapp" });
    return { trade: { id: String(trade.id), symbol: String(trade.symbol), direction: String(trade.direction), amount: Number(trade.amount), durationMinutes: Number(trade.duration_minutes), potentialProfit: Number(trade.potential_profit), potentialLoss: Number(trade.potential_loss), expiresAt: String(trade.expires_at) } };
  }
  throw new Error("Unsupported trading action.");
}
