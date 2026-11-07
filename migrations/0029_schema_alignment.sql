-- 0029_schema_alignment.sql —— Schema/API 一次性批量对齐 epic（#139 面 / #135·#143·#147 存储面 / #144 面）。
-- expand-only：纯 ALTER ADD COLUMN，无 RENAME/DROP，CI 自动通道可 apply。
-- 字段参考 = admin-api.docs.keitaro.io/openapi.json（2026-11-07 抓取，仅字段面；api-plan.md:263 决策不复刻路径）。
-- 只做共用层（D1 列 + 白名单 + zod + 编辑器 + read-back），运行时消费挂各自 issue（docs/schema-alignment-plan.md §4）。

-- offers：#139 payout 结算口径四字段 + #143 capacity 存储半边四字段 + country（官方 note-only 备注）
ALTER TABLE offers ADD COLUMN country TEXT;                    -- JSON string[]，2 字母码，≤100 项；note-only 不进点击链
ALTER TABLE offers ADD COLUMN payout_type TEXT;                -- CPA | CPC（对齐联盟结算口径）
ALTER TABLE offers ADD COLUMN payout_upsell INTEGER NOT NULL DEFAULT 0 CHECK (payout_upsell IN (0,1));
ALTER TABLE offers ADD COLUMN payout_auto   INTEGER NOT NULL DEFAULT 0 CHECK (payout_auto   IN (0,1));
ALTER TABLE offers ADD COLUMN conversion_cap_enabled INTEGER NOT NULL DEFAULT 0 CHECK (conversion_cap_enabled IN (0,1));
ALTER TABLE offers ADD COLUMN daily_cap   REAL;                -- 日转化上限（>0 生效；扣减/回补运行时在 #143）
ALTER TABLE offers ADD COLUMN conversion_timezone TEXT;        -- IANA tz 名，cap 归零时区
ALTER TABLE offers ADD COLUMN alternative_offer_id TEXT;       -- cap 耗尽备用 offer（整型 id 字符串，0020+ 主键风格）

-- campaigns：#135 存储面（tracking cookies / {campaign} token / visitor 绑定 / 自动成本）
ALTER TABLE campaigns ADD COLUMN cookies_ttl INTEGER;          -- 秒，1–31536000；NULL = 跟踪默认
ALTER TABLE campaigns ADD COLUMN token TEXT;                   -- {campaign} 占位 token（消费在代码设置/出站 URL）
ALTER TABLE campaigns ADD COLUMN bind_visitors TEXT;           -- s | sl | slo（visitor 绑定维度）
ALTER TABLE campaigns ADD COLUMN cost_auto INTEGER NOT NULL DEFAULT 0 CHECK (cost_auto IN (0,1));

-- landings：#144 state（Issue 裁决对齐 offers 的 active/paused/archived 枚举）
ALTER TABLE landings ADD COLUMN state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','archived'));

-- domains：#147 面一（404 兜底成对字段 + 索引卫生；接线/robots 消费在 #147）
ALTER TABLE domains ADD COLUMN catch_not_found INTEGER NOT NULL DEFAULT 0 CHECK (catch_not_found IN (0,1));
ALTER TABLE domains ADD COLUMN default_campaign_id TEXT;       -- 兜底 campaign（整型 id 字符串）
ALTER TABLE domains ADD COLUMN allow_indexing INTEGER NOT NULL DEFAULT 0 CHECK (allow_indexing IN (0,1));

UPDATE app_meta SET value = '1.27.0', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE key = 'schema_version';
