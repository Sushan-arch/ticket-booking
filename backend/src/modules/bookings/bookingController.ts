import type { Request, Response } from "express";
import { validateBookingRequestKey } from "./bookingValidator";
import { ValidationError } from "../../common/errors/AppError";
import { BookingService } from "./bookingService";

export class BookingController {
  constructor(private readonly bookingService: BookingService) {}

  async createBooking(request: Request, response: Response): Promise<void> {
    const bookingRequestKey = validateBookingRequestKey(request.header("Idempotency-Key"));
    const userId = request.header("X-User-Id")?.trim() || "demo-user";
    if (userId.length > 120) {
      response.status(400).json({ code: "VALIDATION_ERROR", message: "User identifier is too long." });
      return;
    }

    if (request.body?.simulatePaymentFailure !== undefined && typeof request.body.simulatePaymentFailure !== "boolean") {
      throw new ValidationError("simulatePaymentFailure must be a boolean.");
    }

    const result = await this.bookingService.createBooking({
      userId,
      bookingRequestKey,
      items: request.body?.items,
      simulatePaymentFailure: request.body?.simulatePaymentFailure === true,
    });

    const statusCode = result.status === "CONFIRMED" ? 201
      : result.status === "PENDING" ? 202
      : result.code === "PAYMENT_FAILED" || result.code === "HOLD_EXPIRED" || result.code === "BOOKING_FAILED" ? 402
      : 409;
    response.status(statusCode).json({ ok: result.status === "CONFIRMED", ...result });
  }

  async getBookingById(request: Request, response: Response): Promise<void> {
    const bookingId = request.params.id;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(bookingId)) {
      throw new ValidationError("A valid booking reference is required.");
    }
    response.json(await this.bookingService.getBooking(bookingId));
  }
}
