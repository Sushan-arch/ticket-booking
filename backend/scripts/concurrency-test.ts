import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { initializeDatabase } from "../src/database/migrate";
import { TICKET_TIERS, type TicketTier } from "../src/config/ticketTiers";

type BookingResponse = {
  status?: "CONFIRMED" | "PENDING" | "FAILED";
  bookingId?: string;
  ticketIds?: number[];
  code?: string;
  message?: string;
};

type BookingRequestItem = { tier: TicketTier; quantity: number };

const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? "postgres://app:app@localhost:5432/tickets_test";
const testApiPort = Number(process.env.TEST_API_PORT ?? 4100);
const testApiUrl = `http://127.0.0.1:${testApiPort}`;

if (!new URL(testDatabaseUrl).pathname.endsWith("_test")) {
  throw new Error("The concurrency test only runs against a database whose name ends in _test.");
}

const testDatabase = new Pool({ connectionString: testDatabaseUrl, max: 5 });
let testServer: ChildProcess | undefined;

async function waitForApi(): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (testServer?.exitCode !== null && testServer?.exitCode !== undefined) {
      throw new Error(`Test API exited with code ${testServer.exitCode}.`);
    }

    try {
      const response = await fetch(`${testApiUrl}/api/health`);
      if (response.ok) return;
    } catch {
      // The API may still be starting or waiting for PostgreSQL.
    }

    await delay(500);
  }

  throw new Error("The test API did not become ready in time.");
}

async function resetInventory(inventory: Partial<Record<TicketTier, number>>): Promise<void> {
  await testDatabase.query("TRUNCATE tickets, bookings RESTART IDENTITY CASCADE");

  for (const [tier, details] of Object.entries(TICKET_TIERS) as Array<[TicketTier, (typeof TICKET_TIERS)[TicketTier]]>) {
    const quantity = inventory[tier] ?? 0;
    if (quantity === 0) continue;

    await testDatabase.query(
      "INSERT INTO tickets (tier, price_cents) SELECT $1, $2 FROM generate_series(1, $3)",
      [tier, details.priceCents, quantity],
    );
  }
}

async function createBooking(
  bookingRequestKey: string,
  items: BookingRequestItem[],
  simulatePaymentFailure = false,
): Promise<{ statusCode: number; body: BookingResponse }> {
  const response = await fetch(`${testApiUrl}/api/bookings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": bookingRequestKey,
      "X-User-Id": "concurrency-test-user",
    },
    body: JSON.stringify({ items, simulatePaymentFailure }),
  });

  return {
    statusCode: response.status,
    body: await response.json() as BookingResponse,
  };
}

async function testAvailabilityAndValidation(): Promise<void> {
  await resetInventory({ VIP: 1, FRONT_ROW: 2, GA: 3 });

  const availabilityResponse = await fetch(`${testApiUrl}/api/availability`);
  const availability = await availabilityResponse.json() as Array<{
    tier: TicketTier;
    priceCents: number;
    available: number;
    total: number;
  }>;
  const expectedTiers: Array<[TicketTier, number, number]> = [
    ["VIP", 10_000, 1],
    ["FRONT_ROW", 5_000, 2],
    ["GA", 1_000, 3],
  ];

  if (
    !availabilityResponse.ok ||
    availability.length !== expectedTiers.length ||
    expectedTiers.some(([tier, priceCents, available]) => {
      const actual = availability.find((item) => item.tier === tier);
      return !actual || actual.priceCents !== priceCents || actual.available !== available || actual.total !== available;
    })
  ) {
    throw new Error("Availability test failed. The API did not return the expected ticket tiers and prices.");
  }

  const invalidRequest = await fetch(`${testApiUrl}/api/bookings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "invalid-quantity-test",
      "X-User-Id": "validation-test-user",
    },
    body: JSON.stringify({ items: [{ tier: "VIP", quantity: 0 }] }),
  });
  const invalidBody = await invalidRequest.json() as BookingResponse;
  const bookingCount = await testDatabase.query("SELECT count(*)::int AS count FROM bookings");

  if (
    invalidRequest.status !== 400 ||
    invalidBody.code !== "VALIDATION_ERROR" ||
    bookingCount.rows[0].count !== 0
  ) {
    throw new Error("Validation test failed. An invalid quantity was not rejected before booking.");
  }

  const missingKeyRequest = await fetch(`${testApiUrl}/api/bookings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items: [{ tier: "VIP", quantity: 1 }] }),
  });
  if (missingKeyRequest.status !== 400) {
    throw new Error("Validation test failed. A booking without an Idempotency-Key was accepted.");
  }

  console.log("PASS: availability returns all ticket tiers and prices; invalid quantities and missing request keys are rejected.");
}

async function testDuplicateTierEntries(): Promise<void> {
  await resetInventory({ VIP: 2 });

  const result = await createBooking("duplicate-tier-entry-test", [
    { tier: "VIP", quantity: 1 },
    { tier: "VIP", quantity: 1 },
  ]);

  if (
    result.statusCode !== 201 ||
    result.body.status !== "CONFIRMED" ||
    result.body.ticketIds?.length !== 2
  ) {
    throw new Error("Duplicate-tier test failed. Repeated entries for one tier were not combined correctly.");
  }

  console.log("PASS: repeated entries for the same ticket tier are combined into one booking.");
}

async function testConcurrentInventory(): Promise<void> {
  await resetInventory({ VIP: 100 });

  const requestCount = 300;
  const results = await Promise.all(Array.from({ length: requestCount }, (_, index) =>
    createBooking(`concurrency-test-${index}-${Date.now()}`, [{ tier: "VIP", quantity: 1 }]),
  ));

  const confirmedBookings = results.filter((result) => result.body.status === "CONFIRMED");
  const rejectedBookings = results.filter((result) => result.body.status !== "CONFIRMED");
  const assignedTicketIds = confirmedBookings.flatMap((result) => result.body.ticketIds ?? []);
  const uniqueTicketIds = new Set(assignedTicketIds);
  const remainingTickets = await testDatabase.query(
    "SELECT count(*)::int AS available FROM tickets WHERE tier = 'VIP' AND status = 'AVAILABLE'",
  );

  if (
    confirmedBookings.length !== 100 ||
    confirmedBookings.some((result) => result.statusCode !== 201) ||
    rejectedBookings.length !== 200 ||
    rejectedBookings.some((result) => result.statusCode !== 409 || result.body.code !== "INSUFFICIENT_INVENTORY") ||
    assignedTicketIds.length !== uniqueTicketIds.size ||
    remainingTickets.rows[0].available !== 0
  ) {
    throw new Error("Concurrent inventory test failed. Check the request results and ticket allocation.");
  }

  console.log("PASS: 300 concurrent buyers competed for 100 VIP tickets; exactly 100 bookings succeeded with unique ticket IDs.");
}

async function testMultiTierRollback(): Promise<void> {
  await resetInventory({ VIP: 1, GA: 1 });

  const result = await createBooking("multi-tier-rollback-test", [
    { tier: "VIP", quantity: 1 },
    { tier: "GA", quantity: 2 },
  ]);
  const inventory = await testDatabase.query(
    `SELECT tier, count(*) FILTER (WHERE status = 'AVAILABLE')::int AS available
     FROM tickets GROUP BY tier`,
  );
  const availableByTier = new Map(inventory.rows.map((row) => [row.tier, row.available]));

  if (
    result.statusCode !== 409 ||
    result.body.code !== "INSUFFICIENT_INVENTORY" ||
    availableByTier.get("VIP") !== 1 ||
    availableByTier.get("GA") !== 1
  ) {
    throw new Error("Multi-tier rollback test failed. A partial reservation may have been left behind.");
  }

  console.log("PASS: a multi-tier booking rolls back all inventory when any requested tier is short.");
}

async function testPaymentFailureReleasesTickets(): Promise<void> {
  await resetInventory({ VIP: 1 });

  const result = await createBooking(
    "payment-failure-test",
    [{ tier: "VIP", quantity: 1 }],
    true,
  );
  const inventory = await testDatabase.query(
    "SELECT status FROM tickets WHERE tier = 'VIP'",
  );

  if (
    result.statusCode !== 402 ||
    result.body.status !== "FAILED" ||
    result.body.code !== "PAYMENT_FAILED" ||
    inventory.rows.length !== 1 ||
    inventory.rows[0].status !== "AVAILABLE"
  ) {
    throw new Error("Payment failure test failed. The ticket was not released correctly.");
  }

  console.log("PASS: a simulated payment failure marks the booking failed and releases its ticket.");
}

async function testBookingRequestRetries(): Promise<void> {
  await resetInventory({ VIP: 1, GA: 1 });

  const bookingRequestKey = "same-request-idempotency-test";
  const [firstAttempt, retryAttempt] = await Promise.all([
    createBooking(bookingRequestKey, [{ tier: "VIP", quantity: 1 }]),
    createBooking(bookingRequestKey, [{ tier: "VIP", quantity: 1 }]),
  ]);

  if (
    !firstAttempt.body.bookingId ||
    firstAttempt.body.bookingId !== retryAttempt.body.bookingId ||
    ![201, 202].includes(firstAttempt.statusCode) ||
    ![201, 202].includes(retryAttempt.statusCode)
  ) {
    throw new Error("Booking retry test failed. Concurrent retries did not resolve to the same booking.");
  }

  const keyReuse = await createBooking(bookingRequestKey, [{ tier: "GA", quantity: 1 }]);
  const bookingCount = await testDatabase.query("SELECT count(*)::int AS count FROM bookings");
  const soldTicketCount = await testDatabase.query(
    "SELECT count(*)::int AS count FROM tickets WHERE status = 'SOLD'",
  );

  if (
    keyReuse.statusCode !== 409 ||
    keyReuse.body.code !== "IDEMPOTENCY_KEY_REUSED" ||
    bookingCount.rows[0].count !== 1 ||
    soldTicketCount.rows[0].count !== 1
  ) {
    throw new Error("Booking retry test failed. Reusing a key created a second booking or was not rejected.");
  }

  console.log("PASS: concurrent retries return the same booking, and a reused key with a different payload is rejected.");
}

async function main(): Promise<void> {
  try {
    await initializeDatabase(testDatabase);

    testServer = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
      cwd: process.cwd(),
      stdio: "inherit",
      env: {
        ...process.env,
        NODE_ENV: "test",
        DATABASE_URL: testDatabaseUrl,
        PORT: String(testApiPort),
        FRONTEND_ORIGIN: testApiUrl,
      },
    });

    await waitForApi();
    await testAvailabilityAndValidation();
    await testDuplicateTierEntries();
    await testConcurrentInventory();
    await testMultiTierRollback();
    await testPaymentFailureReleasesTickets();
    await testBookingRequestRetries();
    console.log("All booking integration checks passed.");
  } finally {
    const runningServer = testServer;
    if (runningServer && runningServer.exitCode === null && runningServer.signalCode === null) {
      runningServer.kill("SIGTERM");
      await new Promise<void>((resolve) => runningServer.once("exit", () => resolve()));
    }
    await testDatabase.end();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
