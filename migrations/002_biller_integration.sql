-- Biller integration: which fee rule a biller uses, and the data the
-- payment flow needs for timeouts, re-queries and failure reasons.
ALTER TABLE billers ADD COLUMN kind text NOT NULL DEFAULT 'electricity'
  CHECK (kind IN ('electricity','water','mobile','internet'));

ALTER TABLE payments
  ADD COLUMN failure_reason text,
  ADD COLUMN retry_count int NOT NULL DEFAULT 0,
  ADD COLUMN next_retry_at timestamptz;

-- The retry worker looks for Unknown payments whose next re-query is due.
CREATE INDEX payments_due_retries ON payments (next_retry_at)
  WHERE status = 'Unknown' AND next_retry_at IS NOT NULL;
