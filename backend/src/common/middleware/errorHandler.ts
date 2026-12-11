import type { ErrorRequestHandler } from "express";
import { AppError } from "../errors/AppError";
import { env } from "../../config/env";

export const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof AppError) {
    response.status(error.statusCode).json({ code: error.code, message: error.message });
    return;
  }

  // express.json reports malformed JSON with a SyntaxError and an HTTP status of 400.
  if (error instanceof SyntaxError && "status" in error && error.status === 400) {
    response.status(400).json({ code: "INVALID_JSON", message: "The request body must contain valid JSON." });
    return;
  }

  if (typeof error === "object" && error !== null && "type" in error && error.type === "entity.too.large") {
    response.status(413).json({ code: "PAYLOAD_TOO_LARGE", message: "The request body is too large." });
    return;
  }

  console.error("Unhandled request error:", error);
  response.status(500).json({
    code: "INTERNAL_SERVER_ERROR",
    message: "An unexpected error occurred. Please try again.",
    ...(env.nodeEnv === "development" && error instanceof Error ? { detail: error.message } : {}),
  });
};
