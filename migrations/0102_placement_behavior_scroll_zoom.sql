-- 0102_placement_behavior_scroll_zoom.sql —— 扩展落地页行为遥测（平均滚动深度与缩放行为）。
-- expand-only：仅向 placement_stats 与 placement_stats_hourly 追加非空默认 0 的聚合列，不改既有数据。

ALTER TABLE placement_stats ADD COLUMN total_max_scroll_pct INTEGER NOT NULL DEFAULT 0;
ALTER TABLE placement_stats ADD COLUMN zoom_visitors INTEGER NOT NULL DEFAULT 0;
ALTER TABLE placement_stats ADD COLUMN total_zoom_events INTEGER NOT NULL DEFAULT 0;

ALTER TABLE placement_stats_hourly ADD COLUMN total_max_scroll_pct INTEGER NOT NULL DEFAULT 0;
ALTER TABLE placement_stats_hourly ADD COLUMN zoom_visitors INTEGER NOT NULL DEFAULT 0;
ALTER TABLE placement_stats_hourly ADD COLUMN total_zoom_events INTEGER NOT NULL DEFAULT 0;
