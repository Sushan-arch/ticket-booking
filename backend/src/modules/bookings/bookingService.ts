import { createHash, randomUUID } from "node:crypto";
import { database } from "../../database/pool";
import { env } from "../../config/env";
import { TICKET_TIERS } from "../../config/ticketTiers";
import { ConflictError, NotFoundError } from "../../common/errors/AppError";
import { BookingRepository } from "./bookingRepository";
import { MockPaymentGateway } from "./mockPaymentGateway";
import { validateBookingItems } from "./bookingValidator";
import type { CreateBookingInput, CreateBookingResult } from "./bookingTypes";

export class BookingService {
  constructor(
    private readonly bookingRepository: BookingRepository,
    private readonly paymentSimulator: MockPaymentGateway,
  ) {}

  async createBooking(bookingRequest: Omit<CreateBookingInput, "items"> & { items: unknown }): Promise<CreateBookingResult> {
    const items = validateBookingItems(bookingRequest.items);
    const bookingDetails: CreateBookingInput = { ...bookingRequest, items };
    const bookingRequestHash = this.createBookingRequestHash(bookingDetails);
    const bookingId = randomUUID();
    const reservedTickets: Array<{ id: number; priceCents: number }> = [];
    let totalCents = 0;
    const client = await database.connect();

    try {
      await client.query("BEGIN");
      const bookingCreated = await this.bookingRepository.createPendingBooking(client, {
        id: bookingId,
        bookingRequestKey: bookingDetails.bookingRequestKey,
        requestHash: bookingRequestHash,
        userId: bookingDetails.userId,
        items,
      });

      if (!bookingCreated) {
        await client.query("ROLLBACK");
        return this.replayBooking(bookingDetails.bookingRequestKey, bookingRequestHash);
      }

      // Items are normalized into a fixed tier order before acquiring row locks.
      // This avoids transactions taking the same set of tier locks in opposite orders.
      for (const item of items) {
        const claimedTickets = await this.bookingRepository.holdTicketsForBooking(
          client,
          bookingId,
          item,
          env.holdDurationSeconds,
        );

        if (claimedTickets.length !== item.quantity) {
          throw new ConflictError(
            `There are not enough ${TICKET_TIERS[item.tier].label} tickets available. Please refresh and try again.`,
            "INSUFFICIENT_INVENTORY",
          );
        }
        reservedTickets.push(...claimedTickets);
      }

      // Calculate the amount from the exact ticket rows held in this transaction.
      totalCents = reservedTickets.reduce((total, ticket) => total + ticket.priceCents, 0);
      await this.bookingRepository.updateBookingTotal(client, bookingId, totalCents);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    // Payment is deliberately outside the reservation transaction so database locks
    // are not held while a payment provider is processing a request.
    const reservedTicketIds = reservedTickets.map((ticket) => ticket.id);
    const paymentWasSuccessful = await this.paymentSimulator.charge(totalCents, bookingDetails.simulatePaymentFailure);
    const bookingStatus = await this.bookingRepository.completeBookingAfterPayment(bookingId, reservedTicketIds.length, paymentWasSuccessful);

    if (bookingStatus === "CONFIRMED") {
      return { status: "CONFIRMED", bookingId, totalCents, ticketIds: reservedTicketIds };
    }

    return {
      status: "FAILED",
      bookingId,
      code: paymentWasSuccessful ? "HOLD_EXPIRED" : "PAYMENT_FAILED",
      message: paymentWasSuccessful
        ? "The ticket hold expired before confirmation. No booking was completed."
        : "Payment was declined. The tickets have been released.",
    };
  }

  async getBooking(bookingId: string) {
    await this.bookingRepository.expireBookingIfHoldHasExpired(bookingId);
    const booking = await this.bookingRepository.getBooking(bookingId);
    if (!booking) throw new NotFoundError("Booking was not found.");
    const ticketIds = booking.status === "CONFIRMED"
      ? await this.bookingRepository.getBookingTicketIds(bookingId)
      : [];
    return { ...booking, ticketIds };
  }

  private async replayBooking(bookingRequestKey: string, bookingRequestHash: string): Promise<CreateBookingResult> {
    const existingBooking = await this.bookingRepository.findByBookingRequestKey(bookingRequestKey);
    if (!existingBooking) {
      throw new ConflictError("The booking request could not be retrieved. Please retry with the same key.");
    }
    if (existingBooking.request_hash !== bookingRequestHash) {
      throw new ConflictError(
        "This Idempotency-Key has already been used for a different booking request.",
        "IDEMPOTENCY_KEY_REUSED",
      );
    }

    if (existingBooking.status === "PENDING") {
      await this.bookingRepository.expireBookingIfHoldHasExpired(existingBooking.id);
    }

    const currentBooking = await this.bookingRepository.findByBookingRequestKey(bookingRequestKey);
    if (!currentBooking) {
      throw new ConflictError("The booking request could not be retrieved. Please retry with the same key.");
    }

    if (currentBooking.status === "PENDING") {
      return {
        status: "PENDING",
        bookingId: currentBooking.id,
        message: "This booking is still being processed. Check its status shortly.",
        replayed: true,
      };
    }

    if (currentBooking.status === "FAILED") {
      return {
        status: "FAILED",
        bookingId: currentBooking.id,
        code: "BOOKING_FAILED",
        message: currentBooking.failure_reason ?? "This booking attempt was not completed.",
        replayed: true,
      };
    }

    const ticketIds = await this.bookingRepository.getBookingTicketIds(currentBooking.id);
    return {
      status: "CONFIRMED",
      bookingId: currentBooking.id,
      totalCents: currentBooking.total_cents,
      ticketIds,
      replayed: true,
    };
  }

  private createBookingRequestHash(bookingDetails: CreateBookingInput): string {
    const canonicalRequest = JSON.stringify({
      userId: bookingDetails.userId,
      items: bookingDetails.items,
      simulatePaymentFailure: bookingDetails.simulatePaymentFailure,
    });
    return createHash("sha256").update(canonicalRequest).digest("hex");
  }
}
