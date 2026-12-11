import { isTicketTier, TICKET_TIERS, TICKET_TIER_ORDER } from "../../config/ticketTiers";
import { ValidationError } from "../../common/errors/AppError";
import type { BookingItem } from "./bookingTypes";

export function validateBookingItems(value: unknown): BookingItem[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError("Select at least one ticket tier.");
  }

  const quantityByTier = new Map<string, number>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError("Each booking item must contain a ticket tier and quantity.");
    }

    const requestedItem = item as Record<string, unknown>;
    if (!isTicketTier(requestedItem.tier)) {
      throw new ValidationError("One or more selected ticket tiers are invalid.");
    }
    if (!Number.isSafeInteger(requestedItem.quantity) || (requestedItem.quantity as number) < 1) {
      throw new ValidationError("Ticket quantities must be positive whole numbers.");
    }

    const combinedQuantity = (quantityByTier.get(requestedItem.tier) ?? 0) + (requestedItem.quantity as number);
    if (!Number.isSafeInteger(combinedQuantity)) {
      throw new ValidationError("The requested ticket quantity is too large.");
    }
    quantityByTier.set(requestedItem.tier, combinedQuantity);
  }

  // Normalize duplicate tier entries and always acquire inventory locks in the same order.
  return TICKET_TIER_ORDER
    .filter((tier) => quantityByTier.has(tier))
    .map((tier) => ({ tier, quantity: quantityByTier.get(tier)! }));
}

export function validateIdempotencyKey(value: string | undefined): string {
  if (!value || value.length < 8 || value.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(value)) {
    throw new ValidationError("Provide an Idempotency-Key between 8 and 120 valid characters.");
  }
  return value;
}
