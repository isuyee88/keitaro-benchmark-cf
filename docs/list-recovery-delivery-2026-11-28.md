# 列表和报表加载恢复

本批归属 #550，总账 #589。按“完成一批、上线一批、通知一批”交付对象与报表查询失败的恢复路径，不涉及创建、保存或后台业务规则。

## 统一范围

- 默认 Mantine 与旧版 ObjectList：列表、统计和 Campaign Flow 数量分别提示、分别重试，成功列表不因统计失败消失。
- 点击与转化日志：查询请求失败时原地重试，保留筛选、列和 cursor/snapshot 观察。无效 URL 的既有 Reset query 单独保留。
- 创建报表、Trends、导出历史：查询失败时直接重读当前查询，保留分组、过滤和分页，避免误用会重置页码的刷新动作。
- 统一中英文、安全原因和禁用中的重试按钮，不显示上游原始异常。401 继续由现有 API 客户端清 token 并跳登录，无重试按钮；403 提示权限，其他4xx提示检查查询；网络/5xx提示暂时不可用。

本轮选择手动恢复，不新增自动重试或修改全局 QueryClient。查询使用既有参数与独立 refetch，保留用户所选日期范围、筛选与分页；有固定 snapshot 或 cursor 的查询沿用原观察范围，不重放写入。全局通知 #541 与表单写入错误不归本批。

## 实施和验证

先提交浏览器 RED：阻断 Campaign 列表请求后，真实渲染旧 `Load failed: Failed to fetch` 且缺少错误恢复入口。再实现共享提示并接入全部上述消费者。浏览器检查覆盖390/1440、默认/旧版、查询URL及API参数不变、统计单独恢复、中英文、403、401、日志观察、报表和可访问性。

失败注入使用隔离 `dev:local` 的 Playwright 请求 mock，证明候选前端行为，不冒充真实 D1/AE 故障或 native remote 成功。真实发布依用户2026-11-28项目范围授权走既有guarded bypass；上线仍完成D1/DO/capture、单次上传及4项只读deployment-smoke，不故意破坏线上服务制造失败。最终命令、head/tree、检查结果、PR和release身份统一回填GitHub #550/#589。

本地验证结果（2026-11-28）：

- `playwright test --config .gstack/list-recovery.playwright.config.mjs`：26/26，通过，exit 0；包含12项导出历史分页回归，以及首次失败重试期间禁用按钮的检查。
- `playwright test --config .gstack/list-recovery-regression.playwright.config.mjs --grep '#223|错误态' --update-snapshots`：5/5，通过，exit 0。两张新增 Windows 错误态截图已逐一查看。
- API、报表分页、Campaign 列表状态、日志查询和报表 URL 的5组定向 Vitest：66/66，通过，exit 0。
- `tsc -p tsconfig.web.json --noEmit`、改动文件 ESLint、Prettier、`git diff --check` 均通过。

重试提示独立于查询的 error 字段挂载，持有本次 refetch 的等待状态，避免 React Query 开始重试时清空 error 导致提示和禁用按钮消失。查询成功后撤去提示；失败仍保留安全原因与手动恢复入口。

## 回滚

没有schema/API/存储变更，共享错误展示和refetch调用可随Worker兼容回退。旧版读取逻辑与现有用户配置兼容；发布仅由标准入口控制，不手工切换deployment或复制收据。
