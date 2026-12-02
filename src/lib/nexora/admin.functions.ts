import { createServerFn } from "@tanstack/react-start";
import { requireAdminAuth } from "@/lib/nexora/admin-auth-middleware";
import { z } from "zod";

async function assertAdmin(context: { adminUser?: string }) {
  if (!context.adminUser) throw new Error("Forbidden");
}

export const adminLogin = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => z.object({ username: z.string().min(1).max(100), password: z.string().min(1).max(200) }).parse(input))
  .handler(async ({ data }) => {
    const { loginAdmin } = await import("@/lib/nexora/admin-login.server");
    return loginAdmin(data.username, data.password);
  });

export const adminLogout = createServerFn({ method: "POST" }).handler(async () => {
  const { logoutAdmin } = await import("@/lib/nexora/admin-login.server");
  return logoutAdmin();
});

export const getAdminOverview = createServerFn({ method: "GET" })
  .middleware([requireAdminAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { db } = await import("@/lib/nexora/core.server");
    const [users, trades, withdrawals, referrals, settings] = await Promise.all([
      db()
        .from("users")
        .select("id,telegram_id,username,created_at,bonus_claimed,status,flagged_reason,referral_code")
        .order("created_at", { ascending: false })
        .limit(100),
      db()
        .from("trades")
        .select("id,user_id,symbol,direction,amount,entry_price,take_profit,stop_loss,duration_minutes,result,pnl,status,opened_at")
        .order("opened_at", { ascending: false })
        .limit(100),
      db()
        .from("withdrawals")
        .select("id,user_id,amount,wallet_address,network,status,created_at,service_fee_amount,service_fee_status,service_fee_tx")
        .order("created_at", { ascending: false })
        .limit(100),
      db()
        .from("referrals")
        .select("id,referrer_id,referred_id,status,reward_amount,qualified_at")
        .order("created_at", { ascending: false })
        .limit(100),
      db().from("system_settings").select("key,value").order("key"),
    ]);
    const balances = await db().from("balances").select("user_id,balance,profit,referral_balance");
    const deposits = await db()
      .from("deposits")
      .select("id,user_id,amount,unique_amount,status,tx_hash,created_at")
      .order("created_at", { ascending: false })
      .limit(100);

    const since24 = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const since7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const [totalUsers, users24h, users7d, activeTrades, pendingWithdrawals] = await Promise.all([
      db().from("users").select("id", { count: "exact", head: true }),
      db().from("users").select("id", { count: "exact", head: true }).gte("created_at", since24),
      db().from("users").select("id", { count: "exact", head: true }).gte("created_at", since7d),
      db().from("trades").select("id", { count: "exact", head: true }).eq("status", "active"),
      db().from("withdrawals").select("id", { count: "exact", head: true }).eq("status", "pending"),
    ]);

    const bal = balances.data ?? [];
    const sum = (k: "balance" | "profit") =>
      bal.reduce((a, b) => a + Number((b as Record<string, unknown>)[k] ?? 0), 0);

    return {
      users: users.data ?? [],
      trades: trades.data ?? [],
      withdrawals: withdrawals.data ?? [],
      deposits: deposits.data ?? [],
      referrals: referrals.data ?? [],
      settings: settings.data ?? [],
      balances: bal,
      stats: {
        totalUsers: totalUsers.count ?? 0,
        users24h: users24h.count ?? 0,
        users7d: users7d.count ?? 0,
        activeTrades: activeTrades.count ?? 0,
        pendingWithdrawals: pendingWithdrawals.count ?? 0,
        totalBalance: Number(sum("balance").toFixed(2)),
        totalProfit: Number(sum("profit").toFixed(2)),
      },
    };
  });

export const updateSetting = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((i: unknown) => z.object({ key: z.string(), value: z.string() }).parse(i))
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    const { db } = await import("@/lib/nexora/core.server");
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.value);
    } catch {
      throw new Error("Value must be valid JSON (e.g. 25, true, [30,60], \"market\")");
    }
    await db()
      .from("system_settings")
      .upsert({ key: data.key, value: parsed as object, updated_at: new Date().toISOString() });
    await db().from("admin_actions").insert({
      admin_id: (context as { userId: string }).userId,
      action: "update_setting",
      target: data.key,
      payload: { value: parsed } as object,
    });
    return { ok: true };
  });

export const setWithdrawalStatus = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((i: unknown) =>
    z.object({ id: z.string().uuid(), status: z.enum(["pending", "paid", "rejected"]) }).parse(i),
  )
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    const { db, usd } = await import("@/lib/nexora/core.server");
    const { editPhoto, sendPhoto } = await import("@/lib/nexora/telegram.server");
    const { IMG } = await import("@/lib/nexora/images.server");
    const { data: wd } = await db()
      .from("withdrawals")
      .select("id,user_id,amount,status,message_id,wallet_address,service_fee_status")
      .eq("id", data.id)
      .single();
    if (!wd || wd.status === data.status) return { ok: true };

    if (data.status === "rejected") {
      const refunded = await db().refundWithdrawalAtomic({
        withdrawalId: data.id,
        expectedStatus: "pending",
        status: "rejected",
        ...(wd.service_fee_status === "pending" ? { feeStatusIfPending: "expired" } : {}),
        kind: "withdrawal_refund",
      });
      if (!refunded) throw new Error("Only pending withdrawals can be rejected.");
    } else if (data.status === "paid") {
      const { data: updated } = await db()
        .from("withdrawals")
        .update({ status: "paid", updated_at: new Date().toISOString() })
        .eq("id", data.id)
        .eq("status", "pending")
        .select("id");
      if (!updated?.length) throw new Error("Only pending withdrawals can be marked paid.");
    } else {
      throw new Error("A completed withdrawal cannot be reopened.");
    }

    const { data: user } = await db()
      .from("users")
      .select("telegram_id")
      .eq("id", wd.user_id)
      .maybeSingle();
    if (user) {
      const text =
        data.status === "paid"
          ? `✅ WITHDRAWAL SENT\n\nAmount:\n${usd(wd.amount)}\n\nNetwork:\nTRON (TRC-20)\n\nWallet:\n${wd.wallet_address}\n\nStatus:\nPaid`
          : data.status === "rejected"
            ? `⚠️ WITHDRAWAL REJECTED\n\nAmount:\n${usd(wd.amount)}\n\nThe amount has been returned to your balance.`
            : `⏳ WITHDRAWAL PROCESSING\n\nAmount:\n${usd(wd.amount)}\n\nStatus:\nPending`;
      const photo = data.status === "paid" ? IMG.withdrawSuccess() : IMG.withdrawProcessing();
      const markup = {
        inline_keyboard: [[{ text: "📋 COPY WALLET", copy_text: { text: wd.wallet_address } }]],
      };
      const edited = wd.message_id
        ? await editPhoto(user.telegram_id, wd.message_id, photo, text, markup)
        : null;
      if (!edited) await sendPhoto(user.telegram_id, photo, text, markup);
    }

    await db().from("admin_actions").insert({
      admin_id: (context as { userId: string }).userId,
      action: "withdrawal_status",
      target: data.id,
      payload: { status: data.status } as object,
    });
    return { ok: true };
  });

export const setUserStatus = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((i: unknown) =>
    z.object({ id: z.string().uuid(), status: z.enum(["active", "blocked"]) }).parse(i),
  )
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    const { db } = await import("@/lib/nexora/core.server");
    await db().from("users").update({ status: data.status }).eq("id", data.id);
    await db().from("admin_actions").insert({
      admin_id: (context as { userId: string }).userId,
      action: "user_status",
      target: data.id,
      payload: { status: data.status } as object,
    });
    return { ok: true };
  });

export const getAbandonedWithdrawals = createServerFn({ method: "GET" })
  .middleware([requireAdminAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { abandonedWithdrawals } = await import("@/lib/nexora/payments.server");
    return { rows: await abandonedWithdrawals(14) };
  });

export const sendWithdrawalRecovery = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((i: unknown) => z.object({ userId: z.string().uuid() }).parse(i))
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    const { sendRecoveryMessage } = await import("@/lib/nexora/payments.server");
    const { db } = await import("@/lib/nexora/core.server");
    const ok = await sendRecoveryMessage(data.userId);
    await db().from("admin_actions").insert({
      admin_id: (context as { userId: string }).userId,
      action: "withdrawal_recovery",
      target: String(user.id),
      payload: {} as object,
    });
    return { ok };
  });

const mediaPathSchema = z.string().regex(/^admin\/(image|video)\/[a-f0-9-]{36}\.(jpg|jpeg|png|webp|mp4)$/);

const broadcastInputSchema = z.object({
  title: z.string().max(200).optional(),
  body: z.string().min(1).max(4000),
  mediaId: z.string().default("none"),
  mediaPath: mediaPathSchema.optional(),
  audience: z.enum(["all", "active", "inactive", "depositors", "withdrawers", "abandoned_withdrawals", "imported"]),
  days: z.number().int().min(1).max(365).optional(),
  buttons: z.array(z.object({ text: z.string().min(1).max(64), action: z.string().min(1).max(100) })).max(3).default([]),
});

export const previewBroadcastAudience = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((input: unknown) => z.object({
    audience: broadcastInputSchema.shape.audience,
    days: z.number().int().min(1).max(365).optional(),
  }).parse(input))
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    const { resolveAudience } = await import("@/lib/nexora/broadcast.server");
    const { db } = await import("@/lib/nexora/core.server");
    const recipients = await resolveAudience(data.audience, data.days ? { days: data.days } : {});
    const recipientIds = new Set(recipients.map((recipient) => recipient.user_id));
    const users: { id: string; username: string | null; telegram_id: number | string }[] = [];
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const { data: page, error } = await db()
        .from("users")
        .select("id,username,telegram_id")
        .order("id")
        .range(from, from + pageSize - 1);
      if (error) throw new Error(error.message ?? "Could not load broadcast recipients");
      for (const user of page ?? []) {
        if (recipientIds.has(user.id)) {
          users.push({
            id: user.id,
            username: user.username ?? null,
            telegram_id: user.telegram_id,
          });
        }
      }
      if (!page || page.length < pageSize) break;
    }
    return {
      count: recipients.length,
      users: users.sort((a, b) => Number(a.telegram_id) - Number(b.telegram_id)),
    };
  });

export const listBroadcastMedia = createServerFn({ method: "GET" })
  .middleware([requireAdminAuth])
  .handler(async () => {
    const { listBroadcastMediaKeys, signedBroadcastMediaUrl } = await import("@/lib/nexora/media.server");
    const items: { path: string; name: string; type: "photo" | "video"; previewUrl: string }[] = [];
    for (const kind of ["image", "video"] as const) {
      const files = await listBroadcastMediaKeys(`admin/${kind}/`);
      files.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
      for (const file of files) {
        if (!mediaPathSchema.safeParse(file.path).success) continue;
        items.push({
          path: file.path,
          name: file.name,
          type: kind === "video" ? "video" : "photo",
          previewUrl: await signedBroadcastMediaUrl(file.path, 3600),
        });
      }
    }
    return items;
  });

export const createBroadcast = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((i: unknown) => broadcastInputSchema.parse(i))
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    if (data.mediaPath) {
      if (!data.mediaPath.startsWith("admin/")) throw new Error("Media is not yours");
      const { hasBroadcastMedia } = await import("@/lib/nexora/media.server");
      if (!(await hasBroadcastMedia(data.mediaPath))) throw new Error("Uploaded media not found");
    }
    const { createBroadcast: create } = await import("@/lib/nexora/broadcast.server");
    return create({
      ...data,
      ...(data.title ? { title: data.title } : {}),
      createdBy: (context as { userId: string }).userId,
    });
  });

export const listBroadcasts = createServerFn({ method: "GET" })
  .middleware([requireAdminAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { db } = await import("@/lib/nexora/core.server");
    const { data, error } = await db()
      .from("broadcasts")
      .select("id,title,body,media_type,audience,status,total_count,sent_count,failed_count,created_at,finished_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const listBroadcastRecipients = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((i: unknown) => z.object({ broadcastId: z.string().uuid() }).parse(i))
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    const { db } = await import("@/lib/nexora/core.server");
    const { data: rows, error } = await db()
      .from("broadcast_recipients")
      .select("id,telegram_id,status,error,sent_at")
      .eq("broadcast_id", data.broadcastId)
      .order("sent_at", { ascending: false, nullsFirst: false })
      .limit(1000);
    if (error) throw new Error(error.message);

    const { data: users } = await db().from("users").select("id,telegram_id,username");
    const nameOf = new Map(
      (users ?? []).map((u) => [Number(u.telegram_id), (u.username as string | null) ?? null]),
    );
    return (rows ?? []).map((r) => ({
      id: r.id as string,
      telegram_id: Number(r.telegram_id),
      username: nameOf.get(Number(r.telegram_id)) ?? null,
      status: r.status as string,
      error: (r.error as string | null) ?? null,
      sent_at: (r.sent_at as string | null) ?? null,
    }));
  });



export const runBroadcast = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    const { db } = await import("@/lib/nexora/core.server");
    const { data: updated } = await db()
      .from("broadcasts")
      .update({ status: "sending", started_at: new Date().toISOString(), finished_at: null })
      .eq("id", data.id)
      .eq("status", "draft")
      .select("id")
      .maybeSingle();
    return { ok: Boolean(updated) };
  });

export const getRealMoneyReport = createServerFn({ method: "GET" })
  .middleware([requireAdminAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { db } = await import("@/lib/nexora/core.server");
    const [users, deposits, withdrawals] = await Promise.all([
      db().from("users").select("id,telegram_id,username,created_at"),
      db().from("deposits").select("user_id,amount,status"),
      db()
        .from("withdrawals")
        .select("user_id,amount,status,service_fee_amount,service_fee_status"),
    ]);

    type Row = {
      user_id: string;
      telegram_id: number;
      username: string | null;
      created_at: string;
      deposited: number;
      withdrawn: number;
      pending_withdrawal: number;
      fees_paid: number;
      net_real: number;
    };
    const map = new Map<string, Row>();
    const rowFor = (uid: string): Row | null => {
      const u = (users.data ?? []).find((x) => x.id === uid);
      if (!u) return null;
      let r = map.get(uid);
      if (!r) {
        r = {
          user_id: uid,
          telegram_id: u.telegram_id,
          username: u.username,
          created_at: u.created_at,
          deposited: 0,
          withdrawn: 0,
          pending_withdrawal: 0,
          fees_paid: 0,
          net_real: 0,
        };
        map.set(uid, r);
      }
      return r;
    };

    for (const d of deposits.data ?? []) {
      if (d.status !== "credited" && d.status !== "confirmed") continue;
      const r = rowFor(d.user_id);
      if (r) r.deposited += Number(d.amount);
    }
    for (const w of withdrawals.data ?? []) {
      const r = rowFor(w.user_id);
      if (!r) continue;
      if (w.status === "paid" || w.status === "approved" || w.status === "completed")
        r.withdrawn += Number(w.amount);
      if (w.status === "pending") r.pending_withdrawal += Number(w.amount);
      if (w.service_fee_status === "paid" || w.service_fee_status === "confirmed")
        r.fees_paid += Number(w.service_fee_amount);
    }

    const rows = [...map.values()]
      .map((r) => ({ ...r, net_real: Number((r.deposited - r.withdrawn).toFixed(2)) }))
      .filter((r) => r.deposited > 0 || r.withdrawn > 0 || r.pending_withdrawal > 0 || r.fees_paid > 0)
      .sort((a, b) => b.deposited - a.deposited || b.withdrawn - a.withdrawn);

    const totals = rows.reduce(
      (a, r) => ({
        deposited: a.deposited + r.deposited,
        withdrawn: a.withdrawn + r.withdrawn,
        pending_withdrawal: a.pending_withdrawal + r.pending_withdrawal,
        fees_paid: a.fees_paid + r.fees_paid,
        net_real: a.net_real + r.net_real,
      }),
      { deposited: 0, withdrawn: 0, pending_withdrawal: 0, fees_paid: 0, net_real: 0 },
    );

    return { rows, totals };
  });

export const getChristmasAdmin = createServerFn({ method: "GET" })
  .middleware([requireAdminAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context as never);
    const { db } = await import("@/lib/nexora/core.server");
    const [pools, claims] = await Promise.all([
      db().from("christmas_reward_pools").select("pool_key,label,reward_type,budget,awarded").order("pool_key"),
      db().from("christmas_reward_claims").select("id,user_id,reward_key,pool_key,amount,reward_type,status,created_at").order("created_at", { ascending: false }).limit(100),
    ]);
    if (pools.error || claims.error) throw new Error("Could not load Christmas campaign records.");
    const userIds = [...new Set((claims.data ?? []).map((r: Record<string,unknown>) => String(r["user_id"])))];
    const users = userIds.length ? await db().from("users").select("id,telegram_id,username,first_name").in("id", userIds) : { data: [] };
    const userMap = new Map((users.data ?? []).map((u: Record<string,unknown>) => [String(u["id"]), {
      telegramId: Number(u["telegram_id"]), label: u["username"] ? "@"+String(u["username"]) : String(u["first_name"] ?? "LEXORA Trader"),
    }]));
    return {
      pools: pools.data ?? [],
      claims: (claims.data ?? []).map((r: Record<string,unknown>) => ({
        ...r, user: userMap.get(String(r["user_id"])) ?? { telegramId: 0, label: "Unknown user" },
      })),
    };
  });

export const awardChristmasCashPrize = createServerFn({ method: "POST" })
  .middleware([requireAdminAuth])
  .inputValidator((input: unknown) => z.object({
    telegramId: z.number().int().positive(),
    poolKey: z.enum(["leaderboard", "grand_prizes"]),
    amount: z.number().positive().max(1500),
  }).parse(input))
  .handler(async ({ context, data }) => {
    await assertAdmin(context as never);
    const { db, usd } = await import("@/lib/nexora/core.server");
    const { data: user } = await db().from("users").select("id,telegram_id,status").eq("telegram_id", data.telegramId).maybeSingle();
    if (!user || user.status === "blocked") throw new Error("The selected user is unavailable or restricted.");
    const pool = await db().from("christmas_reward_pools").select("pool_key,budget,awarded,reward_type").eq("pool_key", data.poolKey).maybeSingle();
    if (!pool.data || pool.data.reward_type !== "cash") throw new Error("The selected cash prize pool is unavailable.");
    const rewardKey = "admin-cash-" + crypto.randomUUID();
    const claim = await db().claimChristmasRewardAtomic({
      id: crypto.randomUUID(), campaignKey: "christmas-fever-2026", userId: String(user.id),
      rewardKey, poolKey: data.poolKey, amount: data.amount, rewardType: "cash",
    });
    if (!claim) throw new Error("The prize exceeds the remaining pool budget or could not be credited.");
    await db().from("admin_actions").insert({
      admin_id: (context as { userId?: string }).userId ?? null,
      action: "christmas_cash_prize",
      target: String(user.id),
      payload: { poolKey: data.poolKey, amount: data.amount, claimId: claim["id"] } as object,
    });
    const { sendMessage } = await import("@/lib/nexora/telegram.server");
    await sendMessage(Number(user.telegram_id),
      "🎄 CHRISTMAS FEVER — CASH PRIZE\n\nLEXORA has credited " + usd(data.amount) +
      " to your withdrawable profit balance. You can view it in your Wallet and request withdrawal under the normal withdrawal rules.");
    return { ok: true, claimId: String(claim["id"]) };
  });
