# Campaign 公开入口与实时目标配置

## 问题与对标依据

公开投放地址不应携带一次性点击凭据。旧实现将 Campaign / Flow / Offer 引用和时间戳签成 ct3 放进路径，既难读，也把内部凭据的七天期限带到了投放入口。

2026-11-11 的 `campaign-audit-20261111-live/evidence-gallery.html` 捕获了以下 Keitaro 交互，作为本次配置表单的依据：

- `002-main-initial`：Main 负责名称、流类型、顺序、采集和启停，没有第二套 Offer / Landing 输入。
- `012-schema-initial`、`059-schema-sameViewport`：Schema 用同组单选选择 Landing pages & offers、Direct URL 或 Action。
- `015-schema-direct`、`019-schema-action`：只显示被选择模式的目标字段。
- `019-schema-action` 中的 404 NotFound 是操作者明确选择的 Action，不能用来解释无效目标造成的意外 404。

图集是当时的界面证据，不证明未执行的后端校验。`013a-schema-independent` 没有证明 Keitaro 存在与本仓相同的 paired / independent 开关，不作此项等同宣称。

## 公开入口与归因凭据

- 普通管理请求 `POST /api/admin/tracking-links` 仅传 `campaignId`，返回稳定的 `/c/<Campaign ID>`，`token: null`。它没有七天投放期限。
- 每次真实点击仍生成独立 click ID 和签名归因凭据，供下游 `subid`、CTA 和回传校验使用；不在表单中要求运营人员填写它。
- 历史 `/c/<ct3>` 继续验签。高级 API 请求显式指定非空 Offer / Flow / Landing / Source / variant 时保留签名链接的选择语义和有效期；UI 的普通“生成链接”不发送这些固定目标。
- 入站 query 可承载投放参数，不能指定任意跳转地址或覆盖服务器目标选择。

## 单一配置入口

Flow 的所有目标都在 Schema 配置。Landings、Direct URL、Action 互斥；切换模式时在当前草稿中清理不兼容字段。配对行与独立池也不能共存，切换分配方式回到 inactive 草稿，目标完成后再启用。

历史冲突记录先展示只读摘要，要求明确选择模式后才显示唯一的编辑面板。不能静默采用某个优先级后丢弃用户填写的另一套目标。

在 Landing / Offer 模式中，行目标、Flow 默认目标、Campaign 默认 Offer 是明确的回退链，不是同时执行的三个目标。Direct URL、Action、独立池由所选 Flow 执行，Campaign 默认 Offer 不覆盖它们。

配对模式保留既有兼容行为：已存在且 active 的 Landing 若没有 HTML，直接使用有效 Offer；暂停、归档或缺失 Landing 不属于这个回退条件，也不会读取旧 KV 页面。独立池 Landing 必须有本地 HTML 和受控 CTA。

## 草稿、启用与失效保护

- 新 Campaign 默认 inactive。无有效目标可保存为草稿，但不能显示为可投放的 active 状态。
- active Flow 新建、目标变更、启用时校验实际有效引用；暂停、归档、缺失对象不允许成为有效目标。
- 独立池的 Offer 必须是无用户名/密码的 HTTP(S) 地址，不能与跟踪入口使用相同的规范化 hostname/port。管理校验同时考虑实际投放的 `TRACKER_ORIGIN` 与 Campaign 关联域名，不能仅依据本地管理请求的 localhost。启用容量备用目标时，可达的备用 Offer 链使用相同校验。
- 独立池配置选择的 Campaign 域名必须已存在。启用容量限制且显式设置日/总容量为 0 时，必须配置可执行的备用 Offer；无备用的零容量配置不能启用。正常投放后有限配额耗尽、且没有备用目标时，仍保留既有停流行为，管理校验不承诺未来流量永远可用。
- Flow 保存/启用、Campaign 激活或域名变更、投放链接就绪检查，以及在用 Offer 的 URL/容量备用配置修改，都使用同一目标安全判据。拒绝时返回具体目标和原因，并保持原配置；不能先显示启用成功，再把可预知的配置错误留给点击时的 404。
- Flow / Campaign 的引用和修订在写入事务中再次核验，避免“检查通过后，目标被其他操作停用”的竞争。
- 独立池的目标 URL、备用链和域名也作为写入时的依赖快照校验；不能仅靠 Flow 修订号防止校验后的跨对象变化。
- 仍被有效活动路径使用的 Offer / Landing 不能直接停用或归档。管理端返回冲突与引用的 Campaign / Flow，先改目标或停用依赖，再操作对象。
- 移除 active Campaign 的最后有效 Flow 路径前，必须先配置其他有效目标或停用 Campaign；停用、迁移和归档使用相同保护。
- 恢复归档 Campaign / Flow 先恢复为 inactive，再走正常启用校验。
- 生成投放链接检查当前配置，并返回具体的 Flow、目标和修复提示。它不是一个能够保证未来所有目标永远有效的许可证；后续变更仍受相同门禁约束。

## 实时路径的缓存边界

点击入口、Click API、Flow 分配、Campaign 转移和当前目标资格不使用 KV 快照决定。正常部署使用 primary D1 的当前配置；一批读取父级和子级，避免旧父记录与新配置行混用。编辑生效不等待 KV TTL、Cron 修复或“再次发布缓存”。数据库故障不能冒充目标不存在，也不能回退陈旧规则继续分配。

参与分配的全局设置、隐私策略和 Source 参数别名也从该批 D1 读取。`limit_clicks` 查询跳过管理报表的 KV 计数缓存；底层 Analytics Engine 仍有聚合延迟，因此它是统计型限制，不能称为强一致配额。需要精确逐击上限时，应另行采用原子计数设计。

`/c/*`、`/cta/*`、Click API 的响应禁止 HTTP 缓存。静态指纹资源、管理报表聚合缓存保持各自边界，不为这项修复全局关闭缓存。

已发生点击的不可变归因和 CTA 版本是业务历史，不是用于决定新流量的陈旧配置缓存。独立池使用与当前配置及内容匹配的已保存版本，点击请求不能创建历史版本或读取旧 KV 指针代替当前状态。

## 验收与发布

本阶段围绕链接生成、模式切换、保存/启用、下一击目标变化、签名回传和真实 AE 归因进行验证。单测必须覆盖陈旧或缺失 KV 不改变实时分配、目标停用的并发变化以及互斥写入拒绝。

本地真实远程验收使用专用新增对象，随后从固定生产接口独立读回 D1 对象、转化和 AE 点击，不能仅凭本地配置文件声明远程资源已经验证。验收不删除远端数据、不跟随第三方跳转，不记录签名 URL 或密钥。

遵守 `ops/runbook/local-release.md`：冻结后一次 exact HEAD preflight、受审 stage 脚本、正常 PR 合并、受控 Cloudflare 发布与实际版本验收。GitHub Actions 保持退役。
