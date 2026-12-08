-- #1033 点击状态分档与零 I/O 契约：Campaign 可配置 state_policy（auto | edge | tracked | exact）。
-- expand-only：nullable 列，存量行 NULL 按 'auto' 处理，零行为回归。
ALTER TABLE campaigns ADD COLUMN state_policy TEXT;
