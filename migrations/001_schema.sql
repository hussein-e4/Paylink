CREATE TABLE accounts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), login_identifier text NOT NULL UNIQUE, password_hash text,
  role text NOT NULL CHECK (role IN ('customer','agent','admin','support','system')),
  verification_level text CHECK (verification_level IN ('basic','verified')),
  manually_blocked boolean NOT NULL DEFAULT false, blocked_until timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE wallets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL UNIQUE REFERENCES accounts,
  currency text NOT NULL DEFAULT 'EGP', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE payment_limit_rules (verification_level text PRIMARY KEY, daily_limit numeric(14,2) NOT NULL,
  min_single_payment numeric(14,2) NOT NULL, max_single_payment numeric(14,2) NOT NULL);
CREATE TABLE billers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL UNIQUE, name text NOT NULL, is_active boolean NOT NULL DEFAULT true);
CREATE TABLE biller_services (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), biller_id uuid NOT NULL REFERENCES billers, code text NOT NULL UNIQUE,
  name text NOT NULL, is_active boolean NOT NULL DEFAULT true, required_inputs jsonb NOT NULL,
  min_amount numeric(14,2) NOT NULL, max_amount numeric(14,2) NOT NULL);
CREATE TABLE fee_rules (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), biller_service_id uuid NOT NULL UNIQUE REFERENCES biller_services,
  fee_type text NOT NULL, parameters jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE promotions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), biller_id uuid NOT NULL REFERENCES billers,
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL, CHECK (ends_at >= starts_at));
CREATE TABLE payments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reference text NOT NULL UNIQUE,
  initiator_account_id uuid NOT NULL REFERENCES accounts, payer_wallet_id uuid NOT NULL REFERENCES wallets,
  beneficiary_account_id uuid REFERENCES accounts, biller_service_id uuid NOT NULL REFERENCES biller_services,
  idempotency_key text NOT NULL, request_fingerprint text NOT NULL, service_inputs jsonb NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0), fee numeric(14,2) NOT NULL CHECK (fee >= 0),
  total numeric(14,2) NOT NULL CHECK (total = amount + fee),
  status text NOT NULL CHECK (status IN ('Initiated','FundsHeld','SentToBiller','Completed','Rejected','Failed','Unknown','Refunded')),
  biller_reference text, created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
  UNIQUE (initiator_account_id, idempotency_key));
CREATE TABLE ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), wallet_id uuid NOT NULL REFERENCES wallets, payment_id uuid REFERENCES payments,
  movement_type text NOT NULL, available_delta numeric(14,2) NOT NULL, held_delta numeric(14,2) NOT NULL,
  funding_method text, movement_key text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE holds (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL UNIQUE REFERENCES payments, amount numeric(14,2) NOT NULL CHECK (amount > 0),
  status text NOT NULL CHECK (status IN ('active','captured','released')), created_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz);
CREATE TABLE payment_status_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL REFERENCES payments,
  from_status text, to_status text NOT NULL, reason text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE biller_interactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL REFERENCES payments, interaction_type text NOT NULL,
  outcome text NOT NULL, external_reference text, external_event_id text UNIQUE, occurred_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE commissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL UNIQUE REFERENCES payments,
  agent_wallet_id uuid NOT NULL REFERENCES wallets, rate_applied numeric(5,4) NOT NULL,
  amount numeric(14,2) NOT NULL, credited_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payment_id uuid NOT NULL REFERENCES payments,
  recipient_account_id uuid NOT NULL REFERENCES accounts, channel text NOT NULL, template_code text NOT NULL,
  status text NOT NULL, retry_count int NOT NULL DEFAULT 0, last_error text, next_retry_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_account_id uuid REFERENCES accounts, ledger_entry_id uuid REFERENCES ledger_entries,
  actor_type text NOT NULL, action text NOT NULL, target_reference text NOT NULL, reason text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE settlement_files (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), biller_id uuid NOT NULL REFERENCES billers, file_reference text NOT NULL,
  settlement_date date NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), UNIQUE (biller_id, file_reference));
CREATE TABLE settlement_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), settlement_file_id uuid NOT NULL REFERENCES settlement_files,
  matched_payment_id uuid REFERENCES payments, payment_reference text NOT NULL,
  amount numeric(14,2) NOT NULL, reported_outcome text NOT NULL);
CREATE TABLE reconciliation_issues (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), settlement_file_id uuid NOT NULL REFERENCES settlement_files,
  payment_id uuid REFERENCES payments, settlement_record_id uuid REFERENCES settlement_records,
  reason text NOT NULL, status text NOT NULL DEFAULT 'open', detected_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE system_settings (setting_key text PRIMARY KEY, setting_value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'ledger entries are append-only'; END $$;
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

INSERT INTO payment_limit_rules VALUES ('basic',5000,5,10000), ('verified',30000,5,10000);
