-- #348：S2S 状态字典列（{status:mapping} 宏的映射来源，A1 差异表 #26）。
-- NULL/空 = 无映射，出站回落原状态；JSON 校验在应用层（shared/s2s-status-mapping）。
-- expand-only：与 0047 s2s_statuses 同款 ALTER ADD COLUMN，不改既有行。
-- 编号 0052：0050/0051 已被并行波次占用（progression delivery epoch / landing publication guard）。
ALTER TABLE sources ADD COLUMN s2s_status_mapping TEXT;
