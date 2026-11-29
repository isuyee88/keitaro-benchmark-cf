# 三角色能力与量化验收契约

本文件细化[三角色协作](three-role-workflow.md)和[模块交付契约](module-delivery-plan.md)。用户本轮明确首跳目标为 **客户端302 P95 < 200ms**；历史300ms结果保留原口径。本文件是验收规划，不是达标报告，Issue仍是实时状态源。

## 能力配置与分工

Skill规定方法和领域判断，MCP提供查询/操作工具，分别核实。Codex 发现者和评审者加载仓库 `track-quality`、适用的 `track-delivery`，复用只读GitHub、Cloudflare Docs和Context7。T3 执行者按可用工具加载相同业务契约及测试/Cloudflare能力；缺少的 MCP 或权限标为 blocked，不能假设能访问。Codex `module-engineer` 默认负责 Issue 汇总、模块分类、T3 派发和交接，业务实现仅作为记录原因后的备用，不与 T3 同时写同一模块。

| 角色 | 按任务加载的技能 | 工具/知识与唯一责任 |
| --- | --- | --- |
| A 发现问题官 | `github-ops`；Superpowers `brainstorming`；`product-design:audit` / `qa-only`；`affiliate-marketing`作业务背景 | GitHub查票/PR/提交，浏览器同任务对标，官方Web规范、Cloudflare Docs/Context7；负责外观、交互、功能差距和性能基线，冻结验收，不修改实现 |
| B T3 模块执行者 | systematic-debugging、test-driven-development、Cloudflare、D1、E2E、安全技能，按模块选用 | 授权的本地和真实远端测试、官方文档及项目领域合同；负责模块修复/回归、依赖图、性能/成本和冻结候选，不自批、不部署、不关闭；记录请求模型与实际 executedModel |
| C Codex 独立评审者 | `github-ops`；Superpowers `requesting-code-review`、`verification-before-completion`；相关Cloudflare/发布专项审查与 `security-review` | GitHub只读、官方规范、浏览器复现和真实收据；独立核验需求、T3候选及发布证据，给发布/关闭建议；唯一协调器执行已授权写入 |

每次开工记录能力 `available / called / blocked / not-needed`、读取的SKILL路径及MCP实际调用结果。配置不代表技能已调用或权限已隔离。本次 T3 Issue MCP 读取因 credential 缺少 issues capability 被拒；T3 自带 gh issue view 可读成功，但使用账户级 repo scope，具有仓库写入/关票能力，不能满足执行者不得关票的隔离要求。Cloudflare 发布权限未探测。当前不得将 T3 GH CLI 用于 Issue 写入、关闭或发布；Codex 从 GitHub 读取任务并由协调器回填证据。启用自主扫描前须换用可验证的最小权限身份，并以拒绝写/关票探针验收；启用代码推送另配置仓库限定的 contents/PR 权限，Issue 仅读。角色分工不是进程级工具隔离；不套用通用skill的stale自动关票、Actions前提、裸部署命令。

联盟领域以实际投放链评审：Source参数/宏编码→Campaign/Flow→Landing/CTA→最终Offer→clickId和tid回传→去重/状态/金额币种→报表/导出。`affiliate-marketing`、`conversion-tracker`补充运营背景，其默认cookie窗口、UTM或外部产品建议不覆盖本平台归因合同。

## 验收范围与复用

模块开工冻结 `requirement → case → expected → environment → candidate → evidence → owner`，以及依赖读写边、样本/并发/区域/预算、传播和恢复期限。B全检**本轮模块全部验收项**，不要求穷举整个产品所有输入。C复现原失败和关键反例，验证其余证据与候选一致；有失败、改动或疑点才扩大。

2026-11-29 按用户要求最多运行两个独立模块实现会话，相关Issue作为验收子项关联。按三角色规程核对文件、契约及数据写集并登记认领；共享资源验收和发布排队。进一步扩容依据至少3个模块的耗时、返工、冲突、回归及成本。任何运行的 executedModel 元数据为空时，只能记录请求的模型配置，不能声称该样本证明了实际模型路由或质量归因。

| 层级 | 执行范围 | 出口 |
| --- | --- | --- |
| 核心初检 | 业务stage前核对真实DB绑定/schema、健康/鉴权、受影响主要API和已登录UI | 必需入口正常；不等于业务验收。纯本地工具注明DB/API不适用 |
| 模块全检 | 保存/回读/重开/消费者、异常/并发/重放/历史/权限及适用的核心指标矩阵 | 全部冻结项100%有结果，必需项全通过；skip/blocked不算通过 |
| 依赖抽检 | 每个行为改变的直接共享依赖至少一个正例和一个边界/故障例；缓存/归因传递边追到最终消费者 | 相关路径无回归，无关对象负控不变；失败再扩大到同根因 |
| 上线最小核验 | 真实版本、健康、关键绑定；云端专属行为按原Issue补证据 | 不重复远端阶段业务矩阵，不把健康写成点击/转化通过 |
| 最终全盘 | 所有模块达到出口后，在冻结版本一次贯穿参考站任务和跨模块投放链 | 四项核心指标和系统旅程全部满足；父项才收口；修复后只重测失败/受影响路径 |

证据复用须候选、脚本、环境/绑定/配置、fixture、产物、验收口径与有效窗口一致。远端状态/依赖变更要重新确认相应范围。测试通过、独立审查、部署完成和整票结案分别记录。

## 四项产品核心指标

### 首跳性能

硬目标：客户端请求至收到首跳响应头 **P95 < 200ms**，不跟随302。每条还要正确302到预期origin/path且归因参数正确。超时、非302、错目标任一出现则窗口不通过；不能剔除失败后计算达标。Worker时间单列，不能替代客户端。

正式测量前固定地区/colo、代理/网络、连接复用、版本、fixture、请求形状、缓存状态、并发和写入预算。规划默认每个声称达标的地区/业务/冷热场景至少200个请求，nearest-rank P95，同时报P50/P99、错误率和样本。冷/热/混合/未知分开；冷热均属目标，不能靠热样本稀释冷击。预算不足保留缺验收，不擅自加流量或purge凑冷击。

旧 `latency-probe-evidence.mjs` 仍为300ms，后续性能模块须同步修改探针及199.99/200/超时/错目标边界测试。本轮流程工具不改生产路径，不给历史样本重发达标。#443/#453的旧Worker单侧结果不能证明新客户端目标。

### 缓存一致性与精确失效

盘点实际memo、Cache API、KV、容量/负缓存、运行快照、D1源和前端query cache；区分应用分层与Cloudflare Tiered Cache。每层记录key/scope/revision/TTL/依赖/触发/降级/观测/成本。D1仍为配置事实源，先评估复用现有发布快照和版本机制，避免平行版本体系。

预声明期望影响集合E，实测被逻辑失效集合I：正常路径 **遗漏 |E−I|=0，误伤 |I−E|=0**；E为空保持不变。Offer直接/池/schema/default引用、Flow/Campaign/Landing/容量等实际消费者追到最终跳转，比较新旧引用集合。旧并发写入/填充不得覆盖新版本或复活旧值。全局fallback单列降级，记录扩大集合、原因和回源成本，不算精准失效通过。

Offer URL更新矩阵至少包括：多个引用Campaign/Flow全读新目标、无关Campaign revision/命中不变；多isolate/colo；先读不存在再创建；连续编辑；依赖查询/写回失败与大扇出；旧并发填充；归档恢复；容量配置及回滚。记录提交时刻、revision、各位置首次读新值时刻与最终Location。

必须冻结 `T_visible`（保存成功至声明读者可见上界）。本规划提出：管理保存回读提供同会话读己之写；普通可短暂陈旧路由跨受测位置30s为设计预算；停用/安全限制以0次违规放行为目标。这些是待缓存模块证明的项目目标，**不是Cloudflare SLA**。记录传播max/P95、超限数和观察窗口；无法实现时给替代读路径/明确取舍，不暗降标准。

逐层报hit/lookup、流量占比、回源次数/点击、年龄和成本，不设脱离负载的100%命中率。完全预热、无编辑/失效的固定配置基准，配置缓存读取D1=0；容量、安全和归因必需读取另计，不为零D1删除正确性保护。缓存优化须同时满足200ms和业务正确性。

### Flow过滤与重新分配

用户所称Follow按本仓 `Flow` 对齐，不新建平行实体。先从 `shared/flow-filters.ts` 和运行DSL枚举运算符；澄清加/减是数值、集合并差还是流量权重，不能按中文猜。A冻结真值表，B用独立oracle，C核对运行结果。

已注册运算符覆盖率100%，每种有命中/不命中/缺失/非法/边界；当前组级AND/OR覆盖match/no_match/unavailable三值组合，行级IS_NOT单独验证（缺失输入仍为unavailable），不凭空增加组级NOT。按实际DSL验证优先级、空集合、数字/字符串、大小写、IP、时区。UI→API→持久化→消费者语义一致，未知不能偷偷当正常匹配。真实入口至少经过每条关键过滤分支。

归一权重和为1；禁用/不合格/容量耗尽目标分配=0；无合格目标用显式fallback且不死循环。确定性随机种子覆盖所有目标及区间边界，随机统计仅补充，预先冻结n与二项分布置信区间/多重比较方法，不能失败后换种子凑绿。并发容量、sticky、重新配置与跨Campaign逐项验证，最终分配和归因相符。

### 转化归因

在声明窗口/保留期/故障边界及同一受控fixture作用域内，已接受合法唯一回调集合A与去重D1事实F到恢复期限后 **|A−F|=0且|F−A|=0**，既不漏记也不多记；使用明确的网络/作用域/tid身份键和最终状态，不混入窗口外既有数据或重复状态通知。重复回调新增事实=0；错误Campaign/Offer/clickId关联=0；金额/币种/状态符合网络合同。未收到的外部回调不能伪称已处理，未持久化ack不得假成功。零观测丢失仅证明受测范围，不保证无限期/任意故障绝不丢失。

验证真实点击→Landing/CTA→最终Offer→合法回传→D1/outbox→重试→报表/导出；覆盖并发重复tid、乱序状态、下游超时/进程中断、跨Campaign冒用、上下文cache miss、7天内/边界/外、隐私关闭和历史数据。结果是持久化匹配或显式pending/unavailable/expired/rejected，禁止静默丢弃。恢复期限必须在模块验收表写具体秒数并演练，不无限等待隐藏失败。

D1事实/outbox才是精确对账范围；AE可能采样，须披露采样、字节预算、延迟/缺失，不能当无损事实证明。#545（窗口）、#546（投影）、#542（广告回传）按各自余项保持开放。

## Web外观、交互与规范

采用W3C WCAG 2.2 AA的适用成功准则、WHATWG HTML Living Standard及HTTP RFC 9110/9111；具体浏览器/React行为按使用版本查官方。草案/建议不自动变成阻断项；证据记录版本、适用条目和查询时间。安全按具体OWASP/CWE官方条目结合本仓权限、隐私和出站合同评审，不拿安全总分替代攻击路径。

关键任务成功率100%、严重/阻塞交互缺陷=0；固定桌面/窄屏、中英/主题状态下无控件遮挡/非预期横滚，可键盘完成且焦点可见。对比度等按WCAG条目及例外测，自动扫描零serious/critical不能替代人工键盘/语义验证。外观用确认基准和几何/功能规则，不以任意全屏像素阈值阻断动态数据。

Core Web Vitals按设备类别真实用户P75：LCP≤2.5s、INP≤200ms、CLS≤0.1；没有RUM标未测，实验室任务单列，TBT/Lighthouse不能冒充INP。既有已登录桌面/移动Lighthouse四类原始分>90目标继续适用；SEO与访问控制冲突时保留鉴权/索引策略并逐条说明不适用。交互效率与Keitaro同条件测时间、操作/滚动、指针路程，先报基线，不虚构行业平均或领先比例。

## 角色考核

| 角色 | 必须达到 | 观察指标及首期目标 |
| --- | --- | --- |
| A | 查重及版本/复现/预期/验收完整率100%；已知同缺陷重复票0；推断单列 | 按证据可复现比例目标≥95%；过时断言纠正时间；不按开票数奖励 |
| B T3 | 需求到用例100%；必需用例通过100%；行为修复真实RED/GREEN；越界写入/未说明缺口0；run、模型、候选证据完整率100% | 首次独立验收通过率目标≥90%；返工、从认领到交接耗时、工具/模型成本、回源/延迟变化；适用覆盖至少80%，关键分支逐项验 |
| C Codex | 决策证据绑定及非作者独立性100%；提前关票/错候选/未完成run接收0；必需反例拒收100% | 错误批准/上线回归/重开逐例分析；重复验收0；评审响应时间和有效发现仅观察，不设找bug配额 |

比例同时公布分子/分母和窗口；单模块1/1不证明长期95%可靠。先用3至5个完整模块对比现有基线，每10个模块或30天回看目标；吞吐不能抵消200ms或正确性。共享判据变化由协调器统一通知，T3不改标准求绿，Codex不临时增加无关全盘验收。

效率按完整交付比较：记录认领至独立验收通过的总耗时、T3实现时间、Codex评审/协调时间、等待及返工时间、模型与工具总成本、合并冲突和验收后回归。只有总耗时或总成本改善且必需验收、正确性、回归指标不下降，才扩大自主范围；不以会话数、代码行数或单次模型价格替代收益。前3至5个模块先建立可比样本，无法归因到实际模型的样本单列。

## 官方研究依据与后续

本轮通过Cloudflare Docs MCP和Context7查询官方正文；W3C、WHATWG和RFC页面官网读取成功，web.dev直连超时后改由Context7读取当前官方文章，旧GitHub镜像仍列FID，未用它覆盖当前INP。开工重新核验适用版本，以下不是无限期平台承诺。

- [KV一致性/负查询](https://developers.cloudflare.com/kv/concepts/how-kv-works/)：跨位置更新可能60秒或更久，版本键同样受影响。
- [KV读取](https://developers.cloudflare.com/kv/api/read-key-value-pairs/)及[2026-01-30变更](https://developers.cloudflare.com/changelog/post/2026-01-30-kv-reduced-minimum-cachettl/)：最小cacheTtl为30s；[写入expirationTtl](https://developers.cloudflare.com/kv/api/write-key-value-pairs/)最小仍60s。读取TTL不是30s全球可见保证。
- [Cache API](https://developers.cloudflare.com/workers/reference/how-the-cache-works/)仅当前数据中心，delete不等于全球失效，也不参与Tiered Cache。
- [D1 Sessions](https://developers.cloudflare.com/d1/best-practices/read-replication/)以bookmark提供会话顺序一致，不能证明缓存已经失效。
- [DO存储](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)可研究按对象串行/事务修订；跨对象或D1/KV不会自动组成原子事务。
- [WCAG 2.2](https://www.w3.org/TR/WCAG22/)、[Web Vitals](https://web.dev/articles/vitals)、[HTML](https://html.spec.whatwg.org/multipage/)、[HTTP语义](https://www.rfc-editor.org/rfc/rfc9110)、[HTTP缓存](https://www.rfc-editor.org/rfc/rfc9111)。

缓存下一模块比较“复用发布快照+精确依赖revision”和“强一致控制面/确认屏障+热路径有界校验”的延迟、成本、故障表现，先做可复现实验再实施。本轮只固化工程流程，不直接重构线上缓存，不靠purge或放大TTL掩盖一致性。
