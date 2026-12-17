import { PaymentState, transition } from './payment-state';

const allowed: [PaymentState, PaymentState][] = [
  ['Initiated', 'FundsHeld'],
  ['Initiated', 'Rejected'],
  ['FundsHeld', 'SentToBiller'],
  ['SentToBiller', 'Completed'],
  ['SentToBiller', 'Failed'],
  ['SentToBiller', 'Unknown'],
  ['Unknown', 'Completed'],
  ['Unknown', 'Failed'],
  ['Failed', 'Refunded'],
];
const states: PaymentState[] = [
  'Initiated', 'FundsHeld', 'SentToBiller', 'Completed',
  'Rejected', 'Failed', 'Unknown', 'Refunded',
];

describe('payment life cycle', () => {
  it('allows exactly the transitions of section 2.5', () => {
    for (const from of states) {
      for (const to of states) {
        const ok = allowed.some(([f, t]) => f === from && t === to);
        if (ok) expect(transition(from, to)).toBe(to);
        else expect(() => transition(from, to)).toThrow('Illegal transition');
      }
    }
  });
});
