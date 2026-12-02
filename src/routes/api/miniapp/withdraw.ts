import { createFileRoute } from "@tanstack/react-router";
import { authenticateMiniApp } from "@/lib/nexora/miniapp-auth.server";
import { miniAppWithdrawal } from "@/lib/nexora/miniapp-finance.server";

export const Route = createFileRoute("/api/miniapp/withdraw")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let input: { initData?: unknown; action?: unknown; address?: unknown; withdrawalId?: unknown };
        try { input = await request.json() as typeof input; }
        catch { return Response.json({ error: "Invalid request." }, { status: 400 }); }
        const auth = await authenticateMiniApp(typeof input.initData === "string" ? input.initData : "");
        if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });
        try {
          const result = await miniAppWithdrawal(auth.user.id, {
            action: typeof input.action === "string" ? input.action : "create",
            ...(typeof input.address === "string" ? { address: input.address } : {}),
            ...(typeof input.withdrawalId === "string" ? { withdrawalId: input.withdrawalId } : {}),
          });
          return Response.json({ ok: true, ...result });
        } catch (error) {
          return Response.json({ error: error instanceof Error ? error.message : "Could not process the withdrawal." }, { status: 400 });
        }
      },
    },
  },
});
