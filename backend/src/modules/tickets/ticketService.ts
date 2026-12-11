import { TicketRepository } from "./ticketRepository";

export class TicketService {
  constructor(private readonly ticketRepository: TicketRepository) {}

  getAvailability() {
    return this.ticketRepository.getAvailability();
  }
}
