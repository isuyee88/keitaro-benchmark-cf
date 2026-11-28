# Maintenance Logs 搜索一致性

本批承接 #535，基线为已上线 #550 的 main `6df9b09568697a2a911de42e9412203d3f9cb77f`。完整范围是 System、Received postbacks、Traffic log 三类维护日志的搜索、切页和固定观察窗口；不涉及 S2S、SSL、清理动作或通用报表筛选。

切换 tab 同步清空搜索输入、有效搜索词、System 级别和分页游标，首条目标请求就不携带旧条件。只对非空输入作300ms去抖，清空即时生效，并撤销旧输入的定时器。重试仍使用当前观察窗口。

三类搜索统一采用字面子串；跨三种后端明确承诺ASCII字母不区分大小写，不承诺非ASCII字母的跨后端折叠相同。System现有SQLite LIKE保留转义；两个ID列表新增独立、单值、最多64字符的q参数，服务端trim与校验，查询绑定参数。通用CONTAINS/NOT_CONTAINS、已保存报表和CSV筛选语义不变。System搜索文案明确覆盖当前快照之前的小时记录，避免冒称七天限制。

先记录旧tab级别残留的浏览器RED，再实现前端与有界后端。验证包含目标tab首条请求、去抖到期不反带旧搜索、混合大小写、字面百分号/下划线/反斜线的命中与近似反例，以及三个端点相同整点since/until返回400。真实SQLite执行与AE查询生成分别记账，浏览器mock不冒充真实AE执行。

Cloudflare官方Analytics Engine字符串函数文档在2026-11-28核对；先前实际Workers binding `/accounts/{account}/analytics/sql` 的只读探针验证 `lower('ABC_Ä')` 得 `abc_ä`，反斜线/下划线绑定子串匹配得到1。该探针不是候选完整旅程；原始临时响应已清理，不作为正式stage归档。API的另一个原生 `analytics_engine/sql` 不是本Worker绑定方言，不能把它的规则直接套用。

本批验证：新增API测试先复现5项失败，再运行 `npx vitest run src/routes/maintenance-search.test.ts src/routes/admin-rollup.test.ts src/routes/clicks.test.ts src/routes/conversions.test.ts`，58/58通过、exit0；真实SQLite完成特殊字符命中与反例。`npx playwright test --config .gstack/maintenance-search.playwright.config.mjs` 的隔离浏览器10/10通过、exit0，API使用fixture，不冒称远程数据。Worker与web类型检查、定向ESLint和diff检查通过。浏览器RED与API RED分别保存在本地`.gstack/maintenance-search-red.log`与`maintenance-search-api-red.log`。

本轮 `npm run dev:remote -- --host 127.0.0.1 --port 8810` 启动成功，但真实loopback健康返回HTTP200、`status=degraded`、`db=unreachable`；登录探针失败，Vite服务器日志进一步确认登录HTTP500、D1远程响应解析失败。没有生成候选远程stage成功收据；受控bypass发布与最小生产健康/身份核验单独记录，不能用已部署API冒充候选联调或完整业务验收。最终跨模块线上验收继续由#589承接。

没有迁移或写入链变更，可随Worker兼容回退。按用户已给出的项目持续授权，模块审查和适当检查后正常PR合并，遇同类证据阻塞使用既有guarded bypass，保留完整D1/DO/capture、单次上传与最小生产核验，结果回填 #535/#589。
