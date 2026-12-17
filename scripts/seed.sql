-- Seed the three billers and their services idempotently.
INSERT INTO billers (code, name, kind) VALUES
  ('ELECTROCO', 'ElectroCo', 'electricity'),
  ('AQUACO', 'AquaCo', 'water'),
  ('TOPUPNET', 'TopUpNet', 'mobile')
ON CONFLICT (code) DO NOTHING;

INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
SELECT id, 'ELECTROCO_BILL', 'Electricity Bill', '["meterNumber"]'::jsonb, 5, 10000
FROM billers WHERE code = 'ELECTROCO'
ON CONFLICT (code) DO NOTHING;

INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
SELECT id, 'AQUACO_BILL', 'Water Bill', '["subscriberNumber"]'::jsonb, 5, 10000
FROM billers WHERE code = 'AQUACO'
ON CONFLICT (code) DO NOTHING;

INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
SELECT id, 'TOPUPNET_TOPUP', 'Mobile Top-Up', '["phoneNumber"]'::jsonb, 5, 10000
FROM billers WHERE code = 'TOPUPNET'
ON CONFLICT (code) DO NOTHING;
