import type { TicketTier } from "../../config/ticketTiers";

export type BookingItem = { tier: TicketTier; quantity: number };
export type CreateBookingInput = {
  userId: string;
  bookingRequestKey: string;
  items: BookingItem[];
  simulatePaymentFailure: boolean;
};

export type CreateBookingResult =
  | { status: "CONFIRMED"; bookingId: string; totalCents: number; ticketIds: number[]; replayed?: boolean }
  | { status: "PENDING"; bookingId: string; message: string; replayed?: boolean }
  | { status: "FAILED"; bookingId: string; code: string; message: string; replayed?: boolean };

export type BookingDetails = {
  bookingId: string;
  status: "PENDING" | "CONFIRMED" | "FAILED";
  totalCents: number;
  items: BookingItem[];
  failureReason: string | null;
  createdAt: string;
};
