-- Track reconciliation processing and prevent duplicate issues on redelivered events.
ALTER TABLE settlement_files
  ADD COLUMN processed_at timestamptz;
