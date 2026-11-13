-- NULL preserves existing Sources: an omitted or empty status list sends every status.
-- The application validates explicit JSON lists before both persistence and enqueueing.
ALTER TABLE sources ADD COLUMN s2s_statuses TEXT;
