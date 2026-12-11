import type { PoolClient } from "pg";
import { database } from "../../database/pool";
import type { BookingItem, BookingDetails } from "./bookingTypes";

export class BookingRepository {
  async findByBookingRequestKey(bookingRequestKey: string) {
    const result = await database.query(
      `SELECT id, request_hash, status, total_cents, failure_reason
       FROM bookings WHERE idempotency_key = $1`,
      [bookingRequestKey],
    );
    return result.rows[0] ?? null;
  }

  async createPendingBooking(
    client: PoolClient,
    booking: { id: string; bookingRequestKey: string; requestHash: string; userId: string; items: BookingItem[] },
  ): Promise<boolean> {
    const result = await client.query(
      `INSERT INTO bookings (id, idempotency_key, request_hash, user_id, status, total_cents, items)
       VALUES ($1, $2, $3, $4, 'PENDING', 0, $5)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [booking.id, booking.bookingRequestKey, booking.requestHash, booking.userId, JSON.stringify(booking.items)],
    );
    return result.rowCount === 1;
  }

  async holdTicketsForBooking(
    client: PoolClient,
    bookingId: string,
    item: BookingItem,
    holdSeconds: number,
  ): Promise<Array<{ id: number; priceCents: number }>> {
    // SKIP LOCKED prevents two transactions from selecting the same ticket inventory row.
    const selected = await client.query(
      `SELECT id, price_cents FROM tickets
       WHERE tier = $1
         AND (status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at <= clock_timestamp()))
       ORDER BY id
       LIMIT $2
       FOR UPDATE SKIP LOCKED`,
      [item.tier, item.quantity],
    );

    const selectedTickets = selected.rows.map((row) => ({
      id: Number(row.id),
      priceCents: Number(row.price_cents),
    }));
    if (selectedTickets.length !== item.quantity) return selectedTickets;

    const selectedTicketIds = selectedTickets.map((ticket) => ticket.id);
    await client.query(
      `UPDATE tickets
       SET status = 'HELD', booking_id = $1,
           hold_expires_at = clock_timestamp() + make_interval(secs => $3::double precision)
       WHERE id = ANY($2::bigint[])`,
      [bookingId, selectedTicketIds, holdSeconds],
    );
    return selectedTickets;
  }

  async updateBookingTotal(client: PoolClient, bookingId: string, totalCents: number): Promise<void> {
    await client.query(
      "UPDATE bookings SET total_cents = $2, updated_at = now() WHERE id = $1",
      [bookingId, totalCents],
    );
  }

  async completeBookingAfterPayment(bookingId: string, expectedTicketCount: number, paymentWasSuccessful: boolean): Promise<"CONFIRMED" | "FAILED"> {
    const client = await database.connect();
    try {
      await client.query("BEGIN");

      // Lock the booking first. Expiry checks use the same lock order before touching tickets.
      const bookingResult = await client.query(
        "SELECT status FROM bookings WHERE id = $1 FOR UPDATE",
        [bookingId],
      );
      if (bookingResult.rows[0]?.status !== "PENDING") {
        await client.query("COMMIT");
        return bookingResult.rows[0]?.status === "CONFIRMED" ? "CONFIRMED" : "FAILED";
      }

      const heldTickets = await client.query(
        `SELECT id FROM tickets
         WHERE booking_id = $1 AND status = 'HELD'
         ORDER BY id
         FOR UPDATE`,
        [bookingId],
      );
      const allTicketsStillHeld = heldTickets.rowCount === expectedTicketCount;

      if (paymentWasSuccessful && allTicketsStillHeld) {
        // Check expiry in the same statement that changes HELD to SOLD.
        const soldTickets = await client.query(
          `UPDATE tickets SET status = 'SOLD', hold_expires_at = NULL
           WHERE booking_id = $1 AND status = 'HELD'
             AND hold_expires_at > statement_timestamp()
           RETURNING id`,
          [bookingId],
        );
        if (soldTickets.rowCount === expectedTicketCount) {
          await client.query(
            `UPDATE bookings SET status = 'CONFIRMED', updated_at = now() WHERE id = $1`,
            [bookingId],
          );
          await client.query("COMMIT");
          return "CONFIRMED";
        }
      }

      // This also reverses any partial HELD -> SOLD update if a hold expired mid-confirmation.
      await client.query(
        `UPDATE tickets
         SET status = 'AVAILABLE', booking_id = NULL, hold_expires_at = NULL
         WHERE booking_id = $1 AND status IN ('HELD', 'SOLD')`,
        [bookingId],
      );
      await client.query(
        `UPDATE bookings SET status = 'FAILED', failure_reason = $2, updated_at = now()
         WHERE id = $1`,
        [bookingId, paymentWasSuccessful ? "The ticket hold expired before confirmation." : "Payment was declined."],
      );
      await client.query("COMMIT");
      return "FAILED";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Resolve abandoned PENDING bookings when their hold has expired or been reclaimed. */
  async expireBookingIfHoldHasExpired(bookingId: string): Promise<"PENDING" | "CONFIRMED" | "FAILED"> {
    const client = await database.connect();
    try {
      await client.query("BEGIN");
      const bookingResult = await client.query(
        "SELECT status, items FROM bookings WHERE id = $1 FOR UPDATE",
        [bookingId],
      );
      const booking = bookingResult.rows[0];
      if (!booking) {
        await client.query("ROLLBACK");
        return "FAILED";
      }
      if (booking.status !== "PENDING") {
        await client.query("COMMIT");
        return booking.status;
      }

      const expectedTicketCount = (booking.items as BookingItem[])
        .reduce((total, item) => total + item.quantity, 0);
      const heldTickets = await client.query(
        `SELECT id, hold_expires_at > clock_timestamp() AS hold_is_active
         FROM tickets WHERE booking_id = $1 AND status = 'HELD'
         ORDER BY id
         FOR UPDATE`,
        [bookingId],
      );
      const holdIsComplete = heldTickets.rowCount === expectedTicketCount
        && heldTickets.rows.every((ticket) => ticket.hold_is_active === true);

      if (holdIsComplete) {
        await client.query("COMMIT");
        return "PENDING";
      }

      await client.query(
        `UPDATE tickets
         SET status = 'AVAILABLE', booking_id = NULL, hold_expires_at = NULL
         WHERE booking_id = $1 AND status = 'HELD'`,
        [bookingId],
      );
      await client.query(
        `UPDATE bookings SET status = 'FAILED', failure_reason = $2, updated_at = now()
         WHERE id = $1`,
        [bookingId, "The ticket hold expired before the booking was completed."],
      );
      await client.query("COMMIT");
      return "FAILED";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getBooking(bookingId: string): Promise<BookingDetails | null> {
    const result = await database.query(
      `SELECT id, status, total_cents, items, failure_reason, created_at
       FROM bookings WHERE id = $1`,
      [bookingId],
    );
    const booking = result.rows[0];
    if (!booking) return null;
    return {
      bookingId: booking.id,
      status: booking.status,
      totalCents: booking.total_cents,
      items: booking.items,
      failureReason: booking.failure_reason,
      createdAt: new Date(booking.created_at).toISOString(),
    };
  }

  async getBookingTicketIds(bookingId: string): Promise<number[]> {
    const result = await database.query(
      "SELECT id FROM tickets WHERE booking_id = $1 ORDER BY id",
      [bookingId],
    );
    return result.rows.map((row) => Number(row.id));
  }
}
