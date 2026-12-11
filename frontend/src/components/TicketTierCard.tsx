import type { TicketAvailability, TicketTier } from "../services/bookingApi";
import { formatCurrency } from "../utils/formatCurrency";

const tierLabels: Record<TicketTier, string> = {
  VIP: "VIP",
  FRONT_ROW: "Front Row",
  GA: "General Admission",
};

type TicketTierCardProps = {
  ticket: TicketAvailability;
  quantity: number;
  disabled: boolean;
  onQuantityChange: (tier: TicketTier, quantity: number) => void;
};

export function TicketTierCard({ ticket, quantity, disabled, onQuantityChange }: TicketTierCardProps) {
  const isSoldOut = ticket.available === 0;
  const quantityLimit = ticket.available;

  return (
    <article className={`tier ${isSoldOut ? "soldout" : ""}`}>
      <div>
        <h2>{tierLabels[ticket.tier]}</h2>
        <p className="price">{formatCurrency(ticket.priceCents)} each</p>
        <p className="left">{isSoldOut ? "Sold out" : `${ticket.available} of ${ticket.total} left`}</p>
      </div>
      <div className="stepper" role="group" aria-label={`${tierLabels[ticket.tier]} quantity`}>
        <button
          type="button"
          disabled={quantity === 0 || disabled}
          onClick={() => onQuantityChange(ticket.tier, quantity - 1)}
          aria-label={`Remove one ${tierLabels[ticket.tier]} ticket`}
        >−</button>
        <output aria-live="polite">{quantity}</output>
        <button
          type="button"
          disabled={isSoldOut || quantity >= quantityLimit || disabled}
          onClick={() => onQuantityChange(ticket.tier, quantity + 1)}
          aria-label={`Add one ${tierLabels[ticket.tier]} ticket`}
        >+</button>
      </div>
    </article>
  );
}
