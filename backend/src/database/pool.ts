import { Pool } from "pg";
import { env } from "../config/env";

// Reuse a bounded number of PostgreSQL connections instead of opening a new
// TCP connection for every query. Keep this limit aligned with the DB connection
// budget across all API replicas.
export const database = new Pool({
  connectionString: env.databaseUrl,
  max: env.databasePoolSize,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

database.on("error", (error) => {
  console.error("Unexpected PostgreSQL pool error:", error);
});
