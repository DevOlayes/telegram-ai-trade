import { createFileRoute } from "@tanstack/react-router";
import { verifyAdminRequest } from "@/lib/nexora/admin-auth-verify.server";
import { db } from "@/lib/nexora/core.server";

type ImportedContact = {
  telegram_id?: unknown;
  username?: unknown;
  first_name?: unknown;
};

export const Route = createFileRoute("/api/admin/import-subscribers")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await verifyAdminRequest())) {
          return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
        }

        let input: { contacts?: unknown };
        try {
          input = await request.json() as { contacts?: unknown };
        } catch {
          return Response.json({ error: "Invalid import payload." }, { status: 400 });
        }

        if (!Array.isArray(input.contacts) || input.contacts.length < 1 || input.contacts.length > 5000) {
          return Response.json({ error: "Import must contain between 1 and 5,000 contacts." }, { status: 400 });
        }

        const unique = new Map<number, { telegram_id: number; username: string | null; first_name: string | null }>();
        let invalid = 0;
        for (const item of input.contacts as ImportedContact[]) {
          if (!item || typeof item !== "object") { invalid++; continue; }
          const rawTelegramId = String(item.telegram_id ?? "").trim();
          const telegramId = Number(rawTelegramId);
          if (!/^\d+$/.test(rawTelegramId) || !Number.isSafeInteger(telegramId) || telegramId <= 0) {
            invalid++;
            continue;
          }
          if (unique.has(telegramId)) continue;
          const username = typeof item.username === "string" ? item.username.trim().replace(/^@/, "").slice(0, 64) : "";
          const firstName = typeof item.first_name === "string" ? item.first_name.trim().slice(0, 128) : "";
          unique.set(telegramId, {
            telegram_id: telegramId,
            username: username || null,
            first_name: firstName || null,
          });
        }

        if (!unique.size) return Response.json({ error: "No valid Telegram IDs were supplied." }, { status: 400 });

        try {
          const contacts = [...unique.values()];
          const existing = new Set<number>();
          for (let i = 0; i < contacts.length; i += 25) {
            const ids = contacts.slice(i, i + 25).map((contact) => contact.telegram_id);
            const { data, error } = await db().from("users").select("telegram_id").in("telegram_id", ids);
            if (error) throw new Error(error.message ?? "Could not check existing Telegram contacts.");
            for (const row of data ?? []) existing.add(Number(row.telegram_id));
          }

          const toInsert = contacts.filter((contact) => !existing.has(contact.telegram_id));
          let imported = 0;
          for (let i = 0; i < toInsert.length; i += 10) {
            const rows = toInsert.slice(i, i + 10).map((contact) => ({
              telegram_id: contact.telegram_id,
              username: contact.username,
              first_name: contact.first_name,
              referral_code: "IMP" + crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase(),
              referral_source: "csv_import",
              status: "active",
              bonus_amount: 0,
              bonus_claimed: 1,
            }));
            const { error } = await db().from("users").insert(rows);
            if (error) throw new Error(`Could not save imported Telegram contacts (batch ${Math.floor(i / 10) + 1}): ${error.message ?? "D1 insert failed"}`);
            imported += rows.length;
          }

          return Response.json({
            received: input.contacts.length,
            imported,
            alreadyExisting: contacts.length - toInsert.length,
            invalid,
          }, { headers: { "Cache-Control": "no-store" } });
        } catch (error) {
          console.error("Telegram subscriber import failed", error);
          return Response.json({
            error: error instanceof Error ? error.message : "Could not import Telegram subscribers.",
            partialImportMayHaveCompleted: true,
          }, { status: 500, headers: { "Cache-Control": "no-store" } });
        }
      },
    },
  },
});
