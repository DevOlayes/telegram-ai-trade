import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { createHmac, timingSafeEqual } from "node:crypto";
import { db, getSettings } from "@/lib/nexora/core.server";

const workerEnv = env as unknown as { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_BOT_USERNAME?: string };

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

export const Route = createFileRoute("/api/miniapp/overview")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = workerEnv.TELEGRAM_BOT_TOKEN;
        if (!token) return Response.json({ error: "Telegram authentication is not configured." }, { status: 503 });
        let input: { initData?: unknown };
        try { input = await request.json() as typeof input; }
        catch { return Response.json({ error: "Invalid request." }, { status: 400 }); }
        const verified = verify(typeof input.initData === "string" ? input.initData : "", token);
        if (!verified) return Response.json({ error: "Telegram session is invalid or expired. Reopen LEXORA from Telegram." }, { status: 401 });
        let telegramUser: { id?: number; first_name?: string };
        try { telegramUser = JSON.parse(verified["user"] || "{}") as typeof telegramUser; }
        catch { return Response.json({ error: "Telegram user details are invalid." }, { status: 401 }); }
        if (!Number.isSafeInteger(telegramUser.id) || Number(telegramUser.id) <= 0) {
          return Response.json({ error: "Telegram account could not be verified." }, { status: 401 });
        }

        try {
          const { data: user, error: userError } = await db().from("users")
            .select("id,telegram_id,username,first_name,referral_code,status,created_at,bonus_claimed,bonus_amount,bonus_expires_at,bonus_expired_at,bonus_used").eq("telegram_id", telegramUser.id).maybeSingle();
          if (userError) throw userError;
          if (!user) return Response.json({ error: "Your LEXORA account was not found. Start the bot first, then reopen the Mini App." }, { status: 404 });
          if (user.status === "blocked") return Response.json({ error: "This LEXORA account is restricted." }, { status: 403 });

          const paymentSettings = await getSettings();
          const [balance, tradesResult, referralsResult, rewardsResult, depositsResult, withdrawalsResult, transactionsResult, milestonesResult, userMilestonesResult] = await Promise.all([
            db().from("balances").select("balance,bonus,profit,referral_balance").eq("user_id", user.id).maybeSingle(),
            db().from("trades").select("id,symbol,direction,amount,entry_price,current_price,take_profit,stop_loss,potential_profit,potential_loss,pnl,status,result,opened_at,expires_at,settled_at,duration_minutes").eq("user_id", user.id).order("opened_at", { ascending: false }).limit(50),
            db().from("referrals").select("id,status,reward_amount,created_at,qualified_at").eq("referrer_id", user.id).order("created_at", { ascending: false }).limit(100),
            db().from("referral_rewards").select("id,kind,amount,status,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(100),
            db().from("deposits").select("id,amount,unique_amount,wallet_address,status,tx_hash,created_at,credited_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(10),
            db().from("withdrawals").select("id,amount,status,wallet_address,service_fee_amount,service_fee_status,created_at,updated_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(10),
            db().from("transactions").select("id,kind,amount,balance_after,note,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(20),
            db().from("milestones").select("id,active_referrals,reward_amount").eq("active", true).order("active_referrals"),
            db().from("user_milestones").select("milestone_id,reached_at").eq("user_id", user.id),
          ]);
          for (const result of [balance, tradesResult, referralsResult, rewardsResult, depositsResult, withdrawalsResult, transactionsResult, milestonesResult, userMilestonesResult]) {
            if (result.error) throw result.error;
          }

          const referrals = referralsResult.data ?? [];
          const rewards = rewardsResult.data ?? [];
          const reached = new Map((userMilestonesResult.data ?? []).map((row: { milestone_id: string; reached_at: string }) => [row["milestone_id"], row["reached_at"]]));
          const trades = (tradesResult.data ?? []) as Array<Record<string, unknown>>;
          const settled = trades.filter((trade) => trade["status"] === "settled");
          const wins = settled.filter((trade) => trade["result"] === "win").length;
          const losses = settled.filter((trade) => trade["result"] === "loss").length;
          const sumRewards = rewards.reduce((sum: number, reward: { amount: number }) => sum + Number(reward.amount || 0), 0);

          return Response.json({
            user: {
              firstName: user.first_name || telegramUser.first_name || "Trader",
              referralCode: user.referral_code,\n              referralLink: `https://t.me/${workerEnv.TELEGRAM_BOT_USERNAME ?? "nexoraiaxbot"}?start=${encodeURIComponent(String(user.referral_code))}`,
              telegramId: Number(user.telegram_id),
              username: user.username == null ? null : String(user.username),
              status: String(user.status ?? "active"),
              createdAt: String(user.created_at ?? ""),
              bonusClaimed: Boolean(user.bonus_claimed),
              bonusAmount: Number(user.bonus_amount ?? 0),
              bonusExpiresAt: user.bonus_expires_at == null ? null : String(user.bonus_expires_at),
              bonusExpiredAt: user.bonus_expired_at == null ? null : String(user.bonus_expired_at),
              bonusUsed: Boolean(user.bonus_used),
            },
            balance: balance.data ?? { balance: 0, bonus: 0, profit: 0, referral_balance: 0 },
            paymentSettings: { feeWallet: String(paymentSettings.fee_wallet ?? ""), serviceFee: Number(paymentSettings.service_fee ?? 4), welcomeBonus: Number(paymentSettings.welcome_bonus ?? 25) },
            referrals: {
              invited: referrals.length,
              active: referrals.filter((row: { status: string }) => row["status"] === "active").length,
              rewards: rewards.filter((row: { kind: string }) => row["kind"] === "referral").reduce((sum: number, row: { amount: number }) => sum + Number(row["amount"] || 0), 0),
              history: referrals.map((row: Record<string, unknown>) => ({
                id: String(row["id"]), status: String(row["status"] ?? "pending"), rewardAmount: Number(row["reward_amount"] ?? 0),
                createdAt: String(row["created_at"] ?? ""), qualifiedAt: row["qualified_at"] == null ? null : String(row["qualified_at"]),
              })),
            },
            rewards: {
              history: rewards.map((row: Record<string, unknown>) => ({
                id: String(row["id"]), kind: String(row["kind"] ?? "referral"), amount: Number(row["amount"] ?? 0),
                status: String(row["status"] ?? "pending"), createdAt: String(row["created_at"] ?? ""),
              })),
              milestones: (milestonesResult.data ?? []).map((row: Record<string, unknown>) => ({
                id: String(row["id"]), activeReferrals: Number(row["active_referrals"] ?? 0),
                rewardAmount: Number(row["reward_amount"] ?? 0), reached: reached.has(String(row["id"])),
                reachedAt: reached.get(String(row["id"])) ?? null,
              })),
            },
            tradeStats: { sampleSize: trades.length, wins, losses, netPnl: settled.reduce((sum, trade) => sum + Number(trade["pnl"] ?? 0), 0) },
            deposits: (depositsResult.data ?? []).map((row: Record<string, unknown>) => ({
              id: String(row["id"]), amount: Number(row["amount"] ?? 0), uniqueAmount: Number(row["unique_amount"] ?? 0),
              walletAddress: String(row["wallet_address"] ?? ""), status: String(row["status"] ?? ""), txHash: row["tx_hash"] == null ? null : String(row["tx_hash"]),
              createdAt: String(row["created_at"] ?? ""), creditedAt: row["credited_at"] == null ? null : String(row["credited_at"]),
            })),
            withdrawals: (withdrawalsResult.data ?? []).map((row: Record<string, unknown>) => ({
              id: String(row["id"]), amount: Number(row["amount"] ?? 0), status: String(row["status"] ?? ""),
              walletAddress: String(row["wallet_address"] ?? ""), feeAmount: Number(row["service_fee_amount"] ?? 0), feeStatus: String(row["service_fee_status"] ?? ""),
              createdAt: String(row["created_at"] ?? ""), updatedAt: String(row["updated_at"] ?? ""),
            })),
            transactions: (transactionsResult.data ?? []).map((row: Record<string, unknown>) => ({
              id: String(row["id"]), kind: String(row["kind"] ?? ""), amount: Number(row["amount"] ?? 0),
              balanceAfter: Number(row["balance_after"] ?? 0), note: row["note"] == null ? "" : String(row["note"]),
              createdAt: String(row["created_at"] ?? ""),
            })),
            trades: trades.map((row) => ({
              id: String(row["id"]), direction: String(row["direction"] ?? ""), symbol: String(row["symbol"] ?? ""),
              amount: Number(row["amount"] ?? 0), entryPrice: Number(row["entry_price"] ?? 0), currentPrice: Number(row["current_price"] ?? 0), takeProfit: Number(row["take_profit"] ?? 0), stopLoss: Number(row["stop_loss"] ?? 0), potentialProfit: Number(row["potential_profit"] ?? 0), potentialLoss: Number(row["potential_loss"] ?? 0),
              pnl: row["pnl"] == null ? null : Number(row["pnl"]), status: String(row["status"] ?? ""),
              result: row["result"] == null ? null : String(row["result"]), openedAt: String(row["opened_at"] ?? ""),
              expiresAt: String(row["expires_at"] ?? ""), settledAt: row["settled_at"] == null ? null : String(row["settled_at"]),
              durationMinutes: Number(row["duration_minutes"] ?? 0),
            })),
          }, { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });
        } catch (error) {
          console.error("LEXORA Mini App overview failed", error);
          return Response.json({ error: "We couldn't load your account right now. Please try again." }, {
            status: 500, headers: { "Cache-Control": "no-store" },
          });
        }
      },
    },
  },
});
