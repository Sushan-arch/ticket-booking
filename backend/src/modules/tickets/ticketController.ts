import type { Request, Response } from "express";
import { TicketService } from "./ticketService";

export class TicketController {
  constructor(private readonly ticketService: TicketService) {}

  async getAvailability(_request: Request, response: Response): Promise<void> {
    response.json(await this.ticketService.getAvailability());
  }
}
