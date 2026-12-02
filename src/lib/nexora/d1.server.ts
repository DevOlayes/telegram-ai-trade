/**
 * Small Supabase-query compatibility layer backed by Cloudflare D1.
 *
 * This intentionally supports only the query operations used by the existing
 * server-side LEXORA modules. It preserves their { data, error, count } result
 * shape so business logic can be migrated without being redesigned.
 */
import { env } from "cloudflare:workers";

type D1Result = { results?: Record<string, unknown>[]; success?: boolean; meta?: { changes?: number; last_row_id?: number } };
type D1Statement = {
  bind: (...values: unknown[]) => D1Statement;
  all: <T = Record<string, unknown>>() => Promise<{ results?: T[]; meta?: { changes?: number } }>;
  first: <T = Record<string, unknown>>(columnName?: string) => Promise<T | null>;
  run: () => Promise<D1Result>;
};
type D1DatabaseLike = {
  prepare: (sql: string) => D1Statement;
  batch: (statements: D1Statement[]) => Promise<D1Result[]>;
};

const ID_TABLES = new Set([
  "users", "user_roles", "user_milestones", "admin_actions", "trades", "transactions", "referrals", "referral_rewards", "milestones",
  "withdrawals", "deposits", "events", "broadcasts", "broadcast_recipients",
]);
const DEFAULT_CONFLICT_COLUMNS: Record<string, string[]> = { system_settings: ["key"] };
const JSON_COLUMNS = new Set([
  "ui_state", "share_platforms", "risk_flags", "value", "durations", "risk_profiles", "buttons",
  "audience_params", "payload", "metadata",
]);

function ident(value: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) throw new Error(`Invalid SQL identifier: ${value}`);
  return `"${value}"`;
}

function decodeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const [key, value] of Object.entries(out)) {
    if (typeof value === "string" && JSON_COLUMNS.has(key)) {
      try { out[key] = JSON.parse(value); } catch { /* keep ordinary text */ }
    }
  }
  return out;
}

function encode(value: unknown): unknown {
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return value;
}

function encodeColumn(table: string, column: string, value: unknown): unknown {
  if (value !== null && JSON_COLUMNS.has(column)) return JSON.stringify(value);
  return encode(value);
}

type Filter = { column: string; op: string; value?: unknown };

class D1Query implements PromiseLike<{ data: any; error: any; count?: number }> {
  private action: "select" | "insert" | "update" | "delete" = "select";
  private columns = "*";
  private values: Record<string, unknown>[] = [];
  private patch: Record<string, unknown> = {};
  private filters: Filter[] = [];
  private sorts: { column: string; ascending: boolean; nullsFirst?: boolean }[] = [];
  private maxRows: number | null = null;
  private offset: number | null = null;
  private singleMode: "single" | "maybeSingle" | null = null;
  private countMode: "exact" | null = null;
  private headOnly = false;
  private conflictColumns: string[] = [];
  private returning = false;

  constructor(private readonly sqlDb: D1DatabaseLike, private readonly table: string) {
    ident(table);
  }

  select(columns = "*", options?: { count?: "exact" | "planned" | "estimated"; head?: boolean }) {
    this.columns = columns.split(",").map((v) => v.trim()).map((v) => {
      if (v === "*") return "*";
      return ident(v);
    }).join(", ");
    if (options?.count === "exact") this.countMode = "exact";
    if (options?.head) this.headOnly = true;
    if (this.action !== "select") this.returning = true;
    return this;
  }

  insert(input: Record<string, unknown> | Record<string, unknown>[]) {
    this.action = "insert";
    this.values = (Array.isArray(input) ? input : [input]).map((item) => {
      const row = { ...item };
      if (ID_TABLES.has(this.table) && !row["id"]) row["id"] = crypto.randomUUID();
      return row;
    });
    return this;
  }

  upsert(input: Record<string, unknown> | Record<string, unknown>[], options?: { onConflict?: string }) {
    this.action = "insert";
    this.values = (Array.isArray(input) ? input : [input]).map((item) => {
      const row = { ...item };
      if (ID_TABLES.has(this.table) && !row["id"]) row["id"] = crypto.randomUUID();
      return row;
    });
    this.conflictColumns = (options?.onConflict ?? DEFAULT_CONFLICT_COLUMNS[this.table]?.join(",") ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    return this;
  }

  update(values: Record<string, unknown>) { this.action = "update"; this.patch = values; return this; }
  delete() { this.action = "delete"; return this; }
  eq(column: string, value: unknown) { this.filters.push({ column, op: "=", value }); return this; }
  neq(column: string, value: unknown) { this.filters.push({ column, op: "!=", value }); return this; }
  gt(column: string, value: unknown) { this.filters.push({ column, op: ">", value }); return this; }
  gte(column: string, value: unknown) { this.filters.push({ column, op: ">=", value }); return this; }
  lt(column: string, value: unknown) { this.filters.push({ column, op: "<", value }); return this; }
  lte(column: string, value: unknown) { this.filters.push({ column, op: "<=", value }); return this; }
  is(column: string, value: unknown) { this.filters.push({ column, op: value === null ? "IS" : "=", value }); return this; }
  not(column: string, operator: string, value: unknown) {
    if (operator === "is" && value === null) this.filters.push({ column, op: "IS NOT", value: null });
    else if (operator === "in") this.filters.push({ column, op: "NOT IN", value });
    else throw new Error(`Unsupported not(${operator}) query`);
    return this;
  }
  in(column: string, values: unknown[]) { this.filters.push({ column, op: "IN", value: values }); return this; }
  filter(column: string, operator: string, value: unknown) {
    const op = operator.toLowerCase();
    if (op === "gte" || op === "gt" || op === "lte" || op === "lt" || op === "eq" || op === "neq") {
      const mapped: Record<string, string> = { gte: ">=", gt: ">", lte: "<=", lt: "<", eq: "=", neq: "!=" };
      this.filters.push({ column, op: mapped[op]!, value });
      return this;
    }
    if (op === "is") return this.is(column, value);
    if (op === "in") {
      const list = String(value).replace(/^\(|\)$/g, "").split(",").map((x) => x.trim().replace(/^"|"$/g, ""));
      return this.in(column, list);
    }
    throw new Error(`Unsupported filter operator: ${operator}`);
  }
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }) {
    this.sorts.push({ column, ascending: options?.ascending !== false, ...(options?.nullsFirst === undefined ? {} : { nullsFirst: options.nullsFirst }) });
    return this;
  }
  limit(n: number) { this.maxRows = Math.max(0, Math.trunc(n)); return this; }
  range(from: number, to: number) { this.offset = Math.max(0, from); this.maxRows = Math.max(0, to - from + 1); return this; }
  single() { this.singleMode = "single"; return this; }
  maybeSingle() { this.singleMode = "maybeSingle"; return this; }

  private whereSql(params: unknown[]): string {
    if (!this.filters.length) return "";
    return " WHERE " + this.filters.map((f) => {
      const col = ident(f.column);
      if (f.op === "IS" || f.op === "IS NOT") return `${col} ${f.op} NULL`;
      if (f.op === "IN" || f.op === "NOT IN") {
        const list = Array.isArray(f.value) ? f.value : [];
        if (!list.length) return f.op === "IN" ? "1 = 0" : "1 = 1";
        params.push(...list.map((value) => encodeColumn(this.table, f.column, value)));
        return `${col} ${f.op} (${list.map(() => "?").join(", ")})`;
      }
      params.push(encodeColumn(this.table, f.column, f.value));
      return `${col} ${f.op} ?`;
    }).join(" AND ");
  }

  private async execute(): Promise<{ data: any; error: any; count?: number }> {
    try {
      const params: unknown[] = [];
      const where = this.whereSql(params);
      let sql = "";
      let queryParams: unknown[] = [];
      let rows: Record<string, unknown>[] = [];
      let count: number | undefined;

      if (this.countMode === "exact") {
        const countParams: unknown[] = [];
        const countWhere = this.whereSql(countParams);
        const result = await this.sqlDb.prepare(`SELECT COUNT(*) AS count FROM ${ident(this.table)}${countWhere}`).bind(...countParams).first<{ count: number }>();
        count = Number(result?.count ?? 0);
      }

      if (this.action === "select") {
        if (this.headOnly) return { data: null, error: null, ...(count === undefined ? {} : { count }) };
        sql = `SELECT ${this.columns} FROM ${ident(this.table)}${where}`;
        queryParams = [...params];
        if (this.sorts.length) sql += " ORDER BY " + this.sorts.map((s) => `${ident(s.column)} ${s.ascending ? "ASC" : "DESC"}${s.nullsFirst === undefined ? "" : s.nullsFirst ? " NULLS FIRST" : " NULLS LAST"}`).join(", ");
        if (this.maxRows !== null) { sql += " LIMIT ?"; queryParams.push(this.maxRows); }
        if (this.offset !== null) {
          if (this.maxRows === null) sql += " LIMIT -1";
          sql += " OFFSET ?"; queryParams.push(this.offset);
        }
        const result = await this.sqlDb.prepare(sql).bind(...queryParams).all<Record<string, unknown>>();
        rows = (result.results ?? []).map(decodeRow);
      } else if (this.action === "insert") {
        if (!this.values.length) return { data: [], error: null, ...(count === undefined ? {} : { count }) };
        const statements: string[] = [];
        for (const row of this.values) {
          const keys = Object.keys(row);
          if (!keys.length) throw new Error("Cannot insert an empty row");
          const cols = keys.map(ident).join(", ");
          const placeholders = keys.map(() => "?").join(", ");
          let statement = `INSERT INTO ${ident(this.table)} (${cols}) VALUES (${placeholders})`;
          if (this.conflictColumns.length) {
            statement += " ON CONFLICT (" + this.conflictColumns.map(ident).join(", ") + ") DO UPDATE SET " +
              keys.filter((key) => !this.conflictColumns.includes(key) && key !== "id").map((key) => `${ident(key)} = excluded.${ident(key)}`).join(", ");
            if (keys.every((key) => this.conflictColumns.includes(key) || key === "id")) statement = `INSERT OR IGNORE INTO ${ident(this.table)} (${cols}) VALUES (${placeholders})`;
          }
          if (this.returning) statement += ` RETURNING ${this.columns}`;
          const result = await this.sqlDb.prepare(statement).bind(...keys.map((key) => encodeColumn(this.table, key, row[key]))).all<Record<string, unknown>>();
          rows.push(...(result.results ?? []).map(decodeRow));
        }
      } else if (this.action === "update") {
        const keys = Object.keys(this.patch);
        if (!keys.length) return { data: [], error: null, ...(count === undefined ? {} : { count }) };
        const set = keys.map((key) => `${ident(key)} = ?`).join(", ");
        queryParams = [...keys.map((key) => encodeColumn(this.table, key, this.patch[key])), ...params];
        sql = `UPDATE ${ident(this.table)} SET ${set}${where}${this.returning ? ` RETURNING ${this.columns}` : ""}`;
        const result = await this.sqlDb.prepare(sql).bind(...queryParams).all<Record<string, unknown>>();
        rows = (result.results ?? []).map(decodeRow);
      } else {
        sql = `DELETE FROM ${ident(this.table)}${where}${this.returning ? ` RETURNING ${this.columns}` : ""}`;
        const result = await this.sqlDb.prepare(sql).bind(...params).all<Record<string, unknown>>();
        rows = (result.results ?? []).map(decodeRow);
      }

      if (this.singleMode === "single") {
        if (rows.length !== 1) return { data: null, error: { message: `Expected one row, received ${rows.length}`, code: "PGRST116" }, ...(count === undefined ? {} : { count }) };
        return { data: rows[0], error: null, ...(count === undefined ? {} : { count }) };
      }
      if (this.singleMode === "maybeSingle") {
        if (rows.length > 1) return { data: null, error: { message: `Expected at most one row, received ${rows.length}`, code: "PGRST116" }, ...(count === undefined ? {} : { count }) };
        return { data: rows[0] ?? null, error: null, ...(count === undefined ? {} : { count }) };
      }
      return { data: rows, error: null, ...(count === undefined ? {} : { count }) };
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : String(error), cause: error } };
    }
  }

  then<TResult1 = { data: any; error: any; count?: number }, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any; count?: number }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

export function d1Db() {
  const sqlDb = (env as unknown as { DB?: D1DatabaseLike }).DB;
  if (!sqlDb) throw new Error("Cloudflare D1 binding DB is unavailable. Check wrangler.jsonc and deploy environment.");
  return {
    from: (table: string) => new D1Query(sqlDb, table),
    async claimWelcomeBonusAtomic(input: {
      userId: string;
      amount: number;
      claimedAt: string;
      expiresAt: string;
    }) {
      const statements = [
        sqlDb.prepare(`UPDATE users
          SET bonus_claimed = 1, bonus_claimed_at = ?, bonus_expires_at = ?, bonus_amount = ?
          WHERE id = ? AND bonus_claimed = 0`).bind(
            input.claimedAt, input.expiresAt, input.amount, input.userId,
          ),
        sqlDb.prepare(`INSERT INTO balances (user_id)
          SELECT id FROM users
          WHERE id = ? AND bonus_claimed = 1 AND bonus_claimed_at = ?
          ON CONFLICT(user_id) DO NOTHING`).bind(input.userId, input.claimedAt),
        sqlDb.prepare(`UPDATE balances
          SET balance = ROUND(balance + ?, 2), bonus = ROUND(bonus + ?, 2), updated_at = ?
          WHERE user_id = ? AND EXISTS (
            SELECT 1 FROM users WHERE id = ? AND bonus_claimed = 1 AND bonus_claimed_at = ?
          )`).bind(
            input.amount, input.amount, input.claimedAt,
            input.userId, input.userId, input.claimedAt,
          ),
        sqlDb.prepare(`INSERT INTO transactions (user_id, kind, amount, balance_after, ref_id, note)
          SELECT ?, 'welcome_bonus', ?, balance, NULL, NULL
          FROM balances WHERE user_id = ? AND EXISTS (
            SELECT 1 FROM users WHERE id = ? AND bonus_claimed = 1 AND bonus_claimed_at = ?
          )`).bind(
            input.userId, input.amount, input.userId, input.userId, input.claimedAt,
          ),
      ];
      const results = await sqlDb.batch(statements);
      if (results.some((result) => result.success === false)) throw new Error("Atomic welcome bonus claim failed");
      return sqlDb.prepare(
        "SELECT id FROM users WHERE id = ? AND bonus_claimed = 1 AND bonus_claimed_at = ?",
      ).bind(input.userId, input.claimedAt).first<Record<string, unknown>>();
    },
    async createWithdrawalAtomic(input: {
      id: string;
      userId: string;
      amount: number;
      walletAddress: string;
      status: string;
      feeStatus: string;
      feeAmount: number;
      feeRequestedAt: string | null;
    }) {
      const statements = [
        sqlDb.prepare(`INSERT INTO withdrawals
          (id, user_id, amount, wallet_address, status, service_fee_status, service_fee_amount, fee_requested_at)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM balances WHERE user_id = ? AND profit >= ?)
            AND NOT EXISTS (SELECT 1 FROM withdrawals WHERE user_id = ? AND status IN ('awaiting_fee', 'pending'))
          RETURNING id`).bind(
            input.id, input.userId, input.amount, input.walletAddress, input.status,
            input.feeStatus, input.feeAmount, input.feeRequestedAt,
            input.userId, input.amount, input.userId,
          ),
        sqlDb.prepare(`UPDATE balances
          SET balance = ROUND(balance - ?, 2), profit = ROUND(profit - ?, 2), updated_at = ?
          WHERE user_id = ? AND EXISTS (SELECT 1 FROM withdrawals WHERE id = ? AND user_id = ?)`).bind(
            input.amount, input.amount, new Date().toISOString(),
            input.userId, input.id, input.userId,
          ),
        sqlDb.prepare(`INSERT INTO transactions (user_id, kind, amount, balance_after, ref_id, note)
          SELECT ?, 'withdrawal_request', ?, balance, ?, NULL
          FROM balances WHERE user_id = ? AND EXISTS (
            SELECT 1 FROM withdrawals WHERE id = ? AND user_id = ?
          )`).bind(
            input.userId, -input.amount, input.id,
            input.userId, input.id, input.userId,
          ),
      ];
      const results = await sqlDb.batch(statements);
      if (results.some((result) => result.success === false)) throw new Error("Atomic withdrawal request failed");
      return sqlDb.prepare(
        "SELECT id, user_id, amount, status, wallet_address, service_fee_amount, service_fee_status, fee_requested_at, created_at FROM withdrawals WHERE id = ? AND user_id = ?",
      ).bind(input.id, input.userId).first<Record<string, unknown>>();
    },
    async refundWithdrawalAtomic(input: {
      withdrawalId: string;
      expectedStatus: string;
      expectedFeeStatus?: string;
      status: string;
      feeStatus?: string;
      feeStatusIfPending?: string;
      kind: string;
    }) {
      const updatedAt = new Date().toISOString();
      const feeAssignment = input.feeStatus
        ? ", service_fee_status = ?"
        : input.feeStatusIfPending
          ? ", service_fee_status = CASE WHEN service_fee_status = 'pending' THEN ? ELSE service_fee_status END"
          : "";
      const feeCondition = input.expectedFeeStatus ? " AND service_fee_status = ?" : "";
      const bindUpdate = [
        input.status,
        ...(input.feeStatus || input.feeStatusIfPending ? [input.feeStatus ?? input.feeStatusIfPending] : []),
        updatedAt,
        input.withdrawalId,
        input.expectedStatus,
        ...(input.expectedFeeStatus ? [input.expectedFeeStatus] : []),
      ];
      const statements = [
        sqlDb.prepare(`UPDATE withdrawals SET status = ?${feeAssignment}, updated_at = ?
          WHERE id = ? AND status = ?${feeCondition}`).bind(...bindUpdate),
        sqlDb.prepare(`INSERT INTO balances (user_id)
          SELECT user_id FROM withdrawals WHERE id = ? AND status = ? AND updated_at = ?
          ON CONFLICT(user_id) DO NOTHING`).bind(input.withdrawalId, input.status, updatedAt),
        sqlDb.prepare(`UPDATE balances
          SET balance = ROUND(balance + (SELECT amount FROM withdrawals WHERE id = ? AND status = ? AND updated_at = ?), 2),
              profit = ROUND(profit + (SELECT amount FROM withdrawals WHERE id = ? AND status = ? AND updated_at = ?), 2),
              updated_at = ?
          WHERE user_id = (SELECT user_id FROM withdrawals WHERE id = ? AND status = ? AND updated_at = ?)`).bind(
            input.withdrawalId, input.status, updatedAt,
            input.withdrawalId, input.status, updatedAt,
            updatedAt,
            input.withdrawalId, input.status, updatedAt,
          ),
        sqlDb.prepare(`INSERT INTO transactions (user_id, kind, amount, balance_after, ref_id, note)
          SELECT w.user_id, ?, w.amount, b.balance, w.id, NULL
          FROM withdrawals w JOIN balances b ON b.user_id = w.user_id
          WHERE w.id = ? AND w.status = ? AND w.updated_at = ?`).bind(
            input.kind, input.withdrawalId, input.status, updatedAt,
          ),
      ];
      const results = await sqlDb.batch(statements);
      if (results.some((result) => result.success === false)) throw new Error("Atomic withdrawal refund failed");
      return sqlDb.prepare(
        "SELECT id, user_id, amount, status, service_fee_status, updated_at FROM withdrawals WHERE id = ? AND status = ? AND updated_at = ?",
      ).bind(input.withdrawalId, input.status, updatedAt).first<Record<string, unknown>>();
    },
    async creditDepositAtomic(input: { depositId: string; txHash: string; amount: number }) {
      const creditedAt = new Date().toISOString();
      const updatedAt = new Date().toISOString();
      try {
        const statements = [
          sqlDb.prepare(`UPDATE deposits
            SET status = 'credited', tx_hash = ?, amount = ?, credited_at = ?, updated_at = ?
            WHERE id = ? AND status = 'pending'`).bind(
              input.txHash, input.amount, creditedAt, updatedAt, input.depositId,
            ),
          sqlDb.prepare(`INSERT INTO balances (user_id)
            SELECT user_id FROM deposits WHERE id = ? AND status = 'credited' AND credited_at = ?
            ON CONFLICT(user_id) DO NOTHING`).bind(input.depositId, creditedAt),
          sqlDb.prepare(`UPDATE balances
            SET balance = ROUND(balance + (SELECT amount FROM deposits WHERE id = ? AND credited_at = ?), 2),
                updated_at = ?
            WHERE user_id = (SELECT user_id FROM deposits WHERE id = ? AND status = 'credited' AND credited_at = ?)`).bind(
              input.depositId, creditedAt, updatedAt, input.depositId, creditedAt,
            ),
          sqlDb.prepare(`INSERT INTO transactions (user_id, kind, amount, balance_after, ref_id, note)
            SELECT d.user_id, 'deposit', d.amount, b.balance, d.id, d.tx_hash
            FROM deposits d JOIN balances b ON b.user_id = d.user_id
            WHERE d.id = ? AND d.status = 'credited' AND d.credited_at = ?`).bind(input.depositId, creditedAt),
        ];
        const results = await sqlDb.batch(statements);
        if (results.some((result) => result.success === false)) throw new Error("Atomic deposit credit failed");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/UNIQUE constraint failed: deposits\.tx_hash/i.test(message)) return null;
        throw error;
      }
      return sqlDb.prepare(
        "SELECT id, user_id, amount, tx_hash, credited_at FROM deposits WHERE id = ? AND status = 'credited' AND credited_at = ?",
      ).bind(input.depositId, creditedAt).first<Record<string, unknown>>();
    },
    async settleTradeAtomic(input: {
      tradeId: string;
      result: string;
      pnl: number;
      currentPrice: number;
      promoCap: number | null;
      kind: string;
    }) {
      const settledAt = new Date().toISOString();
      const updatedAt = new Date().toISOString();
      const statements = [
        sqlDb.prepare(`UPDATE trades
          SET status = 'settled', result = ?,
              pnl = CASE WHEN ? IS NULL THEN ? ELSE MIN(?, MAX(0, ? - COALESCE(
                (SELECT profit FROM balances WHERE user_id = trades.user_id), 0
              ))) END,
              current_price = ?, settled_at = ?
          WHERE id = ? AND status = 'active'`).bind(
            input.result,
            input.promoCap,
            input.pnl,
            input.pnl,
            input.promoCap,
            input.currentPrice,
            settledAt,
            input.tradeId,
          ),
        sqlDb.prepare(`INSERT INTO balances (user_id)
          SELECT user_id FROM trades WHERE id = ? AND status = 'settled' AND settled_at = ?
          ON CONFLICT(user_id) DO NOTHING`).bind(input.tradeId, settledAt),
        sqlDb.prepare(`UPDATE balances
          SET balance = ROUND(balance + (SELECT amount + pnl FROM trades WHERE id = ? AND settled_at = ?), 2),
              profit = ROUND(profit + (SELECT pnl FROM trades WHERE id = ? AND settled_at = ?), 2),
              updated_at = ?
          WHERE user_id = (SELECT user_id FROM trades WHERE id = ? AND status = 'settled' AND settled_at = ?)`).bind(
            input.tradeId, settledAt,
            input.tradeId, settledAt,
            updatedAt,
            input.tradeId, settledAt,
          ),
        sqlDb.prepare(`INSERT INTO transactions (user_id, kind, amount, balance_after, ref_id, note)
          SELECT t.user_id, ?, t.pnl, b.balance, t.id, NULL
          FROM trades t JOIN balances b ON b.user_id = t.user_id
          WHERE t.id = ? AND t.status = 'settled' AND t.settled_at = ?`).bind(
            input.kind, input.tradeId, settledAt,
          ),
      ];
      const results = await sqlDb.batch(statements);
      if (results.some((result) => result.success === false)) throw new Error("Atomic trade settlement failed");
      const row = await sqlDb.prepare(
        "SELECT id, user_id, amount, pnl, settled_at FROM trades WHERE id = ? AND status = 'settled' AND settled_at = ?",
      ).bind(input.tradeId, settledAt).first<Record<string, unknown>>();
      return row;
    },
    async applyBalanceAtomic(
      userId: string,
      delta: { balance?: number; bonus?: number; profit?: number; referral_balance?: number },
      ledger: { kind: string; amount: number; ref_id?: string | null; note?: string | null },
    ) {
      const statements = [
        sqlDb.prepare("INSERT INTO balances (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING").bind(userId),
        sqlDb.prepare(`UPDATE balances
          SET balance = ROUND(balance + ?, 2), bonus = ROUND(bonus + ?, 2), profit = ROUND(profit + ?, 2),
              referral_balance = ROUND(referral_balance + ?, 2), updated_at = ?
          WHERE user_id = ?`).bind(
            Number(delta.balance ?? 0),
            Number(delta.bonus ?? 0),
            Number(delta.profit ?? 0),
            Number(delta.referral_balance ?? 0),
            new Date().toISOString(),
            userId,
          ),
        sqlDb.prepare(`INSERT INTO transactions
          (user_id, kind, amount, balance_after, ref_id, note)
          SELECT ?, ?, ?, balance, ?, ? FROM balances WHERE user_id = ?`).bind(
            userId,
            ledger.kind,
            ledger.amount,
            ledger.ref_id ?? null,
            ledger.note ?? null,
            userId,
          ),
      ];
      const results = await sqlDb.batch(statements);
      const failed = results.find((result) => result.success === false);
      if (failed) throw new Error("Atomic balance update failed");
      const row = await sqlDb.prepare(
        "SELECT balance, bonus, profit, referral_balance, updated_at FROM balances WHERE user_id = ?",
      ).bind(userId).first<Record<string, unknown>>();
      if (!row) throw new Error("Balance row missing after atomic update");
      return row;
    },
    async openTradeAtomic(input: {
      trade: {
        id: string; userId: string; symbol: string; direction: string; amount: number;
        leverage: number; riskProfile: string; entryPrice: number; takeProfit: number;
        stopLoss: number; currentPrice: number; confidence: number; durationMinutes: number;
        potentialProfit: number; potentialLoss: number; targetOutcome: string; expiresAt: string;
      };
      bonusSpent: number;
      duplicateAfter: string;
    }) {
      const t = input.trade;
      const statements = [
        sqlDb.prepare("INSERT INTO balances (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING").bind(t.userId),
        sqlDb.prepare(`INSERT INTO trades
          (id, user_id, symbol, direction, amount, leverage, risk_profile, entry_price, take_profit,
           stop_loss, current_price, confidence, duration_minutes, potential_profit, potential_loss,
           target_outcome, expires_at)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          FROM balances
          WHERE user_id = ? AND ROUND(balance * 100) >= ? AND ROUND(bonus * 100) >= ?
            AND NOT EXISTS (
              SELECT 1 FROM trades
              WHERE user_id = ? AND status = 'active' AND opened_at >= ?
            )`).bind(
            t.id, t.userId, t.symbol, t.direction, t.amount, t.leverage, t.riskProfile,
            t.entryPrice, t.takeProfit, t.stopLoss, t.currentPrice, t.confidence,
            t.durationMinutes, t.potentialProfit, t.potentialLoss, t.targetOutcome, t.expiresAt,
            t.userId, Math.round(t.amount * 100), Math.round(input.bonusSpent * 100),
            t.userId, input.duplicateAfter,
          ),
        sqlDb.prepare(`UPDATE balances
          SET balance = ROUND(balance - ?, 2), bonus = ROUND(bonus - ?, 2), updated_at = ?
          WHERE user_id = ? AND EXISTS (SELECT 1 FROM trades WHERE id = ? AND user_id = ?)`).bind(
            t.amount, input.bonusSpent, new Date().toISOString(), t.userId, t.id, t.userId,
          ),
        sqlDb.prepare(`INSERT INTO transactions (user_id, kind, amount, balance_after, ref_id, note)
          SELECT ?, 'trade_open', ?, balance, ?, NULL
          FROM balances WHERE user_id = ?
            AND EXISTS (SELECT 1 FROM trades WHERE id = ? AND user_id = ?)`).bind(
            t.userId, -t.amount, t.id, t.userId, t.id, t.userId,
          ),
        sqlDb.prepare(`UPDATE users SET bonus_used = 1, bonus_used_at = ?
          WHERE id = ? AND ? > 0
            AND EXISTS (SELECT 1 FROM trades WHERE id = ? AND user_id = ?)
            AND EXISTS (SELECT 1 FROM balances WHERE user_id = ? AND ROUND(bonus * 100) <= 0)`).bind(
            new Date().toISOString(), t.userId, input.bonusSpent, t.id, t.userId, t.userId,
          ),
      ];
      const results = await sqlDb.batch(statements);
      if (results.some((result) => result.success === false)) throw new Error("Atomic trade opening failed");
      if (Number(results[1]?.meta?.changes ?? 0) !== 1) {
        throw new Error("Your balance changed or another trade was just opened. Refresh your account and try again.");
      }
      const row = await sqlDb.prepare("SELECT * FROM trades WHERE id = ? AND user_id = ?").bind(t.id, t.userId).first<Record<string, unknown>>();
      if (!row) throw new Error("Trade could not be confirmed after opening.");
      return decodeRow(row);
    },
    async claimChristmasRewardAtomic(input: {
      id: string;
      campaignKey: string;
      userId: string;
      rewardKey: string;
      poolKey: string;
      amount: number;
      rewardType: "bonus" | "cash";
    }) {
      const createdAt = new Date().toISOString();
      const balanceDelta = input.rewardType === "bonus"
        ? { balance: input.amount, bonus: input.amount, profit: 0 }
        : { balance: input.amount, bonus: 0, profit: input.amount };
      const statements = [
        sqlDb.prepare(`INSERT INTO christmas_reward_claims
          (id,campaign_key,user_id,reward_key,pool_key,amount,reward_type,status,created_at)
          SELECT ?,?,?,?,?,?,?, 'credited', ?
          WHERE EXISTS (
            SELECT 1 FROM christmas_reward_pools
            WHERE pool_key = ? AND reward_type = ? AND awarded + ? <= budget
          )
          AND NOT EXISTS (
            SELECT 1 FROM christmas_reward_claims
            WHERE campaign_key = ? AND user_id = ? AND reward_key = ?
          )`).bind(
            input.id,input.campaignKey,input.userId,input.rewardKey,input.poolKey,input.amount,input.rewardType,createdAt,
            input.poolKey,input.rewardType,input.amount,input.campaignKey,input.userId,input.rewardKey,
          ),
        sqlDb.prepare(`UPDATE christmas_reward_pools SET awarded = ROUND(awarded + ?, 2)
          WHERE pool_key = ? AND EXISTS (SELECT 1 FROM christmas_reward_claims WHERE id = ?)`).bind(
            input.amount,input.poolKey,input.id,
          ),
        sqlDb.prepare(`INSERT INTO balances (user_id)
          SELECT user_id FROM christmas_reward_claims WHERE id = ?
          ON CONFLICT(user_id) DO NOTHING`).bind(input.id),
        sqlDb.prepare(`UPDATE balances
          SET balance = ROUND(balance + ?, 2), bonus = ROUND(bonus + ?, 2),
              profit = ROUND(profit + ?, 2), updated_at = ?
          WHERE user_id = ? AND EXISTS (SELECT 1 FROM christmas_reward_claims WHERE id = ?)`).bind(
            balanceDelta.balance,balanceDelta.bonus,balanceDelta.profit,createdAt,input.userId,input.id,
          ),
        sqlDb.prepare(`INSERT INTO transactions (user_id,kind,amount,balance_after,ref_id,note)
          SELECT ?, ?, ?, balance, ?, ?
          FROM balances WHERE user_id = ? AND EXISTS (SELECT 1 FROM christmas_reward_claims WHERE id = ?)`).bind(
            input.userId,
            input.rewardType === "bonus" ? "christmas_bonus" : "christmas_cash_reward",
            input.amount,input.id,`Christmas Fever reward: ${input.rewardKey}`,input.userId,input.id,
          ),
      ];
      const results = await sqlDb.batch(statements);
      if (results.some((result) => result.success === false)) throw new Error("Christmas reward claim failed");
      return sqlDb.prepare(
        "SELECT id,campaign_key,user_id,reward_key,pool_key,amount,reward_type,status,created_at FROM christmas_reward_claims WHERE id = ?",
      ).bind(input.id).first<Record<string, unknown>>();
    },
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      try {
        if (name !== "expire_promotional_credit") throw new Error(`Unsupported D1 RPC: ${name}`);
        const userId = args["p_user_id"] ?? null;
        const now = new Date().toISOString();
        const results = await sqlDb.batch([
          sqlDb.prepare(
            `UPDATE balances
               SET balance = MAX(0, balance - bonus), bonus = 0, updated_at = ?
             WHERE bonus > 0 AND user_id IN (
               SELECT id FROM users WHERE bonus_expires_at IS NOT NULL AND bonus_expires_at <= ?
                 AND (? IS NULL OR id = ?)
             )`,
          ).bind(now, now, userId, userId),
          sqlDb.prepare(
            `UPDATE users SET bonus_expired_at = ?
             WHERE bonus_expired_at IS NULL AND bonus_used = 0
               AND bonus_expires_at IS NOT NULL AND bonus_expires_at <= ?
               AND (? IS NULL OR id = ?)
               AND EXISTS (SELECT 1 FROM balances WHERE balances.user_id = users.id AND balances.bonus = 0)`,
          ).bind(now, now, userId, userId),
        ]);
        if (results.some((result) => result.success === false)) throw new Error("Could not expire promotional credit");
        return { data: Number(results[0]?.meta?.changes ?? 0), error: null };
      } catch (error) {
        return { data: null, error: { message: error instanceof Error ? error.message : String(error), cause: error } };
      }
    },
  };
}
