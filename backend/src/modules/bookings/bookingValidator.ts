import { isTicketTier, TICKET_TIERS, TICKET_TIER_ORDER } from "../../config/ticketTiers";
import { ValidationError } from "../../common/errors/AppError";
import type { BookingItem } from "./bookingTypes";

export function validateBookingItems(value: unknown): BookingItem[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError("Select at least one ticket tier.");
  }

  const ticketCountByTier = new Map<string, number>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError("Each booking item must contain a ticket tier and quantity.");
    }

    const bookingItem = item as Record<string, unknown>;
    if (!isTicketTier(bookingItem.tier)) {
      throw new ValidationError("One or more selected ticket tiers are invalid.");
    }
    if (!Number.isSafeInteger(bookingItem.quantity) || (bookingItem.quantity as number) < 1) {
      throw new ValidationError("Ticket quantities must be positive whole numbers.");
    }

    const combinedTicketCount = (ticketCountByTier.get(bookingItem.tier) ?? 0) + (bookingItem.quantity as number);
    if (!Number.isSafeInteger(combinedTicketCount)) {
      throw new ValidationError("The requested ticket quantity is too large.");
    }
    ticketCountByTier.set(bookingItem.tier, combinedTicketCount);
  }

  // Normalize duplicate tier entries and always acquire inventory locks in the same order.
  return TICKET_TIER_ORDER
    .filter((tier) => ticketCountByTier.has(tier))
    .map((tier) => ({ tier, quantity: ticketCountByTier.get(tier)! }));
}

export function validateBookingRequestKey(value: string | undefined): string {
  if (!value || value.length < 8 || value.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw new ValidationError("Provide an Idempotency-Key between 8 and 120 valid characters.");
  }
  return value;
}
