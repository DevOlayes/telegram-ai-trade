import { createFileRoute } from "@tanstack/react-router";
import { authenticateMiniApp } from "@/lib/nexora/miniapp-auth.server";
import { miniAppDeposit } from "@/lib/nexora/miniapp-finance.server";

export const Route = createFileRoute("/api/miniapp/deposit")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let input: { initData?: unknown; action?: unknown; amount?: unknown; depositId?: unknown };
        try { input = await request.json() as typeof input; }
        catch { return Response.json({ error: "Invalid request." }, { status: 400 }); }
        const auth = await authenticateMiniApp(typeof input.initData === "string" ? input.initData : "");
        if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });
        try {
          const result = await miniAppDeposit(auth.user.id, {
            action: typeof input.action === "string" ? input.action : "create",
            amount: Number(input.amount),
            ...(typeof input.depositId === "string" ? { depositId: input.depositId } : {}),
          });
          const deposit = result.deposit ? {
            id: result.deposit.id,
            amount: Number(result.deposit.amount),
            uniqueAmount: Number(result.deposit.unique_amount),
            walletAddress: result.deposit.wallet_address,
            status: result.deposit.status,
            createdAt: result.deposit.created_at,
          } : undefined;
          return Response.json({ ok: true, ...(deposit ? { deposit } : { cancelled: true }) });
        } catch (error) {
          return Response.json({ error: error instanceof Error ? error.message : "Could not process the deposit." }, { status: 400 });
        }
      },
    },
  },
});
