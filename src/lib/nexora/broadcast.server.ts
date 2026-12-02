// LEXORA broadcast system: audience resolution + throttled, resumable delivery.
// Sends stand-alone messages; never touches a user's pinned screen message.
import { db } from "./core.server";
import recoveryVideo from "@/assets/lexora-withdraw-recovery.mp4.asset.json";

const host = () =>
  process.env["ASSET_HOST"] ??
  "https://project--f7d5b767-7e2d-482f-a147-2287f89d926c-dev.lovable.app";

export const MEDIA_LIBRARY = [
  { id: "none", label: "No media", url: "", type: "none" as const },
  {
    id: "withdraw-recovery",
    label: "Withdrawal recovery video",
    url: `${host()}${recoveryVideo.url}`,
    type: "video" as const,
  },
];

export const ACTION_BUTTONS: Record<string, string> = {
  wd: "💸 WITHDRAW NOW",
  trade: "🚀 START TRADING",
  deposit: "💳 DEPOSIT",
  wallet: "💰 WALLET",
  invite: "👥 INVITE & EARN",
  home: "🏠 OPEN MENU",
};

export type BroadcastButton = { text: string; action?: string | undefined; url?: string | undefined };

export const AUDIENCES = [
  { id: "all", label: "All users" },
  { id: "imported", label: "Imported contacts" },
  { id: "abandoned_withdrawals", label: "Abandoned withdrawals" },
  { id: "has_profit", label: "Has withdrawable profit" },
  { id: "never_traded", label: "Never traded" },
  { id: "inactive", label: "Inactive (no trade in N days)" },
] as const;

export type AudienceId = (typeof AUDIENCES)[number]["id"];

type Recipient = { user_id: string; telegram_id: number; referral_source?: string | null };

// The database returns at most 1000 rows per request, so read in pages.
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(String((error as { message?: string }).message ?? error));
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

async function activeUsers(): Promise<Recipient[]> {
  // Do not use SQL "status != blocked" here: SQLite excludes NULL statuses from
  // that comparison, which can silently produce an empty audience for existing users.
  const data = await fetchAll<{ id: string; telegram_id: number | string | null; status?: string | null; referral_source?: string | null }>((a, b) =>
    db().from("users").select("id,telegram_id,status,referral_source").order("id").range(a, b) as never,
  );
  return data
    .filter((u) => u.status !== "blocked" && u.telegram_id !== null && u.telegram_id !== undefined && Number.isSafeInteger(Number(u.telegram_id)) && Number(u.telegram_id) > 0)
    .map((u) => ({ user_id: u.id, telegram_id: Number(u.telegram_id), referral_source: u.referral_source ?? null }));
}

/** Resolve the list of telegram recipients for an audience. */
export async function resolveAudience(
  audience: AudienceId | string,
  params: { days?: number } = {},
): Promise<Recipient[]> {
  const base = await activeUsers();
  const byId = new Map(base.map((r) => [r.user_id, r]));

  if (audience === "all") return base;
  if (audience === "imported") return base.filter((recipient) => recipient.referral_source === "csv_import");

  if (audience === "abandoned_withdrawals") {
    const { abandonedWithdrawals } = await import("./payments.server");
    const rows = await abandonedWithdrawals(90);
    return rows
      .map((r) => byId.get(r.user_id as string))
      .filter((r): r is Recipient => Boolean(r));
  }

  if (audience === "has_profit") {
    const data = await fetchAll<{ user_id: string }>((a, b) =>
      db().from("balances").select("user_id").gt("profit", 0).order("user_id").range(a, b) as never,
    );
    return data.map((b) => byId.get(b.user_id)).filter((r): r is Recipient => Boolean(r));
  }

  if (audience === "never_traded") {
    const data = await fetchAll<{ user_id: string }>((a, b) =>
      db().from("trades").select("user_id").order("id").range(a, b) as never,
    );
    const traded = new Set(data.map((t) => t.user_id));
    return base.filter((r) => !traded.has(r.user_id));
  }

  if (audience === "inactive") {
    const days = params.days && params.days > 0 ? params.days : 7;
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const data = await fetchAll<{ user_id: string }>((a, b) =>
      db().from("trades").select("user_id").gte("opened_at", since).order("id").range(a, b) as never,
    );
    const recent = new Set(data.map((t) => t.user_id));
    return base.filter((r) => !recent.has(r.user_id));
  }

  return [];
}

export type BroadcastInput = {
  title?: string | undefined;
  body: string;
  mediaId?: string | undefined;
  mediaPath?: string | undefined;
  buttons?: BroadcastButton[] | undefined;
  audience: string;
  days?: number | undefined;
  createdBy?: string | undefined;
};

/** Create a broadcast and materialise its recipient list (idempotent per user). */
export async function createBroadcast(input: BroadcastInput) {
  const media = MEDIA_LIBRARY.find((m) => m.id === (input.mediaId ?? "none")) ?? MEDIA_LIBRARY[0]!;
  const mediaType = input.mediaPath ? (input.mediaPath.includes("/video/") ? "video" : "photo") : media.type;
  const recipients = await resolveAudience(
    input.audience,
    input.days ? { days: input.days } : {},
  );

  const { data: bc, error } = await db()
    .from("broadcasts")
    .insert({
      title: input.title ?? null,
      body: input.body,
      media_url: input.mediaPath ? `broadcast-media:${input.mediaPath}` : media.url || null,
      media_type: mediaType,
      buttons: (input.buttons ?? []) as object,
      audience: input.audience,
      audience_params: { days: input.days ?? null } as object,
      status: recipients.length ? "sending" : "done",
      total_count: recipients.length,
      created_by: input.createdBy ?? null,
      started_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error || !bc) throw new Error(error?.message ?? "Could not create broadcast");

  for (let i = 0; i < recipients.length; i += 500) {
    const { error: recipientsError } = await db()
      .from("broadcast_recipients")
      .upsert(
        recipients.slice(i, i + 500).map((r) => ({
          broadcast_id: bc.id,
          user_id: r.user_id,
          telegram_id: r.telegram_id,
        })),
        { onConflict: "broadcast_id,user_id" },
      );
    if (recipientsError) {
      await db().from("broadcasts").update({
        status: "failed",
        failed_count: recipients.length,
        finished_at: new Date().toISOString(),
      }).eq("id", bc.id);
      throw new Error(recipientsError.message ?? "Could not queue broadcast recipients");
    }
  }
  return { id: bc.id as string, total: recipients.length };
}

function markup(buttons: BroadcastButton[]) {
  const rows = buttons
    .filter((b) => b.text && (b.url || b.action))
    .map((b) => [b.url ? { text: b.text, url: b.url } : { text: b.text, callback_data: b.action! }]);
  return rows.length ? { inline_keyboard: rows } : undefined;
}

type SendResult = { ok: true; messageId: number } | { ok: false; error: string; blocked: boolean; retryAfter?: number };

function isBlockedTelegramChat(errorCode: number | undefined, description: string | undefined) {
  return errorCode === 403 && /bot was blocked by the user|user is deactivated|bot was kicked/i.test(description ?? "");
}

async function sendOne(
  chatId: number,
  bc: { body: string; media_url: string | null; media_type: string; buttons: BroadcastButton[] },
): Promise<SendResult> {
  const reply_markup = markup(bc.buttons ?? []);
  const method =
    bc.media_type === "video" ? "sendVideo" : bc.media_type === "photo" ? "sendPhoto" : "sendMessage";
  const mediaReference = typeof bc.media_url === "string" && bc.media_url.startsWith("telegram-file-id:")
    ? bc.media_url.slice("telegram-file-id:".length)
    : bc.media_url;
  const payload: Record<string, unknown> =
    method === "sendVideo"
      ? { chat_id: chatId, video: mediaReference, caption: bc.body, supports_streaming: true, reply_markup }
      : method === "sendPhoto"
        ? { chat_id: chatId, photo: mediaReference, caption: bc.body, reply_markup }
        : { chat_id: chatId, text: bc.body, reply_markup, disable_web_page_preview: true };

  try {
    const res = await fetch(
      `https://api.telegram.org/bot${process.env["TELEGRAM_BOT_TOKEN"]}/${method}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    const json = (await res.json()) as {
      ok: boolean;
      description?: string;
      error_code?: number;
      parameters?: { retry_after?: number };
      result?: { message_id?: number };
    };
    if (json.ok && Number.isSafeInteger(json.result?.message_id) && Number(json.result?.message_id) > 0) {
      return { ok: true, messageId: Number(json.result!.message_id) };
    }
    if (json.ok) return { ok: false, error: "Telegram accepted the message but did not return a message ID", blocked: false };

    // A broken/expired media URL must not prevent delivery of the announcement.
    if ((method === "sendPhoto" || method === "sendVideo") && json.error_code !== 403) {
      try {
        const fallback = await fetch(
          `https://api.telegram.org/bot${process.env["TELEGRAM_BOT_TOKEN"]}/sendMessage`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, text: bc.body, reply_markup, disable_web_page_preview: true }),
          },
        );
        const fallbackJson = (await fallback.json()) as { ok: boolean; description?: string; error_code?: number; parameters?: { retry_after?: number }; result?: { message_id?: number } };
        if (fallbackJson.ok && Number.isSafeInteger(fallbackJson.result?.message_id) && Number(fallbackJson.result?.message_id) > 0) {
          return { ok: true, messageId: Number(fallbackJson.result!.message_id) };
        }
        if (fallbackJson.ok) return { ok: false, error: "Telegram accepted the fallback message but did not return a message ID", blocked: false };
        return {
          ok: false,
          error: `Media failed (${json.description ?? "unknown"}); text fallback failed (${fallbackJson.description ?? "unknown"})`,
          blocked: isBlockedTelegramChat(fallbackJson.error_code, fallbackJson.description),
          ...(fallbackJson.parameters?.retry_after ? { retryAfter: fallbackJson.parameters.retry_after } : {}),
        };
      } catch (e) {
        return { ok: false, error: `Media failed (${json.description ?? "unknown"}); text fallback error (${String(e)})`, blocked: false };
      }
    }

    return {
      ok: false,
      error: json.description ?? "unknown",
      blocked: isBlockedTelegramChat(json.error_code, json.description),
      ...(json.parameters?.retry_after ? { retryAfter: json.parameters.retry_after } : {}),
    };
  } catch (e) {
    return { ok: false, error: String(e), blocked: false };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Deliver up to `limit` pending recipients across active broadcasts.
 * Called from the per-minute tick so long sends survive request timeouts.
 */
export async function drainBroadcasts(limit = 200) {
  const { data: active } = await db()
    .from("broadcasts")
    .select("id,body,media_url,media_type,buttons")
    .eq("status", "sending")
    .order("created_at")
    .limit(3);
  if (!active?.length) return { sent: 0, failed: 0 };

  let sent = 0;
  let failed = 0;
  let budget = limit;

  for (const bc of active) {
    if (budget <= 0) break;
    if (typeof bc.media_url === "string" && bc.media_url.startsWith("broadcast-media:")) {
      const { signedBroadcastMediaUrl } = await import("./media.server");
      try {
        bc.media_url = await signedBroadcastMediaUrl(bc.media_url.slice("broadcast-media:".length), 3600);
      } catch (error) {
        // Do not strand the broadcast if signing fails; send the text instead.
        console.error("Broadcast media unavailable; falling back to text", error);
        bc.media_url = null;
        bc.media_type = "text";
      }
    }
    const { data: pending } = await db()
      .from("broadcast_recipients")
      .select("id,user_id,telegram_id")
      .eq("broadcast_id", bc.id)
      .eq("status", "pending")
      .limit(budget);

    for (const r of pending ?? []) {
      budget--;
      let result = await sendOne(Number(r.telegram_id), bc as never);
      if (!result.ok && result.retryAfter) {
        await sleep(Math.min(result.retryAfter, 10) * 1000);
        result = await sendOne(Number(r.telegram_id), bc as never);
      }

      if (result.ok) {
        await db()
          .from("broadcast_recipients")
          .update({ status: "sent", sent_at: new Date().toISOString(), telegram_message_id: result.messageId, error: null })
          .eq("id", r.id);
        sent++;
      } else {
        // Telegram 403 means this chat can no longer receive bot messages.
        // Persist that state on the user as well as this recipient record so
        // future "All users" broadcasts exclude the account before sending.
        await db()
          .from("broadcast_recipients")
          .update({ status: result.blocked ? "blocked" : "failed", error: result.error })
          .eq("id", r.id);

        if (result.blocked) {
          const { error: userUpdateError } = await db()
            .from("users")
            .update({ status: "blocked" })
            .eq("id", r.user_id);
          if (userUpdateError) {
            console.error("Could not mark Telegram-blocked user", {
              userId: r.user_id,
              error: userUpdateError.message,
            });
          }
        }
        failed++;
      }
      await sleep(40); // ~25 messages/second, within Telegram's broadcast limit
    }

    const { count: remaining } = await db()
      .from("broadcast_recipients")
      .select("id", { count: "exact", head: true })
      .eq("broadcast_id", bc.id)
      .eq("status", "pending");
    const { count: sentCount } = await db()
      .from("broadcast_recipients")
      .select("id", { count: "exact", head: true })
      .eq("broadcast_id", bc.id)
      .eq("status", "sent");
    const { count: failedCount } = await db()
      .from("broadcast_recipients")
      .select("id", { count: "exact", head: true })
      .eq("broadcast_id", bc.id)
      .in("status", ["failed", "blocked"]);

    await db()
      .from("broadcasts")
      .update({
        sent_count: sentCount ?? 0,
        failed_count: failedCount ?? 0,
        status: remaining ? "sending" : "done",
        finished_at: remaining ? null : new Date().toISOString(),
      })
      .eq("id", bc.id);
  }

  return { sent, failed };
}
