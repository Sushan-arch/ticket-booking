import { useCallback, useEffect, useMemo, useState } from "react";
import { TicketTierCard } from "./components/TicketTierCard";
import { bookingApi } from "./services/bookingApi";
import type { BookingRequestItem, TicketAvailability, TicketTier } from "./services/bookingApi";
import { formatCurrency } from "./utils/formatCurrency";

type Notice = { kind: "success" | "error" | "pending"; message: string } | null;
type SelectedQuantities = Record<TicketTier, number>;
type BookingAttempt = {
  items: BookingRequestItem[];
  bookingRequestKey: string;
  simulatePaymentFailure: boolean;
};

const tierOrder: TicketTier[] = ["VIP", "FRONT_ROW", "GA"];
const emptySelection: SelectedQuantities = { VIP: 0, FRONT_ROW: 0, GA: 0 };

export default function App() {
  const [ticketAvailability, setTicketAvailability] = useState<TicketAvailability[]>([]);
  const [selectedQuantities, setSelectedQuantities] = useState<SelectedQuantities>(emptySelection);
  const [isBooking, setIsBooking] = useState(false);
  const [simulatePaymentFailure, setSimulatePaymentFailure] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [bookingRequestKey, setBookingRequestKey] = useState(() => crypto.randomUUID());
  const [retryAttempt, setRetryAttempt] = useState<BookingAttempt | null>(null);

  const refreshAvailability = useCallback(async () => {
    try {
      const availability = await bookingApi.getAvailability();
      setTicketAvailability(
        tierOrder
          .map((tier) => availability.find((ticket) => ticket.tier === tier))
          .filter((ticket): ticket is TicketAvailability => ticket !== undefined),
      );
    } catch {
      setNotice({ kind: "error", message: "Ticket availability is temporarily unavailable. Please try again." });
    }
  }, []);

  useEffect(() => {
    void refreshAvailability();
    const refreshInterval = window.setInterval(() => void refreshAvailability(), 5_000);
    return () => window.clearInterval(refreshInterval);
  }, [refreshAvailability]);

  const selectedTicketCount = Object.values(selectedQuantities).reduce<number>((total, quantity) => total + quantity, 0);
  const orderTotalCents = useMemo(
    () => ticketAvailability.reduce(
      (total, ticket) => total + ticket.priceCents * selectedQuantities[ticket.tier],
      0,
    ),
    [ticketAvailability, selectedQuantities],
  );

  function updateQuantity(tier: TicketTier, quantity: number) {
    setSelectedQuantities((current) => ({ ...current, [tier]: quantity }));
  }

  async function checkPendingBooking(bookingId: string): Promise<void> {
    // A retry can encounter the original request while its payment simulation is still running.
    // Keep the same idempotency key until the original booking reaches a final state.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await new Promise<void>((resolve) => window.setTimeout(() => resolve(), 500));
      const booking = await bookingApi.getBooking(bookingId);
      if (booking.status === "CONFIRMED") {
        setNotice({ kind: "success", message: `Booking confirmed. Reference ${bookingId.slice(0, 8)}.` });
        setSelectedQuantities(emptySelection);
        setRetryAttempt(null);
        setBookingRequestKey(crypto.randomUUID());
        return;
      }
      if (booking.status === "FAILED") {
        setNotice({ kind: "error", message: "This booking could not be completed. Please start a new booking." });
        setRetryAttempt(null);
        setBookingRequestKey(crypto.randomUUID());
        return;
      }
    }
    setNotice({ kind: "pending", message: `Your booking is still processing. Reference ${bookingId.slice(0, 8)}. Check again shortly.` });
  }

  async function submitBooking() {
    if ((!retryAttempt && selectedTicketCount === 0) || isBooking) return;

    setIsBooking(true);
    setNotice(null);
    const attempt: BookingAttempt = retryAttempt ?? {
      items: tierOrder
        .filter((tier) => selectedQuantities[tier] > 0)
        .map((tier) => ({ tier, quantity: selectedQuantities[tier] })),
      bookingRequestKey,
      simulatePaymentFailure,
    };

    try {
      const result = await bookingApi.createBooking(
        attempt.items,
        attempt.bookingRequestKey,
        attempt.simulatePaymentFailure,
      );
      if (result.status === "CONFIRMED") {
        setNotice({
          kind: "success",
          message: `Booked ${selectedTicketCount} ticket${selectedTicketCount === 1 ? "" : "s"} for ${formatCurrency(result.totalCents ?? orderTotalCents)}. Confirmation ${result.bookingId.slice(0, 8)}.`,
        });
        setSelectedQuantities(emptySelection);
        setRetryAttempt(null);
        setBookingRequestKey(crypto.randomUUID());
      } else if (result.status === "PENDING") {
        setRetryAttempt(attempt);
        setNotice({ kind: "pending", message: "Your booking is still processing. Checking its status…" });
        await checkPendingBooking(result.bookingId);
      } else if (result.status === "FAILED") {
        setNotice({ kind: "error", message: result.message ?? "The booking could not be completed." });
        setRetryAttempt(null);
        setBookingRequestKey(crypto.randomUUID());
      } else {
        // A validation or inventory conflict is a definite response; no booking was created.
        setRetryAttempt(null);
        if (result.code === "IDEMPOTENCY_KEY_REUSED") {
          setBookingRequestKey(crypto.randomUUID());
        }
        setNotice({ kind: "error", message: result.message ?? "The booking could not be completed." });
      }
    } catch (error) {
      // Keep the exact payload and key. A retry must not accidentally become a new booking.
      setRetryAttempt(attempt);
      setNotice({
        kind: "error",
        message: error instanceof Error ? `${error.message} Retry the same request safely.` : "The booking could not be completed. Please retry.",
      });
    } finally {
      setIsBooking(false);
      void refreshAvailability();
    }
  }

  return (
    <main>
      <header>
        <p className="eyebrow">ONE NIGHT · LIVE MUSIC</p>
        <h1>Midnight Orchestra, live</h1>
        <p>Choose your ticket type. All prices are shown in USD.</p>
      </header>

      <section className="tiers" aria-label="Available ticket tiers">
        {ticketAvailability.map((ticket) => (
          <TicketTierCard
            key={ticket.tier}
            ticket={ticket}
            quantity={selectedQuantities[ticket.tier]}
            disabled={isBooking || retryAttempt !== null}
            onQuantityChange={updateQuantity}
          />
        ))}
      </section>

      <footer>
        <label className="demo">
          <input
            type="checkbox"
            checked={simulatePaymentFailure}
            onChange={(event) => setSimulatePaymentFailure(event.target.checked)}
            disabled={isBooking || retryAttempt !== null}
          />
          Demo: simulate payment failure
        </label>
        <button
          className="book"
          type="button"
          disabled={(!retryAttempt && selectedTicketCount === 0) || isBooking}
          onClick={() => void submitBooking()}
        >
          {isBooking
            ? "Booking…"
            : retryAttempt
              ? "Retry booking"
              : selectedTicketCount
                ? `Book ${selectedTicketCount} for ${formatCurrency(orderTotalCents)}`
                : "Select tickets"}
        </button>
      </footer>

      {notice && <div role="status" aria-live="polite" className={`notice ${notice.kind}`}>{notice.message}</div>}
    </main>
  );
}
