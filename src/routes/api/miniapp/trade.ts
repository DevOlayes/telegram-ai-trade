import { createFileRoute } from "@tanstack/react-router";
import { authenticateMiniApp } from "@/lib/nexora/miniapp-auth.server";
import { miniAppTrade } from "@/lib/nexora/miniapp-trading.server";
export const Route = createFileRoute("/api/miniapp/trade")({
  server: { handlers: { POST: async ({ request }) => {
    let input: { initData?: unknown; action?: string; platform?: string; token?: string; amount?: number };
    try { input = await request.json() as typeof input; } catch { return Response.json({ error: "Invalid request." }, { status: 400 }); }
    const auth = await authenticateMiniApp(typeof input.initData === "string" ? input.initData : "");
    if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });
    try { return Response.json(await miniAppTrade(auth.user.id, input), { headers: { "Cache-Control": "no-store" } }); }
    catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Trading request failed." }, { status: 400 }); }
  } } },
});
