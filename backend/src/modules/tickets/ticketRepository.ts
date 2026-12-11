import { database } from "../../database/pool";
import type { TicketTier } from "../../config/ticketTiers";

export type TicketAvailability = {
  tier: TicketTier;
  priceCents: number;
  available: number;
  total: number;
};

export class TicketRepository {
  async getAvailability(): Promise<TicketAvailability[]> {
    const result = await database.query(`
      SELECT tier,
             min(price_cents)::int AS price_cents,
             count(*) FILTER (
               WHERE status = 'AVAILABLE'
                  OR (status = 'HELD' AND hold_expires_at <= clock_timestamp())
             )::int AS available,
             count(*)::int AS total
      FROM tickets
      GROUP BY tier
      ORDER BY CASE tier WHEN 'VIP' THEN 1 WHEN 'FRONT_ROW' THEN 2 ELSE 3 END
    `);

    return result.rows.map((row) => ({
      tier: row.tier as TicketTier,
      priceCents: row.price_cents,
      available: row.available,
      total: row.total,
    }));
  }
}
