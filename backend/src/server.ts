import "dotenv/config";
import express from "express";
import type { Request, Response } from "express";
import cors from "cors";
import { env } from "./config/env";
import { initializeDatabase } from "./database/migrate";
import { database } from "./database/pool";
import { errorHandler } from "./common/middleware/errorHandler";
import { BookingRepository } from "./modules/bookings/bookingRepository";
import { BookingService } from "./modules/bookings/bookingService";
import { MockPaymentGateway } from "./modules/bookings/mockPaymentGateway";
import { BookingController } from "./modules/bookings/bookingController";
import { createBookingRoutes } from "./modules/bookings/bookingRoutes";
import { TicketRepository } from "./modules/tickets/ticketRepository";
import { TicketService } from "./modules/tickets/ticketService";
import { TicketController } from "./modules/tickets/ticketController";
import { createTicketRoutes } from "./modules/tickets/ticketRoutes";

function createApplication() {
  const app = express();
  const bookingController = new BookingController(
    new BookingService(new BookingRepository(), new MockPaymentGateway()),
  );
  const ticketController = new TicketController(new TicketService(new TicketRepository()));

  app.disable("x-powered-by");
  app.use(cors({ origin: env.frontendOrigin }));
  app.use(express.json({ limit: "32kb" }));

  app.get("/api/health", async (_request, response, next) => {
    try {
      await database.query("SELECT 1");
      response.json({ status: "ok" });
    } catch (error) {
      next(error);
    }
  });

  app.use("/api", createTicketRoutes(ticketController));
  app.use("/api/bookings", createBookingRoutes(bookingController));
  app.use((_request: Request, response: Response) => {
    response.status(404).json({ code: "NOT_FOUND", message: "The requested endpoint was not found." });
  });
  app.use(errorHandler);
  return app;
}

async function startServer() {
  await initializeDatabase();
  const app = createApplication();
  const server = app.listen(env.port, () => {
    console.log(`Ticket booking API listening on port ${env.port}`);
  });

  const shutdown = (signal: string) => {
    console.log(`${signal} received. Shutting down gracefully.`);
    server.close(() => {
      void database.end().finally(() => process.exit(0));
    });
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

startServer().catch((error: unknown) => {
  console.error("Unable to start the application:", error);
  process.exit(1);
});
