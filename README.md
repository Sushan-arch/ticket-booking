# Concert Ticket Booking

A small end-to-end ticket booking application built with React, TypeScript, Node.js, Express and PostgreSQL.

**Author:** Sushan Khatiwada

The application has three ticket tiers for one sample concert:

| Ticket type | Price | Initial inventory |
|---|---:|---:|
| VIP | $100 | 100 |
| Front Row | $50 | 200 |
| General Admission | $10 | 1,000 |

Users are mocked and all prices are displayed in USD. Payments are simulated; no payment provider is connected.

## Run the application with Docker

Docker Compose starts PostgreSQL, the API and the frontend. The database health check completes before the API starts.

```bash
docker compose up --build
```

Open <http://localhost:5173>. The API is available at <http://localhost:4000> and its health endpoint is <http://localhost:4000/api/health>.

To stop the application:

```bash
docker compose down
```

To remove the local database volume and start with a clean inventory:

```bash
docker compose down -v
docker compose up --build
```

The volume removal command deletes local booking data. Use it only when that is intended.

## Run locally without Dockerized application services

If you prefer to run the frontend and API directly on your machine, start PostgreSQL first. With the supplied Compose configuration, run `docker compose up -d db` to create both the application database and the isolated concurrency-test database. The default connection string is `postgres://app:app@localhost:5432/tickets`.

Backend terminal:

```bash
cd backend
cp .env.example .env
npm install
npm run dev
```

Frontend terminal:

```bash
cd frontend
npm install
npm run dev
```

The Vite development server proxies `/api` requests to `http://localhost:4000`.

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | `postgres://app:app@localhost:5432/tickets` | PostgreSQL connection string |
| `PORT` | `4000` | API port |
| `DATABASE_POOL_SIZE` | `10` | Maximum connections in the API pool |
| `HOLD_DURATION_SECONDS` | `120` | Duration of a ticket hold |
| `FRONTEND_ORIGIN` | `http://localhost:5173` | Allowed browser origin |
| `NODE_ENV` | `development` | Runtime environment |

The schema and sample inventory are initialized when the API starts. This keeps the assignment easy to run locally. In production, versioned schema migrations should run as a separate deployment step rather than from every application instance.

## Booking flow

A booking follows three steps:

1. **Reserve inventory.** The API validates the request and starts a short PostgreSQL transaction. It claims the requested tickets and creates a pending booking.
2. **Simulate payment.** The simulated payment step runs after the reservation transaction commits. No database locks are held while payment is being processed.
3. **Confirm or release.** A second transaction marks the held tickets as sold and the booking as confirmed. If payment fails or the hold expires, the remaining tickets held by that booking are released and the booking is marked failed.

The UI includes a payment-failure toggle so the release path can be tried without an external payment account.

## Preventing double booking

Inventory is represented by one database row per ticket inventory unit. Each ticket has one of three states: `AVAILABLE`, `HELD` or `SOLD`.

The reservation query selects candidate ticket inventory rows with `FOR UPDATE SKIP LOCKED`. PostgreSQL locks the selected rows until the reservation transaction commits. Another request cannot claim those same rows; it skips rows already locked by another transaction. The selected rows are then updated with the new booking ID and a hold expiry time in that same transaction.

The request can contain more than one tier. The service normalizes the requested tiers into a fixed order before locking rows. This keeps transactions that need multiple tiers from acquiring tier locks in opposite orders. If any tier cannot supply the full requested quantity, the transaction is rolled back, including any tickets already selected for the other tiers.

`SKIP LOCKED` favours throughput over waiting. During a busy on-sale, a request can receive an inventory conflict while another transaction briefly holds candidate rows, even if those tickets become available moments later. The client can refresh and submit a new attempt. The database remains the authority; the availability displayed in the browser is advisory.

The final confirmation also checks that every ticket is still held by the booking and that every hold is still active. The ticket updates and booking status change happen in one transaction. An expired hold cannot be confirmed after another buyer has reclaimed its tickets.

## Idempotency and retries

Every booking request must include an `Idempotency-Key` header. The key has a unique constraint in PostgreSQL. The service also stores a SHA-256 hash of the normalized request, mocked user ID and payment-simulation choice.

- Repeating the same key and same request returns the existing booking or its current pending state.
- Reusing a key with a different request returns `409 IDEMPOTENCY_KEY_REUSED`.
- A pending booking can be checked with `GET /api/bookings/:id`.
- A failed attempt is not silently started again under the same key. A new booking attempt needs a new key.

This covers double clicks and retries after an uncertain network response. In a real payment integration, the payment provider would receive its own idempotency key as well.

## API

### `GET /api/availability`

Returns the ticket tiers, unit prices in cents, current available quantity and initial total quantity.

### `POST /api/bookings`

Headers:

```http
Content-Type: application/json
Idempotency-Key: booking-attempt-unique-key
X-User-Id: demo-user
```

Body:

```json
{
  "items": [
    { "tier": "VIP", "quantity": 2 },
    { "tier": "FRONT_ROW", "quantity": 1 }
  ],
  "simulatePaymentFailure": false
}
```

Repeated entries for the same tier are combined. Quantities must be positive whole numbers; the available inventory is the effective upper limit.

| HTTP status | Meaning |
|---|---|
| `201` | Booking confirmed |
| `202` | The same idempotent request is still processing |
| `400` | Invalid input |
| `402` | Simulated payment failed or the hold expired before confirmation |
| `404` | Booking reference not found |
| `409` | Inventory conflict or idempotency key reused with a different request |
| `500` | Unexpected server error |

### `GET /api/bookings/:id`

Returns the booking status, requested items, total and ticket IDs when confirmed. It is useful when a client receives a pending response or needs to check the result after a network interruption.

## Git history

The ZIP is a source snapshot and does not contain a Git repository. Before pushing it to GitHub, initialize the repository and set your own commit identity:

```bash
git init
git config user.name "Sushan Khatiwada"
git config user.email "YOUR_GITHUB_EMAIL"
```

Keep the history in a few meaningful steps rather than making one large final commit:

```bash
git add backend database
git commit -m "Add booking API and transactional inventory"

git add frontend
git commit -m "Build the ticket selection and booking flow"

git add docker-compose.yml README.md .gitignore
git commit -m "Add Docker setup and project documentation"
```

Use the email address associated with your own GitHub account.

## Code organization

The backend is a modular monolith. Controllers translate HTTP requests and responses, services coordinate booking operations, and repositories keep SQL close to the data it reads and changes. Validation runs before inventory is reserved, while shared application errors are translated by one error handler. The Express app, route registration, 404 response and error middleware stay together in `server.ts` because they are all part of the application setup.

The frontend keeps API calls, currency formatting and ticket-tier presentation in separate modules, so the page component can focus on selection state and the booking flow.

### Why use a PostgreSQL connection pool?

The API uses `pg.Pool` because opening a new PostgreSQL connection for every request is expensive and can overwhelm the database during bursts. The pool reuses a bounded number of connections and queues work when all of them are busy. A pool is not the same as adding more database capacity: increasing `DATABASE_POOL_SIZE` blindly can make contention worse. The default limit of 10 is a conservative starting point for this single API instance, not a production sizing claim.

With multiple API replicas, the maximum possible database connections are approximately `replica count × pool size`. That total must stay within the database connection budget, leaving room for migrations, monitoring and administrative access. For a larger deployment with many application instances, PgBouncer can sit between the API pools and PostgreSQL to manage server connections more efficiently. I would introduce it when connection counts or connection churn justify the extra component, not add it to this small assignment by default. Pool size should be tuned using measured query latency, pool wait time, active connections and database capacity.

## Trade-offs

- **PostgreSQL is the inventory authority.** It provides transactions, row-level locks and durable constraints. Redis may help with caching and rate limiting later, but it should not independently decide whether a ticket has been sold.
- **One row per ticket is straightforward to reason about.** It supports assigning individual seats later, at the cost of more rows and more write work than a single counter per tier. For a general-admission-only product, a guarded inventory counter with a reservation ledger could be more efficient.
- **A hold separates inventory reservation from payment.** It avoids holding database locks while an external payment call is in progress. The trade-off is additional booking states and the need to expire abandoned holds.
- **The payment gateway is deliberately local and synchronous.** A production payment integration would need provider-side idempotency, signed webhook handling, reconciliation for uncertain outcomes and a refund/compensation path for unusual failures after a successful charge.
- **Availability is polled every five seconds.** This keeps the sample implementation small. Server-sent events or WebSockets could be added if live availability updates become a product requirement.
- **The sample uses one concert and mocked users.** Multiple events would add an event identifier to the inventory and booking records. Authentication and authorization are outside this assignment's scope.

## Testing

The integration test starts a separate API process against a dedicated `tickets_test` database. It checks availability and input validation, 300 concurrent requests for 100 VIP tickets, atomic rollback when one requested tier is short, release after a simulated payment failure, and idempotent retries. The concurrency check verifies that exactly 100 bookings are confirmed, all returned ticket IDs are unique, and no VIP inventory remains available.

Start PostgreSQL first, then run:

```bash
cd backend
npm install
npm run test:concurrency
```

The Docker Compose database initialization creates the separate `tickets_test` database. The test script refuses to run unless the configured test database name ends in `_test`; it truncates that database's ticket and booking tables. Do not point `TEST_DATABASE_URL` at a database containing data you need to keep.

The tests exercise the real PostgreSQL transaction and locking paths. They are correctness checks, not a load test for 50,000 concurrent users, and they do not establish a production latency or availability figure.

For the package checks, run `npm run typecheck` in `backend` (including the concurrency test script) and `npm run build` in `frontend`.

## Scaling and availability considerations

The assignment's figures — around one million daily active users, 50,000 concurrent users, a booking p95 below 500 ms and a 99.99% availability design target — are design assumptions. This project does not implement or claim to have measured those production targets.

### Application and global delivery

The React assets can be served through a CDN. Stateless API instances can run behind a load balancer across multiple availability zones and scale horizontally. Users can read catalog and availability data from a nearby cache or regional read replica, with a short TTL. Booking writes must still reach the authoritative inventory database.

For a first global deployment, I would keep one write authority for inventory and route booking requests to that region. This adds some network latency for distant users but avoids independent regions selling the same inventory. If regional write latency becomes a hard requirement, inventory would need explicit regional ownership or a distributed transactional design; ordinary asynchronous replication is not sufficient to coordinate competing sales.

### Database and peak traffic

Browsing is expected to account for more traffic than completed bookings. Cache concert details and advisory availability reads, use a CDN for static assets, and keep database connections bounded with a pooler such as PgBouncer. At high-demand releases, a waiting room can control the rate at which booking attempts reach PostgreSQL. Rate limits and request timeouts protect the service from abusive or unbounded traffic.

The one-row-per-ticket model distributes contention across inventory rows, but a very popular tier can still create a large number of competing row locks. At a larger scale, inventory could be partitioned by event, section or an explicitly owned inventory bucket. Any such change must preserve a single transactional owner for each unit of inventory.

### Four nines availability

A 99.99% annual availability target allows roughly 52.6 minutes of downtime per year. A production design would require redundant API instances across availability zones, health checks, automated database failover, point-in-time recovery, tested backups, safe deployments and monitoring with on-call alerting. A multi-region recovery plan would need a documented recovery time and recovery point objective. These measures reduce risk but do not, by themselves, guarantee the target.

### Booking latency

The reservation and confirmation transactions are intentionally short, and the simulated payment delay is outside the reservation transaction. The current endpoint still waits for the simulated payment result, so its response time includes that delay. In production, payment processing could be asynchronous: return a pending booking, process the payment through a worker, and let the client poll or receive an event when the booking reaches a final state.

A p95 below 500 ms would need to be demonstrated with load tests using realistic inventory contention, network latency and payment behaviour. I would monitor p50/p95/p99 API latency, transaction duration, lock waits, pool saturation, error rates and payment outcomes. No latency result is claimed by this repository.

## Not included

Authentication, real payment processing, a scheduled worker for expired-hold cleanup, production deployment configuration, multi-region writes and a broader automated HTTP test suite are outside this implementation. Expired holds are made available again during the next inventory claim. A pending booking is also checked when its status is read or its idempotency key is replayed, so abandoned holds can be marked failed without waiting for a separate worker.
