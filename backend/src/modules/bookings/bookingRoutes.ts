import { Router } from "express";
import { asyncHandler } from "../../common/middleware/asyncHandler";
import { BookingController } from "./bookingController";

export function createBookingRoutes(controller: BookingController): Router {
  const router = Router();
  router.post("/", asyncHandler(controller.createBooking.bind(controller)));
  router.get("/:id", asyncHandler(controller.getBookingById.bind(controller)));
  return router;
}
