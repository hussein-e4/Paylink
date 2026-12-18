-- Store rendered notification text and prevent duplicate notifications on redelivered events.
ALTER TABLE notifications
  ADD COLUMN message text NOT NULL DEFAULT '';

CREATE UNIQUE INDEX notifications_unique_per_payment
  ON notifications (payment_id, channel, template_code);

CREATE INDEX notifications_due_retries
  ON notifications (next_retry_at)
  WHERE status = 'retrying' AND next_retry_at IS NOT NULL;
