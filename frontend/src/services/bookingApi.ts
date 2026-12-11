export type TicketTier = "VIP" | "FRONT_ROW" | "GA";

export type TicketAvailability = {
  tier: TicketTier;
  priceCents: number;
  available: number;
  total: number;
};

export type BookingRequestItem = { tier: TicketTier; quantity: number };

export type BookingResponse =
  | {
      ok: boolean;
      status: "CONFIRMED";
      bookingId: string;
      totalCents?: number;
      ticketIds?: number[];
      replayed?: boolean;
    }
  | {
      ok: boolean;
      status: "PENDING";
      bookingId: string;
      message?: string;
      replayed?: boolean;
    }
  | {
      ok: boolean;
      status: "FAILED";
      bookingId: string;
      code?: string;
      message?: string;
      replayed?: boolean;
    }
  | {
      ok?: false;
      status?: undefined;
      code: string;
      message: string;
    };

async function readResponse<T>(response: Response): Promise<T> {
  const responseBody = await response.json().catch(() => null);
  if (!response.ok && response.status >= 500) {
    throw new Error("The server could not confirm the request. Retry using the same booking attempt.");
  }
  if (!response.ok && responseBody === null) {
    throw new Error("The server returned an unreadable response.");
  }
  return responseBody as T;
}

export const bookingApi = {
  async getAvailability(): Promise<TicketAvailability[]> {
    const response = await fetch("/api/availability");
    if (!response.ok) throw new Error("Ticket availability could not be loaded.");
    return response.json() as Promise<TicketAvailability[]>;
  },

  async createBooking(
    items: BookingRequestItem[],
    bookingRequestKey: string,
    simulatePaymentFailure: boolean,
  ): Promise<BookingResponse> {
    const response = await fetch("/api/bookings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": bookingRequestKey,
        "X-User-Id": "demo-user",
      },
      body: JSON.stringify({ items, simulatePaymentFailure }),
    });
    return readResponse<BookingResponse>(response);
  },

  async getBooking(bookingId: string): Promise<BookingResponse> {
    const response = await fetch(`/api/bookings/${bookingId}`);
    if (!response.ok) throw new Error("Booking status could not be checked.");
    const booking = await response.json();
    return { ...booking, ok: booking.status === "CONFIRMED" } as BookingResponse;
  },
};
