const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

export function formatCurrency(amountInCents: number): string {
  return currencyFormatter.format(amountInCents / 100);
}
