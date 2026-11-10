-- Inbound query aliases are separate from outbound Campaign templates and Source API credentials.
ALTER TABLE campaigns ADD COLUMN inbound_parameters TEXT;
ALTER TABLE sources ADD COLUMN inbound_parameters TEXT;
