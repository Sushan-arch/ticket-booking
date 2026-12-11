function readPositiveInteger(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return parsed;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: readPositiveInteger("PORT", 4000),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://app:app@localhost:5432/tickets",
  databasePoolSize: readPositiveInteger("DATABASE_POOL_SIZE", 10),
  holdDurationSeconds: readPositiveInteger("HOLD_DURATION_SECONDS", 120),
  frontendOrigin: process.env.FRONTEND_ORIGIN ?? "http://localhost:5173",
};
