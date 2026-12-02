import { createFileRoute } from "@tanstack/react-router";
import { authenticateMiniApp } from "@/lib/nexora/miniapp-auth.server";
import { claimMiniAppBonus } from "@/lib/nexora/miniapp-finance.server";

export const Route = createFileRoute("/api/miniapp/claim-bonus")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let input: { initData?: unknown };
        try { input = await request.json() as typeof input; }
        catch { return Response.json({ error: "Invalid request." }, { status: 400 }); }
        const auth = await authenticateMiniApp(typeof input.initData === "string" ? input.initData : "");
        if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });
        try {
          const result = await claimMiniAppBonus(auth.user.id);
          if (!result.claimed) return Response.json({ ...result, error: "Your welcome bonus has already been claimed." }, { status: 409 });
          return Response.json({ ok: true, ...result });
        } catch (error) {
          console.error("Mini App bonus claim failed", error);
          return Response.json({ error: error instanceof Error ? error.message : "Could not claim your bonus." }, { status: 500 });
        }
      },
    },
  },
});
