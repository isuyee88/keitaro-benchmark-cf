-- 0094_alarm_rules_scope.sql —— #1185（D4 F4）：告警规则作用域 + 默认规则 seed（expand-only）。
-- 背景：alarm_rules 原先只有账户级聚合（全账户 ROI / 转化骤降），无法按 campaign / offer 止损；
-- capHit 可配置但无目标 offer 作用域。本迁移只加列 + 索引 + 幂等 seed，不改/不删既有表与数据：
--   1) scope_type：'account'（默认，既有行等价账户级）/ 'campaign' / 'offer'。
--   2) campaign_id / offer_id：对应作用域目标 id；'*' 表示全部**活跃**目标（运行时按上限展开）。
--   3) idx_alarm_rules_scope：cron 每 5 分钟按 enabled + 作用域扫描启用规则。
--   4) 4 条保守默认规则：INSERT OR IGNORE + 确定性 id；**默认 enabled=0（停用）**，由管理员在
--      Settings → System → Metric Alarm Rules 显式启用后才评估/外发；避免迁移后立刻按未校准阈值
--      向生产飞书群推送。已存在的同 id 规则（管理员手工创建/改过）不会被覆盖（幂等）。
-- 兼容：既有行 scope_type 自动回填 'account'，campaign_id/offer_id 为 NULL，评估语义与迁移前一致
-- （账户级 ROI 仍走全账户口径，账户级 capHit 仍走历史“最高使用率 Offer”口径）。
-- 作用域语义：capHit 仅支持 offer（含 `offer_id='*'`）与 legacy account；campaign 作用域 capHit 在
-- API 校验期拒绝（400），运行时防御性跳过。'*' 展开只取未归档且 active 的目标，按 id 升序、上限 50 个。
ALTER TABLE alarm_rules ADD COLUMN scope_type TEXT NOT NULL DEFAULT 'account' CHECK (scope_type IN ('account','campaign','offer'));
ALTER TABLE alarm_rules ADD COLUMN campaign_id TEXT;
ALTER TABLE alarm_rules ADD COLUMN offer_id TEXT;

CREATE INDEX IF NOT EXISTS idx_alarm_rules_scope ON alarm_rules(enabled, scope_type, campaign_id, offer_id);

-- 默认规则（enabled=0，保守上线；id 前缀 seed: 便于识别与 UI 展示）。
--   • 账户 ROI 亏损（roiBelow=0，即 ROI < 0 触发）
--   • 全 Campaign ROI 亏损（campaign_id='*'，逐活跃 campaign 独立冷却）
--   • 全 Campaign 转化骤降（campaign_id='*'，近 24h 较前 24h 回落 ≥50%）
--   • 全 Offer 容量触顶（offer_id='*'，日容量使用率 ≥90%，30 分钟冷却）
INSERT OR IGNORE INTO alarm_rules
  (id, metric, channel, roi_below, conversion_drop_rate, cap_ratio, cooldown_ms, enabled, scope_type, campaign_id, offer_id)
VALUES
  ('seed:account-roi-loss', 'roi', 'feishu', 0.0, NULL, NULL, 3600000, 0, 'account', NULL, NULL),
  ('seed:campaign-roi-loss', 'roi', 'feishu', 0.0, NULL, NULL, 3600000, 0, 'campaign', '*', NULL),
  ('seed:campaign-conversion-drop', 'conversionDrop', 'feishu', NULL, 0.5, NULL, 3600000, 0, 'campaign', '*', NULL),
  ('seed:offer-cap-hit', 'capHit', 'feishu', NULL, NULL, 0.9, 1800000, 0, 'offer', NULL, '*');
