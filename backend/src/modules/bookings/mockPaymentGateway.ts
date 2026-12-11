/** A local payment stand-in. No real payment provider or external network call is used. */
export class MockPaymentGateway {
  async charge(_amountCents: number, shouldFail: boolean): Promise<boolean> {
    // Keep the delay small but non-zero so the hold lifecycle can be exercised locally.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return !shouldFail;
  }
}
