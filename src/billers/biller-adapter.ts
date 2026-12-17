/**
 * The one interface the rest of PayLink sees for every biller (Adapter pattern).
 * Each adapter hides its biller's protocol: JSON, XML, async callbacks, files.
 * Amounts are always EGP decimal strings here, whatever the biller uses.
 */
export interface BillInquiry {
  /** Amount due, or null when the customer chooses the amount (mobile top-up). */
  amount: string | null;
  customerName?: string;
}

export interface BillerPayment {
  /** PayLink's unique payment reference, sent to the biller for de-duplication. */
  reference: string;
  inputs: Record<string, unknown>;
  amount: string;
}

export type PayOutcome =
  | { kind: 'confirmed'; billerReference?: string }
  | { kind: 'refused'; code: string; reason: string }
  /** Accepted, final answer arrives later through a callback or a re-query. */
  | { kind: 'pending' };

export type QueryOutcome = PayOutcome | { kind: 'not_found' };

export interface CallbackEvent {
  /** Unique id of this callback delivery, used to ignore duplicates. */
  eventId: string;
  reference: string;
  outcome: PayOutcome;
}

export interface BillerAdapter {
  /** Matches billers.code in the database. */
  readonly code: string;
  inquire(inputs: Record<string, unknown>, signal: AbortSignal): Promise<BillInquiry>;
  pay(payment: BillerPayment, signal: AbortSignal): Promise<PayOutcome>;
  query(reference: string, signal: AbortSignal): Promise<QueryOutcome>;
  /** Only for billers that answer asynchronously. */
  parseCallback?(body: unknown): CallbackEvent;
}

/** The request never reached the biller (connection refused, DNS): safe to refund. */
export class BillerUnreachableError extends Error {}

/** No answer in time: the biller may or may not have the payment. */
export class BillerTimeoutError extends Error {}

/** The biller answered something we cannot trust (5xx, malformed body). */
export class BillerProtocolError extends Error {}

/** The customer's input is not valid for this biller (missing meter number...). */
export class BillerInputError extends Error {}
