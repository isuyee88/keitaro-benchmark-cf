# 可编辑 Bot UA 特征库

本模块复用 D1 `app_settings` 的 `bots` 行；新增结构化 `uaRules` 字段，不增加表、KV namespace、队列或定时任务。现有 `extraSignatures`、IP/ASN 清单及 Campaign 黑白名单保留原语义。

## 来源与选取

- [MaxConv Rule Editor / List of Detected Bots](https://maxconv.com/docs/rule-editor/?_highlight=bot#list-of-detected-bots)：用作分类参考，列表包括搜索爬虫、监控、脚本工具和扫描器。名称不是实际可执行 UA 正则，不能将展示名称直接当签名批量导入。本实现没有复制其检测器代码。
- [Arcjet well-known-bots](https://github.com/arcjet/well-known-bots)：此次获取 905 个带分类的条目。选取无 `forbidden` 约束、可无损转换为字面精确/前缀/包含匹配的条目；复杂正则不执行，未知分类不导入。上游明确含 Node 内置 fetch 的 `^node$` 和 Undici。
- [NGINX Ultimate Bad Bot Blocker](https://github.com/mitchellkrogza/nginx-ultimate-bad-bot-blocker)：仅取已选择的扫描器身份，未把整份“坏 UA”清单当绝对恶意判定。MIT 许可及版权声明见 [来源许可](bot-ua-source-notices.md)。
- `local-confirmed`：增加用户在 2026-11-27 确认的 `Mozilla/5.0 B2bSharedFlow` 精确规则；不是从公共清单臆测出的身份。

公开数据获取后在离线脚本中转换，不在访问者点击时下载。原始文件 SHA256 保存在 `shared/bot-ua-seed.json` 的 `sources`，生成日期为版本号。选取结果为 504 条、249 条默认启用。可能出现在正常应用流量里的模糊身份默认禁用，管理员可审核后启用。Bot 表示自动化，是否恶意及是否拦截分别由风险证据、业务规则决定。

## 编辑与更新

入口为 Settings → Bot lists → Bot UA catalog。导入推荐规则后点击整页 Save，保存到 D1；可以搜索、分页、编辑模式/特征/类别/备注、启用或禁用，也可以新增和移除。重复导入按稳定 ID 合并，只增加尚不存在的条目，不覆盖已编辑的字段，不重新启用已禁用的条目。移除的公开条目会在以后再次导入时加入；需要持久排除时应禁用并保留该条目。

每条规则包括 `id / pattern / match / enabled / category / source / comment`。`match` 仅为 `exact / prefix / contains`，大小写不敏感；不接受用户正则。上限 1,000 条，每条 pattern 最长 256 字符。来源只显示文本，不把任意输入变为外链。名单兼容旧版客户端：省略 `uaRules` 的保存保留已存库，显式空数组可清空。

管理 GET 还返回 `botSettingsRevision`，调用方可将它作为保存 Bot 配置的 `If-Match`。过期或读取后发生并发修改时返回 412，缓存和审计不写入；未传版本的客户端保持原有兼容行为。远端验收脚本使用条件写入，只合并自己拥有的测试规则。

候选预览在发送登录凭据前核对本次 Wrangler 子进程的就绪 IPC。测试规则清理将初始或已启用规则推进到最终禁用值，再读回确认，使超时后迟到的启用请求失去旧版本条件。归档验收要求四个不同点击的 AE 观测，严格对应普通、Bot、普通、普通及其 Flow；缺少观测或摘要通过不能单独认证。

升级公开快照使用审核后的本地上游文件：

```powershell
node ops/scripts/dev/build-bot-ua-seed.mjs <well-known-bots.json> <bad-user-agents.list> <YYYY-MM-DD>
```

上游变更先检查转换结果、许可及浏览器回放，再提交新快照；随后后台导入新增条目。此版本没有后台自动定时同步，也不会把上游更新覆盖到手工规则。

## 运行路径

配置随既有 runtime snapshot 读取，匹配不增加数据库请求或第三方网络请求。精确规则使用 Map，其他启用的字面规则逐项比较，索引按不可变规则数组对象缓存在 WeakMap 中，旧快照可被回收。Bot 布尔和 `list:ua` 证据使用同一个匹配函数，避免一个判 Bot 而另一个仍为零证据的分叉。目录最多 400,000 UTF-8 字节，整页 Bot 配置最多 500,000 字节，为审计同时保存前后两份值预留空间。审计列表分批读取，原最多 200 条的上限另受约 4 MB 内容预算约束。

保存 `bots` 后写穿运行时设置并切换现有全局路由配置版本，因为所有 Campaign 都消费同一全局 Bot 名单；这不是单个 Offer 的定向失效。其他节点仍受既有版本 memo、KV 一致性及失败 TTL 兜底约束，不能称全球瞬时更新。无需 purge；共用版本的其他缓存也会重新填充，详见下面的验证边界。

## 验证与发布边界

导入操作会把与结构化目录 pattern 完全相同的旧 `extraSignatures` 行移交给目录管理；其他手工行继续由旧的包含匹配器管理。这样禁用目录条目才会停止该条目的命中。旧客户端保存时会保留目录并使用条件写入；若目录在读取后发生变化会返回 409，管理员需重载后再保存。若回滚到不识别 `uaRules` 的旧 Worker，应从设置审计中的导入前值恢复被移交的兼容签名，不能把新目录禁用状态解释为旧 Worker 的规则。

Campaign 路由快照只携带启用规则和 pattern/match 字段，当前公开快照从约 111 KB 降为约 33 KB；保存 Bot 设置仍使用现有全局 live-config 版本，因此共用该版本的 Landing/容量条目也会按原有 TTL 重新变热。点击热命中没有增加 D1、KV 或第三方网络读取。

已完成先失败再实现的回归：字段持久化、非法输入拒绝、审计、旧客户端保留、版本切换、node 精确匹配、B2b 测试 UA、禁用规则、老签名兼容与证据一致；随后补齐多字节上限、并发保存和旧表单复活签名的回归。实际点击执行覆盖判定先于 Flow 筛选、AE `isBot/list:ua` 一致；实际本地应用 API 保存与重开后，已预热的 Campaign 点击随启用/禁用更新。

隔离交付树曾启动 `dev:remote`（8814），健康检查观测时间为 `2026-11-27T23:25:13.589Z`，返回 HTTP 200、`status=degraded / db=unreachable`。这条 Vite 逐绑定路径仍未通过。随后使用 `wrangler dev --remote --host p.isuyee.com` 执行候选产物，保持真实 D1/KV/AE 并将三个 DO 显式绑定到当前已部署类，完成了候选后端的真实诊断。该路径不部署生产版本；详细约束见 [候选远程预览](local-remote-development.md#域名查询与候选远程预览)。

真实诊断 run `5b224aa6-a71d-4a77-b977-7509a90f4bab` 使用专用 Offer `130`、Campaign `53`、Bot Flow `75` 与普通 Flow `76`，D1 schema `1.60.0`。唯一测试规则经过新增、保存重开、编辑、启用、禁用；四次点击均返回 302，AE 回读依次为普通、Bot、字面非命中普通、禁用后普通。只有 Bot 点击进入 Flow `75` 且同时出现 `isBot=true/list:ua`。规则最终禁用，测试对象及历史点击保留。此结果是未冻结开发树上的真实 API/AE 诊断，正式最终 HEAD 的 stage 证书单独保存在 Git 内部，二者不能互代。

隔离交付树的浏览器有状态 mock 回归 `e2e/bot-ua-catalog.spec.ts` 通过 1 项（10.6s），覆盖导入时移交重叠旧签名、node 精确匹配显示、禁用、备注、手动新增、保存及重开；公开转换脚本测试通过 2 项。前后端及 QA TypeScript 检查通过。全量 preflight 以 Git 内部精确 HEAD 收据为准；未测量生产 P95，也不宣称达到 150ms。

在现有线上管理 API 上完成一批兼容特征的真实保存及再次 GET 回读，共 13 条：undici、node-fetch、axios、aiohttp、httpx、Scrapy、Java-http-client/、GuzzleHttp/、Acunetix、Nikto、Nuclei、zgrab，以及用户确认的 B2bSharedFlow UA。保存前原值留存本地私有临时目录，提交的 [脱敏回读收据](bot-ua-live-sync-2026-11-28.json) 只含特征、校验 hash 与结果；原有其他 Bot 配置保持原值。没有将裸 `node` 写入旧包含匹配器。该操作证明现有 D1 设置持久化成功，不证明新结构化编辑器已部署或全球缓存已刷新。

对已冻结的 1,343 条历史点击用本次默认启用规则做离线匹配：原 isBot=false 且新增命中共 210 条，分别为 node 55、undici 152、B2bSharedFlow 3。该结果是离线规则覆盖回放，不重写历史日志，不构成其他自动化身份的误判率测量。

原 Bot 功能的普通代码审查与 Cloudflare 专项审查均已复查并通过，独立测试分别为 5 文件 51 项、2 文件 20 项。并发保存增量最初 9 项获独立审查通过；补齐读取后记录消失的竞态后，受影响 3 文件 45 项通过，Bot 专项共 10 项。新增预览运行器与发布归档需独立审查，完整 preflight 和正式 stage 以最终确切 HEAD 的真实收据为准。

本次联调时生产尚未部署新编辑器和结构化目录。2026-11-28 的现役观测为 `gh-f6a5887607d2483a3e89794e8acc3768d6159f9d`，release `9e029e09-82a7-41fe-b231-0282ec052d7e`，deployment `ff2670e8-a651-4ea8-b6c6-0f9ec50ab513`，档案标记 `success+bypass`。现行 reader-floor 独立 authority 只批准旧 deployment `0f1e3d9e-ec98-4e2e-8fbe-02bf7dab7ecc`，现有读取器对新部署拒绝继承该证明。模块联调通过不解除该发布条件；正常发布继续遵守现行门禁，不改写历史 authority。

正式 stage 曾在真实业务检查成功后遇到健康连接重置，原失败日志保留且不生成证书。健康读取仅对 `ECONNRESET` 或 `UND_ERR_SOCKET` 允许一次间隔 250ms 的重试，重试时发送 `Connection: close`，要求本次响应后关闭连接；HTTP 错误、非法 JSON、schema 或身份不符仍失败，持续断连也失败。实际本地 HTTP 连接重置回归覆盖这些边界。这项修复不认定断连的网络根因，也不放宽末尾健康、源文件及部署身份检查。
