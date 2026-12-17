import { ConflictError } from '../common/errors';

const transitions = {
  Initiated: ['FundsHeld', 'Rejected'],
  FundsHeld: ['SentToBiller'],
  SentToBiller: ['Completed', 'Failed', 'Unknown'],
  Unknown: ['Completed', 'Failed'],
  Failed: ['Refunded'],
  Completed: [],
  Rejected: [],
  Refunded: [],
} as const;

export type PaymentState = keyof typeof transitions;

export function transition(from: PaymentState, to: PaymentState): PaymentState {
  const next: readonly PaymentState[] = transitions[from];
  if (!next.includes(to)) {
    throw new ConflictError(`Illegal transition: ${from} -> ${to}`);
  }
  return to;
}
