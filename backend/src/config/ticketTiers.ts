export const TICKET_TIERS = {
  VIP: { label: "VIP", priceCents: 10_000, quantity: 100 },
  FRONT_ROW: { label: "Front Row", priceCents: 5_000, quantity: 200 },
  GA: { label: "General Admission", priceCents: 1_000, quantity: 1_000 },
} as const;

export type TicketTier = keyof typeof TICKET_TIERS;
export const TICKET_TIER_ORDER = Object.keys(TICKET_TIERS) as TicketTier[];

export function isTicketTier(value: unknown): value is TicketTier {
  return typeof value === "string" && Object.hasOwn(TICKET_TIERS, value);
}
