/** The words under the home page's count of Tickets needing the Operator, singular for exactly one. */
export function ticketsNeedYouLabel(count: number): string {
  return count === 1 ? "Ticket needs you" : "Tickets need you";
}
