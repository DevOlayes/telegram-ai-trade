import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  Check,
  Clock,
  Coins,
  Download,
  Gift,
  Eye,
  EyeOff,
  Landmark,
  Megaphone,
  Upload,
  RefreshCw,
  Search,
  Send,
  Settings,
  TrendingUp,
  Users,
  Wallet,
  X,
} from "lucide-react";
import {
  getAdminOverview,
  listBroadcastRecipients,
  listBroadcasts,

  previewBroadcastAudience,
  setUserStatus,
  setWithdrawalStatus,
  updateSetting,
  getChristmasAdmin,
  awardChristmasCashPrize,
} from "@/lib/nexora/admin.functions";
import { adminLogout } from "@/lib/nexora/admin.functions";


export const Route = createFileRoute("/admin")({
  head: () => ({
    meta: [
      { title: "LEXORA Admin Panel" },
      { name: "description", content: "Manage LEXORA users, trades, withdrawals and settings." },
      { property: "og:title", content: "LEXORA Admin Panel" },
      { property: "og:description", content: "Manage LEXORA users, trades, withdrawals and settings." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AdminPage,
});

const TABS = [
  { id: "users", label: "Users", icon: Users },
  { id: "trades", label: "Trades", icon: Activity },
  { id: "deposits", label: "Deposits", icon: Landmark },
  { id: "withdrawals", label: "Withdrawals", icon: Wallet },
  { id: "referrals", label: "Referrals", icon: TrendingUp },
  { id: "christmas", label: "Christmas", icon: Gift },
  { id: "broadcast", label: "Broadcast", icon: Megaphone },
  { id: "settings", label: "Settings", icon: Settings },
] as const;
type Tab = (typeof TABS)[number]["id"];

const money = (v: unknown) => `$${Number(v ?? 0).toFixed(2)}`;

function AdminPage() {
  const [tab, setTab] = useState<Tab>("users");
  const [query, setQuery] = useState("");
  const [prizeTelegramId, setPrizeTelegramId] = useState("");
  const [prizePoolKey, setPrizePoolKey] = useState<"leaderboard" | "grand_prizes">("leaderboard");
  const [prizeAmount, setPrizeAmount] = useState("10");
  const qc = useQueryClient();
  const { data, isLoading, error, isFetching, dataUpdatedAt } = useQuery({
    queryKey: ["admin-overview"],
    queryFn: () => getAdminOverview(),
    retry: false,
    refetchInterval: 30000,
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-overview"] });
  const christmasAdmin = useQuery({ queryKey: ["christmas-admin"], queryFn: () => getChristmasAdmin(), enabled: tab === "christmas", refetchInterval: 30000 });
  const prizeMutation = useMutation({ mutationFn: (v: { telegramId: number; poolKey: "leaderboard" | "grand_prizes"; amount: number }) => awardChristmasCashPrize({ data: v }), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ["christmas-admin"] }); await refresh(); } });
  const wdMutation = useMutation({
    mutationFn: (v: { id: string; status: "pending" | "paid" | "rejected" }) =>
      setWithdrawalStatus({ data: v }),
    onSuccess: refresh,
  });
  const userMutation = useMutation({
    mutationFn: (v: { id: string; status: "active" | "blocked" }) => setUserStatus({ data: v }),
    onSuccess: refresh,
  });
  const settingMutation = useMutation({
    mutationFn: (v: { key: string; value: string }) => updateSetting({ data: v }),
    onSuccess: refresh,
  });

  const users = useMemo(() => {
    const rows = data?.users ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (u) =>
        String(u.telegram_id).includes(q) ||
        (u.username ?? "").toLowerCase().includes(q) ||
        (u.referral_code ?? "").toLowerCase().includes(q),
    );
  }, [data, query]);

  const balanceOf = (id: string) => data?.balances.find((b) => b.user_id === id);
  const userLabel = (id: string) => {
    const u = data?.users.find((x) => x.id === id);
    return u ? (u.username ? `@${u.username}` : String(u.telegram_id)) : id.slice(0, 8);
  };

  if (isLoading)
    return (
      <Shell tab={tab} onTab={setTab} topBar={null}>
        <div className="flex h-64 items-center justify-center text-sm text-muted-foreground">
          Loading admin data…
        </div>
      </Shell>
    );
  if (error)
    return (
      <Shell tab={tab} onTab={setTab} topBar={null}>
        <div className="flex h-64 flex-col items-center justify-center gap-4">
          <p className="text-sm text-muted-foreground">
            You need an admin account to view this panel.
          </p>
          <Link
            to="/auth"
            className="rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground"
          >
            Sign in
          </Link>
        </div>
      </Shell>
    );

  const s = data!.stats;

  const topBar = (
    <>
      {tab === "users" && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search telegram ID, username, referral code…"
            className="w-72 rounded-lg border border-border bg-card py-2 pl-9 pr-3 text-sm outline-none focus:border-ring"
          />
        </div>
      )}
      {tab === "users" && (
        <a
          href="/api/admin/subscribers"
          download
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm hover:bg-accent"
        >
          <Download className="h-4 w-4" />
          Download subscriber CSV
        </a>
      )}
      <Link to="/admin/analytics" className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm hover:bg-accent">Analytics</Link>
      <span className="ml-auto text-xs text-muted-foreground">
        Updated {new Date(dataUpdatedAt).toLocaleTimeString()}
      </span>
      <button
        onClick={refresh}
        className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm hover:bg-accent"
      >
        <RefreshCw className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`} />
        Refresh
      </button>
    </>
  );

  return (
    <Shell tab={tab} onTab={setTab} topBar={topBar}>
      <section className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat icon={<Users className="h-4 w-4" />} label="Users (24h)" value={s.users24h} hint="New today" accent />
        <Stat icon={<Users className="h-4 w-4" />} label="Total users" value={s.totalUsers} hint={`${s.users7d} in 7 days`} />
        <Stat icon={<Activity className="h-4 w-4" />} label="Active trades" value={s.activeTrades} hint="Running now" />
        <Stat icon={<Clock className="h-4 w-4" />} label="Pending withdrawals" value={s.pendingWithdrawals} hint="Awaiting action" warn={s.pendingWithdrawals > 0} />
        <Stat icon={<Coins className="h-4 w-4" />} label="Total balance" value={money(s.totalBalance)} hint="Across all users" />
        <Stat icon={<TrendingUp className="h-4 w-4" />} label="Total profit" value={money(s.totalProfit)} hint="Withdrawable pool" />
        <Stat icon={<ArrowLeftRight className="h-4 w-4" />} label="Recent deposits" value={data!.deposits.length} hint="Last 100 records" />
        <Stat icon={<Megaphone className="h-4 w-4" />} label="Referrals" value={data!.referrals.length} hint="Recent records" />
      </section>

      {tab === "users" && (
        <Table head={["Telegram", "Username", "Registered", "Bonus", "Balance", "Profit", "Refs", "Status", ""]}>
          {users.map((u) => {
            const b = balanceOf(u.id);
            const refs = data!.referrals.filter((r) => r.referrer_id === u.id).length;
            return (
              <tr key={u.id} className="border-t border-border transition-colors hover:bg-accent/40">
                <Td className="tabular-nums">{u.telegram_id}</Td>
                <Td>{u.username ? `@${u.username}` : "—"}</Td>
                <Td>{new Date(u.created_at).toLocaleDateString()}</Td>
                <Td>{u.bonus_claimed ? <Badge tone="ok">Claimed</Badge> : "—"}</Td>
                <Td className="tabular-nums">{money(b?.balance)}</Td>
                <Td className="tabular-nums">{money(b?.profit)}</Td>
                <Td className="tabular-nums">{refs}</Td>
                <Td>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={u.status === "blocked" ? "bad" : "ok"}>{u.status}</Badge>
                    {u.flagged_reason ? <Badge tone="warn">{u.flagged_reason}</Badge> : null}
                  </div>
                </Td>
                <Td>
                  <ActionButton
                    danger={u.status !== "blocked"}
                    onClick={() =>
                      userMutation.mutate({
                        id: u.id,
                        status: u.status === "blocked" ? "active" : "blocked",
                      })
                    }
                  >
                    {u.status === "blocked" ? "Unblock" : "Block"}
                  </ActionButton>
                </Td>
              </tr>
            );
          })}
          {users.length === 0 && (
            <tr className="border-t border-border">
              <Td className="py-8 text-center text-muted-foreground" >No users match your search.</Td>
            </tr>
          )}
        </Table>
      )}

      {tab === "trades" && (
        <Table head={["User", "Pair", "Dir", "Amount", "Entry", "TP", "SL", "Dur", "Result", "P/L", "When"]}>
          {data!.trades.map((t) => (
            <tr key={t.id} className="border-t border-border transition-colors hover:bg-accent/40">
              <Td>{userLabel(t.user_id)}</Td>
              <Td className="font-medium">{t.symbol}</Td>
              <Td>
                <Badge tone={t.direction === "LONG" ? "ok" : "bad"}>{t.direction}</Badge>
              </Td>
              <Td className="tabular-nums">{money(t.amount)}</Td>
              <Td className="tabular-nums">{t.entry_price}</Td>
              <Td className="tabular-nums">{t.take_profit}</Td>
              <Td className="tabular-nums">{t.stop_loss}</Td>
              <Td>{t.duration_minutes}m</Td>
              <Td>
                {t.result ? (
                  <Badge tone={t.result === "win" ? "ok" : "bad"}>{t.result}</Badge>
                ) : (
                  <Badge tone="muted">{t.status}</Badge>
                )}
              </Td>
              <Td className="tabular-nums">{t.pnl == null ? "—" : money(t.pnl)}</Td>
              <Td className="whitespace-nowrap">{new Date(t.opened_at).toLocaleString()}</Td>
            </tr>
          ))}
        </Table>
      )}

      {tab === "withdrawals" && (
        <Table head={["User", "Amount", "Wallet", "Network", "Fee", "Fee status", "Status", "When", ""]}>
          {data!.withdrawals.map((w) => (
            <tr key={w.id} className="border-t border-border transition-colors hover:bg-accent/40">
              <Td>{userLabel(w.user_id)}</Td>
              <Td className="tabular-nums font-medium">{money(w.amount)}</Td>
              <Td className="max-w-[160px] truncate font-mono text-xs">{w.wallet_address}</Td>
              <Td>{w.network}</Td>
              <Td className="tabular-nums">{Number(w.service_fee_amount ?? 0) > 0 ? money(w.service_fee_amount) : "—"}</Td>
              <Td className="max-w-[160px] truncate">
                <Badge tone={w.service_fee_status === "confirmed" ? "ok" : "warn"}>
                  {w.service_fee_status}
                </Badge>
                {w.service_fee_tx ? (
                  <span className="ml-1 font-mono text-xs text-muted-foreground">
                    {String(w.service_fee_tx).slice(0, 8)}…
                  </span>
                ) : null}
              </Td>
              <Td>
                <Badge tone={w.status === "paid" ? "ok" : w.status === "rejected" ? "bad" : "warn"}>
                  {w.status}
                </Badge>
              </Td>
              <Td className="whitespace-nowrap">{new Date(w.created_at).toLocaleString()}</Td>
              <Td>
                <div className="flex gap-2">
                  <ActionButton onClick={() => wdMutation.mutate({ id: w.id, status: "paid" })}>
                    <Check className="h-3.5 w-3.5" /> Paid
                  </ActionButton>
                  <ActionButton danger onClick={() => wdMutation.mutate({ id: w.id, status: "rejected" })}>
                    <X className="h-3.5 w-3.5" /> Reject
                  </ActionButton>
                </div>
              </Td>
            </tr>
          ))}
        </Table>
      )}

      {tab === "deposits" && (
        <Table head={["User", "Requested", "Exact amount", "Status", "Tx", "When"]}>
          {data!.deposits.map((d) => (
            <tr key={d.id} className="border-t border-border transition-colors hover:bg-accent/40">
              <Td>{userLabel(d.user_id)}</Td>
              <Td className="tabular-nums">{money(d.amount)}</Td>
              <Td className="tabular-nums">{Number(d.unique_amount).toFixed(2)} USDT</Td>
              <Td>
                <Badge tone={d.status === "credited" ? "ok" : d.status === "expired" ? "bad" : "warn"}>
                  {d.status}
                </Badge>
              </Td>
              <Td className="max-w-[140px] truncate font-mono text-xs">
                {d.tx_hash ? `${String(d.tx_hash).slice(0, 10)}…` : "—"}
              </Td>
              <Td className="whitespace-nowrap">{new Date(d.created_at).toLocaleString()}</Td>
            </tr>
          ))}
        </Table>
      )}

      {tab === "referrals" && (
        <Table head={["Referrer", "Referred", "Status", "Reward", "Qualified"]}>
          {data!.referrals.map((r) => (
            <tr key={r.id} className="border-t border-border transition-colors hover:bg-accent/40">
              <Td>{userLabel(r.referrer_id)}</Td>
              <Td>{userLabel(r.referred_id)}</Td>
              <Td>
                <Badge tone={r.status === "qualified" ? "ok" : "muted"}>{r.status}</Badge>
              </Td>
              <Td className="tabular-nums">{money(r.reward_amount)}</Td>
              <Td>{r.qualified_at ? new Date(r.qualified_at).toLocaleDateString() : "—"}</Td>
            </tr>
          ))}
        </Table>
      )}

      {tab === "christmas" && (
        <div className="space-y-6">
          <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {(christmasAdmin.data?.pools ?? []).map((pool: {pool_key:string;label:string;reward_type:string;budget:number;awarded:number}) => (
              <div key={pool.pool_key} className="rounded-xl border border-border bg-card p-4">
                <p className="text-xs text-muted-foreground">{pool.label}</p>
                <p className="mt-2 text-2xl font-semibold">{money(pool.budget)}</p>
                <p className="mt-1 text-xs text-muted-foreground">{money(pool.awarded)} awarded · {money(Math.max(0,pool.budget-pool.awarded))} remaining</p>
                <Badge tone={pool.reward_type === "cash" ? "warn" : "ok"}>{pool.reward_type === "cash" ? "Cash pool" : "Promotional credit"}</Badge>
              </div>
            ))}
          </section>
          <section className="max-w-2xl rounded-xl border border-border bg-card p-5">
            <h2 className="text-lg font-semibold">Award a Christmas cash prize</h2>
            <p className="mt-1 text-sm text-muted-foreground">This credits the selected user's withdrawable profit balance. It does not send an on-chain transfer; the user requests withdrawal through the normal process.</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-sm">Recipient Telegram ID
                <input type="number" min="1" step="1" value={prizeTelegramId} onChange={e=>setPrizeTelegramId(e.target.value)} placeholder="Enter the winner's Telegram ID" className="mt-1 w-full rounded-lg border border-border bg-background p-2"/>
              </label>
              <label className="text-sm">Prize pool
                <select value={prizePoolKey} onChange={e=>setPrizePoolKey(e.target.value as "leaderboard"|"grand_prizes")} className="mt-1 w-full rounded-lg border border-border bg-background p-2">
                  <option value="leaderboard">Leaderboard · $1,500</option>
                  <option value="grand_prizes">Grand prizes · $1,000</option>
                </select>
              </label>
              <label className="text-sm">Amount (USDT)
                <input type="number" min="0.01" max="1500" step="0.01" value={prizeAmount} onChange={e=>setPrizeAmount(e.target.value)} className="mt-1 w-full rounded-lg border border-border bg-background p-2"/>
              </label>
            </div>
            <button disabled={!/^\\d+$/.test(prizeTelegramId)||Number(prizeTelegramId)<=0||!Number.isFinite(Number(prizeAmount))||Number(prizeAmount)<=0||Number(prizeAmount)>1500||prizeMutation.isPending} onClick={()=>prizeMutation.mutate({telegramId:Number(prizeTelegramId),poolKey:prizePoolKey,amount:Number(prizeAmount)})} className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50">{prizeMutation.isPending?"Crediting…":"Credit cash prize"}</button>
            {prizeMutation.error&&<p className="mt-3 text-sm text-destructive">{(prizeMutation.error as Error).message}</p>}
            {prizeMutation.isSuccess&&<p className="mt-3 text-sm text-emerald-600">Prize credited and recorded in the campaign ledger.</p>}
          </section>
          <section className="rounded-xl border border-border bg-card p-5">
            <h2 className="text-lg font-semibold">Recent Christmas rewards</h2>
            <div className="mt-3 overflow-x-auto">
              <Table head={["Recipient","Reward","Pool","Type","Amount","Date"]}>
                {(christmasAdmin.data?.claims ?? []).map((claim: {id:string;user:{label:string;telegramId:number};reward_key:string;pool_key:string;reward_type:string;amount:number;created_at:string})=>(
                  <tr key={claim.id} className="border-t border-border">
                    <Td>{claim.user.label} · {claim.user.telegramId||"—"}</Td>
                    <Td>{claim.reward_key}</Td><Td>{claim.pool_key.replaceAll("_"," ")}</Td>
                    <Td>{claim.reward_type}</Td><Td className="tabular-nums">{money(claim.amount)}</Td>
                    <Td>{new Date(claim.created_at).toLocaleString()}</Td>
                  </tr>
                ))}
              </Table>
            </div>
            {!christmasAdmin.data?.claims?.length&&<p className="mt-4 text-sm text-muted-foreground">No Christmas rewards have been credited yet.</p>}
          </section>
        </div>
      )}

      {tab === "broadcast" && <BroadcastTab />}

      {tab === "settings" && (
        <div className="space-y-3">
          {data!.settings.map((s) => (
            <SettingRow
              key={s.key}
              settingKey={s.key}
              value={JSON.stringify(s.value)}
              onSave={(value) => settingMutation.mutate({ key: s.key, value })}
            />
          ))}
          {settingMutation.error && (
            <p className="text-sm text-destructive">{(settingMutation.error as Error).message}</p>
          )}
        </div>
      )}
    </Shell>
  );
}

const AUDIENCE_OPTIONS = [
  { id: "abandoned_withdrawals", label: "Abandoned withdrawals" },
  { id: "all", label: "All users" },
  { id: "imported", label: "Imported contacts" },
  { id: "has_profit", label: "Has withdrawable profit" },
  { id: "never_traded", label: "Never traded" },
  { id: "inactive", label: "Inactive (no trade in N days)" },
] as const;

const ACTION_OPTIONS = [
  { id: "", label: "No button" },
  { id: "wd", label: "💸 WITHDRAW NOW" },
  { id: "trade", label: "🚀 START TRADING" },
  { id: "deposit", label: "💳 DEPOSIT" },
  { id: "wallet", label: "💰 WALLET" },
  { id: "invite", label: "👥 INVITE & EARN" },
  { id: "home", label: "🏠 OPEN MENU" },
] as const;

const RECOVERY_BODY = `💸 YOUR PROFIT IS STILL WAITING

Your withdrawal request was never completed, so your profit was returned to your balance — it is still yours.

You can restart your withdrawal right now:
1. Tap the button below
2. Send your USDT TRC-20 wallet address
3. Pay the one-time $4 USDT service charge (copy buttons provided)
4. Your profit is sent once the payment is confirmed on-chain

⚠️ Withdrawals above $5,000 go through an additional review before being fulfilled.`;

const CHRISTMAS_LAUNCH_BODY = `🎄🎁 CHRISTMAS JUST GOT MORE EXCITING ON LEXORA!

We've got something special for you!

LEXORA now has a Telegram Mini App, bringing your trading activities, Christmas challenges and rewards together in one place.

🎁 CHRISTMAS BONUSES
Enjoy special seasonal rewards and bonuses available in the Mini App.

🏆 CHRISTMAS CHALLENGES
Take part in exciting activities, complete missions and claim your rewards.

🎯 EXPLORE THE MINI APP
Check your progress, discover the activities and see what's waiting for you.

Don't miss out on the Christmas celebrations!

👇 OPEN LEXORA HERE:
https://t.me/nexoraiaxbot?start=2LRD16

LEXORA — Trade, Earn & Celebrate! 🚀`;

const BROADCAST_TEMPLATES = [
  { id: "recovery", label: "Withdrawal recovery", body: RECOVERY_BODY },
  { id: "christmas-launch", label: "🎄 Christmas bonuses & Mini App launch", body: CHRISTMAS_LAUNCH_BODY },
] as const;


type CsvContact = { telegram_id: number; username: string | null; first_name: string | null };

function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  // Lexora's subscriber export is semicolon-delimited; other CSV exports may
  // use commas, tabs, or pipes. Detect the separator from the header row.
  const header = text.split(/\r\n|\n|\r/, 1)[0] ?? "";
  const delimiters = [",", ";", "\t", "|"];
  const delimiter = delimiters.reduce((best, candidate) =>
    header.split(candidate).length > header.split(best).length ? candidate : best,
  ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell); cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error("The CSV contains an unfinished quoted field.");
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((values) => values.some((value) => value.trim().length > 0));
}

function BroadcastTab() {
  const qc = useQueryClient();
  const [audience, setAudience] = useState<string>("all");
  const [days, setDays] = useState(7);
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState("");
  const [body, setBody] = useState(RECOVERY_BODY);
  const [selectedTemplate, setSelectedTemplate] = useState<string>("recovery");
  const [action, setAction] = useState<string>("wd");
  const [actionText, setActionText] = useState("💸 WITHDRAW NOW");
  const [openId, setOpenId] = useState<string | null>(null);
  const [csvFileName, setCsvFileName] = useState("");
  const [csvContacts, setCsvContacts] = useState<CsvContact[]>([]);
  const [csvStats, setCsvStats] = useState<{ valid: number; invalid: number; duplicates: number } | null>(null);
  const [csvError, setCsvError] = useState("");
  const [csvImportResult, setCsvImportResult] = useState<{ imported: number; alreadyExisting: number; invalid: number } | null>(null);

  async function selectCsvFile(file: File) {
    setCsvError("");
    setCsvImportResult(null);
    setCsvContacts([]);
    setCsvStats(null);
    setCsvFileName(file.name);
    if (!file.name.toLowerCase().endsWith(".csv") && file.type !== "text/csv") {
      setCsvError("Please choose a CSV file.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setCsvError("CSV files must be 5 MB or smaller.");
      return;
    }
    try {
      const rows = parseCsvRows(await file.text());
      if (rows.length < 2) throw new Error("The CSV needs a header row and at least one data row.");
      const headers = rows[0]!.map((value) => value.trim());
      const normalized = headers.map((value) => value.toLowerCase().replace(/[^a-z0-9]/g, ""));
      const aliases = new Set(["telegramid", "tgid", "tguserid", "chatid", "usertelegramid", "userid"]);
      let telegramIndex = normalized.findIndex((value) => aliases.has(value));
      if (telegramIndex < 0) {
        const idIndex = normalized.indexOf("id");
        if (idIndex >= 0 && rows.slice(1).some((row) => /^\d+$/.test((row[idIndex] ?? "").trim()))) telegramIndex = idIndex;
      }
      if (telegramIndex < 0) throw new Error("I couldn't identify the Telegram ID column. Use a header such as telegram_id, tg_id, chat_id, or user_id.");
      const usernameIndex = normalized.findIndex((value) => ["username", "telegramusername", "handle"].includes(value));
      const firstNameIndex = normalized.findIndex((value) => ["firstname", "givenname", "name"].includes(value));
      const unique = new Map<number, CsvContact>();
      let invalid = 0;
      let duplicates = 0;
      for (const row of rows.slice(1)) {
        const rawId = (row[telegramIndex] ?? "").trim();
        const telegramId = Number(rawId);
        if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(telegramId) || telegramId <= 0) {
          invalid++;
          continue;
        }
        if (unique.has(telegramId)) { duplicates++; continue; }
        const username = usernameIndex >= 0 ? (row[usernameIndex] ?? "").trim().replace(/^@/, "").slice(0, 64) : "";
        const firstName = firstNameIndex >= 0 ? (row[firstNameIndex] ?? "").trim().slice(0, 128) : "";
        unique.set(telegramId, { telegram_id: telegramId, username: username || null, first_name: firstName || null });
      }
      if (unique.size === 0) throw new Error("No valid Telegram IDs were found in this CSV.");
      if (unique.size > 5000) throw new Error("This import contains more than 5,000 unique contacts. Split the CSV into smaller files.");
      const contacts = [...unique.values()];
      setCsvContacts(contacts);
      setCsvStats({ valid: contacts.length, invalid, duplicates });
    } catch (error) {
      setCsvError(error instanceof Error ? error.message : "Could not read this CSV file.");
    }
  }

  const history = useQuery({
    queryKey: ["admin-broadcasts"],
    queryFn: () => listBroadcasts(),
    retry: false,
    refetchInterval: 15000,
  });
  function selectMedia(file: File) {
    setUploadError("");
    const isVideo = file.type === "video/mp4";
    const sizeLimit = isVideo ? 49 * 1024 * 1024 : 10 * 1024 * 1024;
    if (!["image/jpeg", "image/png", "image/webp", "video/mp4"].includes(file.type) || file.size > sizeLimit) {
      setMediaFile(null);
      setUploadError("Choose a JPG, PNG, or WebP image up to 10 MB, or an MP4 video smaller than 49 MB.");
      return;
    }
    setMediaFile(file);
  }

  const preview = useMutation({
    mutationFn: () =>
      previewBroadcastAudience({
        data: audience === "inactive" ? { audience: audience as never, days } : { audience: audience as never },
      }),
  });

  const importCsv = useMutation({
    mutationFn: async () => {
      if (!csvContacts.length) throw new Error("Choose a CSV file with valid Telegram IDs first.");
      const response = await fetch("/api/admin/import-subscribers", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contacts: csvContacts }),
      });
      const result = await response.json() as { imported?: number; alreadyExisting?: number; invalid?: number; error?: string };
      if (!response.ok) throw new Error(result.error ?? "CSV import failed.");
      return {
        imported: result.imported ?? 0,
        alreadyExisting: result.alreadyExisting ?? 0,
        invalid: (result.invalid ?? 0) + (csvStats?.invalid ?? 0),
      };
    },
    onSuccess: (result) => {
      setCsvImportResult(result);
      setAudience("imported");
      setCsvContacts([]);
      preview.reset();
      qc.invalidateQueries({ queryKey: ["admin-overview"] });
      qc.invalidateQueries({ queryKey: ["admin-broadcasts"] });
    },
  });

  const send = useMutation({
    mutationFn: async () => {
      if (mediaFile) {
        const form = new FormData();
        form.set("file", mediaFile);
        form.set("body", body);
        form.set("audience", audience);
        form.set("action", action);
        form.set("actionText", actionText || "OPEN");
        if (audience === "inactive") form.set("days", String(days));
        const response = await fetch("/api/admin/broadcast-upload", { method: "POST", body: form, credentials: "same-origin" });
        const result = await response.json() as { id?: string; total?: number; sent?: number; error?: string };
        if (!response.ok || !result.id) throw new Error(result.error ?? "Broadcast upload failed");
        setMediaFile(null);
        return { id: result.id, total: result.total ?? 0, initialSent: result.sent ?? 0 };
      }
      const response = await fetch("/api/admin/broadcast-create", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          body,
          audience,
          buttons: action ? [{ text: actionText || "OPEN", action }] : [],
          ...(audience === "inactive" ? { days } : {}),
        }),
      });
      const result = await response.json() as { id?: string; total?: number; error?: string };
      if (!response.ok || !result.id) throw new Error(result.error ?? "Broadcast could not be queued");
      return { id: result.id, total: result.total ?? 0, initialSent: 0 };
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin-broadcasts"] }),
  });

  const inputCls =
    "w-full rounded-lg border border-border bg-card px-3 py-2 text-sm outline-none focus:border-ring";

  return (
    <div className="space-y-8">
      <div className="rounded-xl border border-border bg-card/40 p-5">
        <div className="mb-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Import &amp; Broadcast Audience</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Upload the old bot's CSV subscriber list. Lexora matches Telegram IDs, skips contacts already in the database, and adds new contacts to the imported audience. No balances, bonuses, trades, or referral history are imported.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm hover:bg-accent">
            <Upload className="h-4 w-4" /> Choose CSV file
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={importCsv.isPending}
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void selectCsvFile(file);
                event.target.value = "";
              }}
            />
          </label>
          {csvFileName && <span className="max-w-[240px] truncate text-sm text-muted-foreground">{csvFileName}</span>}
          {csvStats && (
            <span className="text-sm text-muted-foreground">
              {csvStats.valid.toLocaleString()} valid · {csvStats.duplicates.toLocaleString()} duplicates · {csvStats.invalid.toLocaleString()} invalid
            </span>
          )}
          <button
            type="button"
            disabled={!csvContacts.length || importCsv.isPending}
            onClick={() => importCsv.mutate()}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            {importCsv.isPending ? "Importing…" : "Import " + csvContacts.length.toLocaleString() + " contacts"}
          </button>
        </div>
        {csvError && <p className="mt-3 text-sm text-destructive" role="alert">{csvError}</p>}
        {importCsv.error && <p className="mt-3 text-sm text-destructive" role="alert">{(importCsv.error as Error).message}</p>}
        {csvImportResult && (
          <p className="mt-3 text-sm text-emerald-600" role="status">
            Import complete: {csvImportResult.imported.toLocaleString()} added, {csvImportResult.alreadyExisting.toLocaleString()} already existed, {csvImportResult.invalid.toLocaleString()} invalid. The audience is now set to Imported contacts.
          </p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">CSV headers supported include telegram_id, tg_id, tg_user_id, chat_id, and user_id. Maximum 5,000 unique contacts per import; CSV file limit 5 MB.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-card/40 p-5">
          <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Compose
          </h3>
          <div className="space-y-4">
            <Field label="Audience">
              <select className={inputCls} value={audience} onChange={(e) => { setAudience(e.target.value); preview.reset(); }}>
                {AUDIENCE_OPTIONS.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
            </Field>

            {audience === "inactive" && (
              <Field label="Inactive for (days)">
                <input
                  type="number"
                  min={1}
                  className={inputCls}
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value) || 7)}
                />
              </Field>
            )}

            <Field label="Media (optional)">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-primary">
                <Upload className="h-4 w-4" /> Choose a fresh image or video
                <input type="file" accept="image/jpeg,image/png,image/webp,video/mp4" disabled={send.isPending} className="sr-only" onChange={(e) => { const file = e.target.files?.[0]; if (file) selectMedia(file); e.target.value = ""; }} />
              </label>
              <p className="mt-1 text-xs text-muted-foreground">Images up to 10 MB; MP4 videos smaller than 49 MB. Files are sent directly to Telegram and are not saved to our media library. Select a new file for each media broadcast.</p>
              {mediaFile && <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-border p-3 text-sm"><span className="min-w-0 truncate">{mediaFile.name} · {(mediaFile.size / (1024 * 1024)).toFixed(1)} MB</span><button type="button" className="text-destructive" onClick={() => setMediaFile(null)}>Remove</button></div>}
              {uploadError && <p className="mt-1 text-sm text-destructive" role="alert">{uploadError}</p>}
            </Field>

            <Field label="Button">
              <div className="flex gap-2">
                <select
                  className={`${inputCls} w-1/2`}
                  value={action}
                  onChange={(e) => {
                    setAction(e.target.value);
                    const found = ACTION_OPTIONS.find((a) => a.id === e.target.value);
                    if (found && found.id) setActionText(found.label);
                  }}
                >
                  {ACTION_OPTIONS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
                <input
                  className={`${inputCls} w-1/2`}
                  value={actionText}
                  onChange={(e) => setActionText(e.target.value)}
                  placeholder="Button label"
                />
              </div>
            </Field>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card/40 p-5">
          <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Message
          </h3>
          <div className="mb-4">
            <Field label="Message template">
              <select
                className={inputCls}
                value={selectedTemplate}
                onChange={(e) => {
                  const selected = BROADCAST_TEMPLATES.find((template) => template.id === e.target.value);
                  if (selected) {
                    setSelectedTemplate(selected.id);
                    setBody(selected.body);
                    if (selected.id === "christmas-launch") {
                      setAction("");
                      setActionText("OPEN LEXORA");
                    } else {
                      setAction("wd");
                      setActionText("💸 WITHDRAW NOW");
                    }
                  } else {
                    setSelectedTemplate("custom");
                  }
                }}
              >
                {BROADCAST_TEMPLATES.map((template) => (
                  <option key={template.id} value={template.id}>{template.label}</option>
                ))}
                <option value="custom">Custom message</option>
              </select>
            </Field>
          </div>
          <textarea
            rows={14}
            className={`${inputCls} font-mono leading-relaxed`}
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              if (selectedTemplate !== "custom") setSelectedTemplate("custom");
            }}
          />
          <p className="mt-2 text-xs text-muted-foreground">
            {body.length}/4000 characters
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card/40 p-4">
        <button
          onClick={() => preview.mutate()}
          className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-2 text-sm hover:bg-accent"
        >
          <Eye className="h-4 w-4" />
          {preview.isPending ? "Counting…" : "Preview recipients"}
        </button>
        {preview.data && (
          <span className="text-sm text-muted-foreground">
            {preview.data.count} recipient(s) in this audience
          </span>
        )}
        <button
          onClick={() => {
            if (confirm("Send this broadcast now?")) send.mutate();
          }}
           disabled={send.isPending || !body.trim()}
          className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
          {send.isPending ? "Queuing…" : "Send broadcast"}
        </button>
        {send.data && (
          <span className="text-sm text-muted-foreground">
            {send.data.initialSent ? "Media broadcast started" : "Broadcast queued"} for {send.data.total} user(s) — delivery runs in the background.
          </span>
        )}
        {(send.error || preview.error) && (
          <span className="text-sm text-destructive">
            {((send.error ?? preview.error) as Error).message}
          </span>
        )}
      </div>

      {preview.data && (
        <div className="rounded-xl border border-border bg-card/40 p-4">
          <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            Recipient preview
          </h2>
          <p className="mb-3 text-xs text-muted-foreground">
            Showing the registered bot users included in the selected audience. Telegram chats that are genuinely unavailable are skipped.
          </p>
          {preview.data.users.length === 0 ? (
            <p className="text-sm text-muted-foreground">No registered users match this audience.</p>
          ) : (
            <Table head={["Telegram ID", "Username", "User record"]}>
              {preview.data.users.map((user) => (
                <tr key={user.id} className="border-t border-border transition-colors hover:bg-accent/40">
                  <Td className="tabular-nums">{user.telegram_id}</Td>
                  <Td>{user.username ? `@${user.username}` : "No username set"}</Td>
                  <Td className="font-mono text-xs">{user.id}</Td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      )}

      <div>
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          History
        </h2>
        <Table head={["When", "Audience", "Media", "Status", "Total", "Sent", "Failed", "Message", ""]}>
          {(history.data ?? []).map((b) => (
            <tr key={b.id} className="border-t border-border transition-colors hover:bg-accent/40">
              <Td className="whitespace-nowrap">{new Date(b.created_at).toLocaleString()}</Td>
              <Td>{b.audience}</Td>
              <Td>{b.media_type}</Td>
              <Td>
                <Badge tone={b.status === "done" ? "ok" : b.status === "sending" ? "warn" : "muted"}>
                  {b.status}
                </Badge>
              </Td>
              <Td className="tabular-nums">{b.total_count}</Td>
              <Td className="tabular-nums">{b.sent_count}</Td>
              <Td className="tabular-nums">{b.failed_count}</Td>
              <Td className="max-w-[220px] truncate">{b.body}</Td>
              <Td>
                <ActionButton onClick={() => setOpenId(openId === b.id ? null : b.id)}>
                  {openId === b.id ? (
                    <>
                      <EyeOff className="h-3.5 w-3.5" /> Hide chats
                    </>
                  ) : (
                    <>
                      <Eye className="h-3.5 w-3.5" /> View chats
                    </>
                  )}
                </ActionButton>
              </Td>
            </tr>
          ))}
        </Table>
        {openId && <BroadcastChats broadcastId={openId} />}
      </div>
    </div>
  );
}

function BroadcastChats({ broadcastId }: { broadcastId: string }) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["broadcast-recipients", broadcastId],
    queryFn: () => listBroadcastRecipients({ data: { broadcastId } }),
    retry: false,
    refetchInterval: 10000,
  });

  if (isLoading) return <p className="mt-4 text-sm text-muted-foreground">Loading chats…</p>;
  if (error) return <p className="mt-4 text-sm text-destructive">{(error as Error).message}</p>;

  const rows = data ?? [];
  const count = (s: string) => rows.filter((r) => r.status === s).length;

  return (
    <div className="mt-4">
      <p className="mb-2 text-xs text-muted-foreground">
        {rows.length} chat(s) · sent {count("sent")} · pending {count("pending")} · failed{" "}
        {count("failed")} · unavailable {count("blocked")}
      </p>
      <Table head={["Chat ID", "Username", "Status", "Delivered at", "Error"]}>
        {rows.map((r) => (
          <tr key={r.id} className="border-t border-border transition-colors hover:bg-accent/40">
            <Td className="tabular-nums">{r.telegram_id}</Td>
            <Td>{r.username ? `@${r.username}` : "—"}</Td>
            <Td>
              <Badge
                tone={
                  r.status === "sent" ? "ok" : r.status === "pending" ? "warn" : "bad"
                }
              >
                {r.status === "sent"
                  ? "delivered"
                  : r.status === "pending"
                    ? "pending"
                    : r.status === "blocked"
                      ? "unavailable"
                      : "failed"}
              </Badge>
            </Td>
            <Td className="whitespace-nowrap">
              {r.sent_at ? new Date(r.sent_at).toLocaleString() : "—"}
            </Td>
            <Td className="max-w-[220px] truncate">{r.error ?? "—"}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      {children}
    </label>
  );
}

function SettingRow({
  settingKey,
  value,
  onSave,
}: {
  settingKey: string;
  value: string;
  onSave: (v: string) => void;
}) {
  const [v, setV] = useState(value);
  const dirty = v !== value;
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-card/40 p-3">
      <span className="w-56 shrink-0 truncate text-sm text-muted-foreground">{settingKey}</span>
      <input
        className="flex-1 rounded-lg border border-border bg-card px-3 py-2 font-mono text-sm outline-none focus:border-ring"
        value={v}
        onChange={(e) => setV(e.target.value)}
      />
      <button
        onClick={() => onSave(v)}
        disabled={!dirty}
        className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40"
      >
        Save
      </button>
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
  icon,
  accent = false,
  warn = false,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  icon?: React.ReactNode;
  accent?: boolean;
  warn?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border p-4 ${
        warn
          ? "border-destructive/40 bg-destructive/10"
          : accent
            ? "border-primary/40 bg-primary/10"
            : "border-border bg-card"
      }`}
    >
      <div className="flex items-center justify-between">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
        {icon && <span className="text-muted-foreground">{icon}</span>}
      </div>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Badge({
  tone,
  children,
}: {
  tone: "ok" | "bad" | "warn" | "muted";
  children: React.ReactNode;
}) {
  const cls =
    tone === "ok"
      ? "bg-emerald-500/15 text-emerald-400"
      : tone === "bad"
        ? "bg-destructive/15 text-destructive"
        : tone === "warn"
          ? "bg-amber-500/15 text-amber-400"
          : "bg-muted text-muted-foreground";
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${cls}`}>
      {children}
    </span>
  );
}

function ActionButton({
  children,
  onClick,
  danger = false,
}: {
  children: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
        danger
          ? "border-destructive/40 text-destructive hover:bg-destructive/10"
          : "border-border hover:bg-accent"
      }`}
    >
      {children}
    </button>
  );
}

function Shell({
  children,
  tab,
  onTab,
  topBar,
}: {
  children: React.ReactNode;
  tab: Tab;
  onTab: (t: Tab) => void;
  topBar: React.ReactNode;
}) {
  const logout = async () => {
    await adminLogout();
    window.location.assign("/auth");
  };
  return (
    <div className="dark min-h-screen bg-background text-foreground">
      <div className="flex min-h-screen">
        <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r border-border bg-card/40 p-4 md:flex">
          <h1 className="mb-1 px-2 text-lg font-bold tracking-tight">LEXORA</h1>
          <p className="mb-6 px-2 text-xs uppercase tracking-widest text-muted-foreground">
            Admin
          </p>
          <nav className="flex flex-col gap-1">
            {TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => onTab(id)}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                  tab === id
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 flex-1 px-4 py-6 md:px-8">
          <div className="mb-6 flex items-center gap-2 overflow-x-auto md:hidden">
            {TABS.map(({ id, label }) => (
              <button
                key={id}
                onClick={() => onTab(id)}
                className={`whitespace-nowrap rounded-lg border border-border px-3 py-2 text-sm ${
                  tab === id ? "bg-primary text-primary-foreground" : "text-muted-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="mb-6 flex flex-wrap items-center gap-3">
            {topBar}
            <button onClick={() => void logout()} className="ml-auto rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground">Sign out</button>
          </div>
          {children}
        </main>
      </div>
    </div>
  );
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card/20">
      <table className="w-full text-left text-sm">
        <thead className="bg-card text-xs uppercase tracking-wide text-muted-foreground">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="px-3 py-2.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Td({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <td className={`px-3 py-2.5 ${className}`}>{children}</td>;
}
