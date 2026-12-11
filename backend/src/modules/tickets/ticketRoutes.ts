import { Router } from "express";
import { asyncHandler } from "../../common/middleware/asyncHandler";
import { TicketController } from "./ticketController";

export function createTicketRoutes(controller: TicketController): Router {
  const router = Router();
  router.get("/availability", asyncHandler(controller.getAvailability.bind(controller)));
  return router;
}
