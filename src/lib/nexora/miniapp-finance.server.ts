import { applyBalance, db, getBalance, getSettings, toCents, track } from "./core.server";
import { createDeposit, openDeposit, cancelDeposit } from "./deposits.server";
import { feeAmountFor, verifyFee } from "./payments.server";

const MIN_WITHDRAWAL_PROFIT = 10;
const validTronAddress = (address: string) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address);

export async function claimMiniAppBonus(userId: string) {
  const s = await getSettings();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 48 * 3600000).toISOString();
  const { data: claimed, error } = await db().from("users")
    .update({
      bonus_claimed: true,
      bonus_claimed_at: now.toISOString(),
      bonus_expires_at: expiresAt,
      bonus_amount: s.welcome_bonus,
    })
    .eq("id", userId)
    .eq("bonus_claimed", false)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message ?? "Could not claim the welcome bonus.");
  if (!claimed) return { claimed: false, amount: Number(s.welcome_bonus) };
  await applyBalance(
    userId,
    { balance: s.welcome_bonus, bonus: s.welcome_bonus },
    { kind: "welcome_bonus", amount: s.welcome_bonus },
  );
  await track(userId, "bonus_claimed", { amount: s.welcome_bonus, source: "miniapp" });
  return { claimed: true, amount: Number(s.welcome_bonus), expiresAt };
}

export async function miniAppDeposit(userId: string, input: { action?: string; amount?: number; depositId?: string }) {
  if (input.action === "cancel") {
    if (!input.depositId) throw new Error("Deposit reference is required.");
    await cancelDeposit(userId, input.depositId);
    return { cancelled: true };
  }
  const settings = await getSettings();
  const wallet = String(settings.fee_wallet ?? "");
  if (!wallet) throw new Error("Deposits are temporarily unavailable. Please contact support.");
  const current = await openDeposit(userId);
  if (current) return { deposit: current };
  const amount = Number(input.amount);
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000) {
    throw new Error("Enter a whole USDT amount between $1 and $100,000.");
  }
  const deposit = await createDeposit(userId, amount, wallet);
  if (!deposit) throw new Error("Could not create a unique deposit amount right now. Please try again shortly.");
  return { deposit };
}

export async function miniAppWithdrawal(
  userId: string,
  input: { action?: string; address?: string; withdrawalId?: string },
) {
  const action = input.action ?? "create";
  if (action === "check") {
    if (!input.withdrawalId) throw new Error("Withdrawal reference is required.");
    const { data: row, error } = await db().from("withdrawals")
      .select("id,user_id,service_fee_status,status")
      .eq("id", input.withdrawalId)
      .maybeSingle();
    if (error || !row || row.user_id !== userId) throw new Error("Withdrawal request not found.");
    const result = await verifyFee(input.withdrawalId);
    return { paid: result.paid, status: result.paid ? "pending" : row.status };
  }
  if (action === "cancel") {
    if (!input.withdrawalId) throw new Error("Withdrawal reference is required.");
    const { data: owned } = await db().from("withdrawals")
      .select("id,user_id,status,service_fee_status")
      .eq("id", input.withdrawalId)
      .maybeSingle();
    if (!owned || owned.user_id !== userId || owned.status !== "awaiting_fee" || owned.service_fee_status !== "pending") {
      throw new Error("This withdrawal can no longer be cancelled.");
    }
    const cancelled = await db().refundWithdrawalAtomic({
      withdrawalId: input.withdrawalId,
      expectedStatus: "awaiting_fee",
      expectedFeeStatus: "pending",
      status: "cancelled",
      feeStatus: "cancelled",
      kind: "withdrawal_cancelled",
    });
    if (!cancelled) throw new Error("This withdrawal can no longer be cancelled.");
    return { cancelled: true };
  }

  const address = String(input.address ?? "").trim();
  if (!validTronAddress(address)) throw new Error("Enter a valid 34-character TRON (TRC-20) wallet address.");
  const settings = await getSettings();
  const feeWallet = String(settings.fee_wallet ?? "");
  const balance = await getBalance(userId);
  const amount = Number(balance.profit ?? 0);
  if (toCents(amount) <= toCents(MIN_WITHDRAWAL_PROFIT)) {
    throw new Error("Eligible profit must be above $10 before a withdrawal can be requested.");
  }

  const { data: open, error: openError } = await db().from("withdrawals")
    .select("id,amount,status,service_fee_amount,service_fee_status,fee_requested_at,wallet_address")
    .eq("user_id", userId)
    .in("status", ["awaiting_fee", "pending"])
    .limit(1);
  if (openError) throw new Error(openError.message ?? "Could not check existing withdrawals.");
  if (open?.length) {
    const row = open[0]!;
    return {
      withdrawal: row,
      feeWallet,
      alreadyOpen: true,
    };
  }

  const { data: paidRows, error: paidError } = await db().from("withdrawals")
    .select("id")
    .eq("user_id", userId)
    .eq("service_fee_status", "paid")
    .limit(1);
  if (paidError) throw new Error(paidError.message ?? "Could not check previous service charges.");
  const feeDone = !!paidRows?.length;
  if (!feeDone && !feeWallet) throw new Error("Withdrawal payments are temporarily unavailable. Please contact support.");

  const fee = feeDone ? 0 : feeAmountFor("miniapp", Number(settings.service_fee));
  const now = new Date().toISOString();
  const { data: wd, error: insertError } = await db().from("withdrawals").insert({
    user_id: userId,
    amount,
    wallet_address: address,
    status: feeDone ? "pending" : "awaiting_fee",
    service_fee_status: feeDone ? "waived" : "pending",
    service_fee_amount: fee,
    fee_requested_at: feeDone ? null : now,
  }).select("id,amount,status,service_fee_amount,service_fee_status,fee_requested_at,wallet_address").single();
  if (insertError || !wd) throw new Error(insertError?.message ?? "Could not create the withdrawal request.");

  const reuse = await db().from("withdrawals").select("user_id")
    .eq("wallet_address", address).neq("user_id", userId).limit(1);
  if (reuse.data?.length) {
    const { data: riskUser } = await db().from("users").select("risk_score").eq("id", userId).maybeSingle();
    await db().from("users").update({
      risk_score: Number(riskUser?.risk_score ?? 0) + 40,
      flagged_reason: "withdrawal_wallet_reuse",
    }).eq("id", userId);
  }

  await applyBalance(
    userId,
    { balance: -amount, profit: -amount },
    { kind: "withdrawal_request", amount: -amount, ref_id: String(wd.id) },
  );
  await track(userId, "withdrawal_requested", { amount, source: "miniapp" });
  return { withdrawal: wd, feeWallet, alreadyOpen: false };
}
