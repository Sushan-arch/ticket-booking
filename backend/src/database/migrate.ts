import { database } from "./pool";
import type { Pool } from "pg";
import { TICKET_TIERS } from "../config/ticketTiers";

/** Creates the small assignment schema and seeds the initial concert inventory once. */
export async function initializeDatabase(pool: Pool = database): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(`
      CREATE TABLE IF NOT EXISTS bookings (
        id UUID PRIMARY KEY,
        idempotency_key VARCHAR(120) NOT NULL UNIQUE,
        request_hash CHAR(64) NOT NULL,
        user_id VARCHAR(120) NOT NULL,
        status VARCHAR(20) NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'FAILED')),
        total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
        items JSONB NOT NULL,
        failure_reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS tickets (
        id BIGSERIAL PRIMARY KEY,
        tier VARCHAR(30) NOT NULL CHECK (tier IN ('VIP', 'FRONT_ROW', 'GA')),
        price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
        status VARCHAR(20) NOT NULL DEFAULT 'AVAILABLE'
          CHECK (status IN ('AVAILABLE', 'HELD', 'SOLD')),
        booking_id UUID REFERENCES bookings(id),
        hold_expires_at TIMESTAMPTZ,
        CHECK (
          (status = 'AVAILABLE' AND booking_id IS NULL AND hold_expires_at IS NULL)
          OR (status = 'HELD' AND booking_id IS NOT NULL AND hold_expires_at IS NOT NULL)
          OR (status = 'SOLD' AND booking_id IS NOT NULL AND hold_expires_at IS NULL)
        )
      );

      CREATE INDEX IF NOT EXISTS tickets_tier_status_id_idx
        ON tickets (tier, status, id);
      CREATE INDEX IF NOT EXISTS tickets_expired_holds_idx
        ON tickets (hold_expires_at) WHERE status = 'HELD';
      CREATE INDEX IF NOT EXISTS tickets_booking_id_idx
        ON tickets (booking_id) WHERE booking_id IS NOT NULL;
    `);

    const inventoryResult = await client.query("SELECT count(*)::int AS count FROM tickets");
    if (inventoryResult.rows[0].count === 0) {
      for (const [tier, details] of Object.entries(TICKET_TIERS)) {
        await client.query(
          `INSERT INTO tickets (tier, price_cents)
           SELECT $1, $2 FROM generate_series(1, $3)`,
          [tier, details.priceCents, details.quantity],
        );
      }
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
