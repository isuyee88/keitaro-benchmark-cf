# AE 分组 JSON 容量评估（2026-11-11，候选方案）

> 统一执行见[模块交付契约](module-delivery-plan.md)：原点击上下文采用独立持久存储与转化快照关联，AE继续承载有界投影。增加上下文存储不会放宽本文AE总字节限制，也不表示完整长期归档已交付。

> 后续执行依据：[全平台改进计划](platform-improvement-plan-2026-11-11.md)。用户已批准审计建议中的兼容 AE 基础修复；本文件的字节测量仍是设计样本，不能作为新实现或全平台验收结果。完整 cf 归档、浏览器采集及精确转化关联仍按独立阶段验证。

本文件记录网络、软件、硬件按组序列化到 AE blob 的容量评估，不代表已实现或已批准存储迁移。Sub ID 已确认范围是 10 个独立值、至少 5 个单独筛选，见 [db-plan §2.2](db-plan.md) 与 [Issue #276](https://github.com/isuyee88/keitaro-benchmark-cf/issues/276)。

完整产品/工程评审已收敛到 [点击、访客与 BOT 检测完整规划](traffic-intelligence-plan.md)。本文件保留容量实验与讨论依据；具体兼容槽位、独立浏览器事件和完整明细存储以该规划的候选设计为准，仍待批准。

## 平台约束和现状

Cloudflare Analytics Engine 官方 Limits：一条数据最多 20 blobs、20 doubles、1 index；所有 blobs 合计最多 16 KB，index 最多 96 字节。blob 接收字符串，可以存 JSON 序列化结果，并不自动为 JSON 内部属性建立独立查询列。

来源（2026-11-11 经 Context7 获取官方内容）：
- https://developers.cloudflare.com/analytics/analytics-engine/limits/
- https://developers.cloudflare.com/analytics/analytics-engine/get-started/

实验时的旧分支 `src/lib/ae.ts` 写 13 blobs、4 doubles，没有分组 JSON。b13 是旧单值 subId，可能由 30 组别名中任意一组命中，不能当成 sub_id_1。后续本地实现已扩展为 20 blobs、8 doubles，其中 d5–7 仍预留为0；b14–18 是 Sub1–5，b19 网络投影，b20 扩展上下文，d8 版本2。实际写读、超限处理及未完成范围见 [实施记录](audit-remediation-results-2026-11-11.md)，本页测量表仍是原实验。

## 字节测量

方法：对无缩进 JSON 的 UTF-8 编码计数；Python `json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode('utf-8')`。生产实现应对实际序列化字符串用 `TextEncoder` 计数，不用 JS 字符长度替代字节数。样本中的个人/网络原始值不复制进仓库。

来源：用户附件 `Pasted text.txt` 中 `$workers.event.request.cf`（该样本是 runtime/currency 请求，不是代表全部点击的分布样本）。软件、硬件、Sub ID 及已有字段内容为模拟值，只用于容量估算。

| 部分 | 假设 | UTF-8 字节 |
|---|---|---:|
| request.cf 原样 | 附件实际 29 个顶层键；已包含 TLS 相关字段和嵌套对象 | 1,881 |
| 网络 JSON | 上述完整 cf + 模拟 IPv6、PX7 字段、版本；下方合计只计此行，不重复计 cf | 2,150 |
| 软件 JSON | 模拟 UA、Client Hints、语言、时区、100 个候选字体名、5 个 PDF 插件名、状态/版本 | 2,828 |
| 硬件/渲染 JSON | 模拟线程数、近似内存、屏幕/视口、Canvas 摘要、WebGL 参数及 30 个扩展名 | 1,472 |
| 十个 Sub ID JSON | 每个 128 个 ASCII 字符，加键名和版本 | 1,439 |
| 现有 13 个 blobs | 模拟对象 ID、分类、约 1 KB Referrer、时间、旧单值 subId | 1,379 |
| 合计 | 网络 + 软件 + 硬件 + 十槽 + 现有字段 | **9,268（约 9.05 KiB）** |

压力反例：改为 500 个模拟中文字体名和每个 128 个汉字的十个 Sub ID，其余不变，合计 **21,528 字节（约 21.02 KiB）**。因此不能保证任意请求的完整信息都在 16 KB 内。

该估算不含未来为筛选而物化的重复值、更多请求头或完整 URL。10 个 Sub ID 还需独立的字符串大小契约，不能把本次模拟的 128 字符当作已批准限制。

## 指纹标识与追溯口径（2026-11-11 用户补充）

用户明确：Canvas 等通过开源方案计算成指纹字符串，以 UUID 形式的标识关联访问；不存具体图片。仍需保留软件、硬件的结构化信息，与指纹标识一起供 BOT 规则、重复访问分析和追溯使用。前面的 9.05 KiB 样本已经使用 Canvas 摘要，没有计入图片；选定采集库和最终字段后再复测，不因本次澄清虚构更低容量数字。

建议区分以下字段职责，具体算法/库与映射存储尚待评审：

| 字段 | 候选职责 |
|---|---|
| `fingerprint_value` | 采集算法产生的特征摘要；保留实际格式，不擅自裁剪成 UUID |
| `fingerprint_version` | 标识算法、采集器及归一化规则版本，避免跨版本无条件比较 |
| `visitor_id` | 服务器签发的第一方 UUID，在允许的 Cookie/会话范围内延续；不是按指纹查找并自动复用的身份 |
| `click_id` / `event_id` | 标识本次点击/上报，与跨访问的画像标识分开 |
| `software` / `hardware` | 采集时的结构化特征及缺失/不稳定状态，供规则解释和相似度比较 |

关联设计：在明确的租户/站点范围内，以有效的第一方标识维持访问连续性；按版本和有足够覆盖的 H/S 建立相似环境候选组，不能按指纹自动复用同一 visitor/profile UUID。特征改变时结合分组件变化与会话证据评估，不把指纹变化直接认定为 BOT。网络 IP/ASN 单独保留为风险证据，避免默认将它们混入硬件标识导致换网即换身份。

BOT 判定使用画像、网络/PX7、请求行为和业务事件，并保存规则版本、原因及判定时间；UUID 是关联键，不自带机器人结论。相同指纹、不同指纹都不作为真实身份的确定证明。完整追溯还依赖可查询的关联数据和事件留存，AE 中存一个 UUID 本身不提供这些能力。

### 分段画像用于人工甄别（2026-11-11 用户补充）

用户希望前段表示相对稳定的硬件环境，中段表示较稳定的软件环境，末段表示浏览器版本等易变信息；前两段相同而跨多个 Offer 访问时，可用于人工排查。以下是待实施候选，不能承诺唯一识别真实设备或人员。

建议采用自定义分段指纹 `FP1.H_<摘要>.S_<摘要>.V_<摘要>`，同时保留上节的 `visitor_id` UUID 作为第一方连续性关联键。每段分别对确定顺序、统一类型/单位的字段计算摘要，再拼接展示；禁止对所有字段只计算一次摘要后按字符截成三段，否则前段不能表达独立的硬件信息。保存完整分段摘要，页面短显示须支持展开；跨版本不直接等同比较。

| 分段 | 候选输入 | 规则 |
|---|---|---|
| H：硬件环境 | 浏览器报告的逻辑处理器数、近似内存、经过稳定性验证的显示/图形能力分组 | 仅是可见环境摘要，不能称 CPU/硬盘序列号；屏幕变动和浏览器限制单独记录 |
| S：软件环境 | 浏览器时区、语言偏好、平台类别、经验证的字体/功能支持特征 | 保留可变性和来源；现代 plugins 列表不能当完整扩展清单 |
| V：易变软件 | 浏览器/UA 版本、可获得的版本细节 | 与 H/S 分开计算；升级只改变 V 是设计目标，须通过真实升级样本验证 |

Canvas/WebGL 摘要保留分组件值和版本，先用真实浏览器/系统升级样本测稳定性，再决定是否进入 H/S；不预先承诺它们只随硬件变化。电量、充电状态、网络速度不进入 H。IP、ASN、PX7 与 TLS 保持独立网络证据。

浏览器采集边界（MDN 官方文档经 Context7 于 2026-11-11 核对）：
- `hardwareConcurrency` 是可用逻辑处理器数且可能降低；`deviceMemory` 是取整/限制后的近似内存，不是 CPU 型号或真实硬件配置全集。
- `screen.width/height` 为 CSS 像素，不是显示器物理英寸。
- 不把普通落地页采集范围承诺为硬盘序列号、网卡 MAC 或完整蓝牙设备列表；Web Bluetooth 新设备访问需要用户操作和显式授权，本方案不为指纹采集触发设备选择器。
- Battery API 提供电量、充电状态及剩余时间估算，不提供稳定的电池设备标识；相关状态只可作为动态辅助项。
- 现代 `navigator.plugins` 主要是标准 PDF 插件列表；不能据此声称掌握用户安装的全部浏览器插件或扩展。

参考：
- https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency
- https://developer.mozilla.org/en-US/docs/Web/API/Navigator/deviceMemory
- https://developer.mozilla.org/en-US/docs/Web/API/Screen/width
- https://developer.mozilla.org/en-US/docs/Web/API/Navigator/plugins
- https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API
- https://developer.mozilla.org/en-US/docs/Web/API/BatteryManager

跨 Offer 排查应以有足够已采集字段的 H/S 组合建立候选群组，按时间窗展示不同 Offer 数、请求频率、访问顺序、会话数量、IP/ASN 分布与规则原因。H/S 相同不自动判 BOT或合并画像；不同设备可能暴露相同的粗粒度参数。全缺失或字段覆盖过低的摘要不得用作设备关联证据；记录采集支持/缺失/受限状态。

同组前两段相同且出现短时高频、固定遍历 Offer、异常事件链等组合时才提升风险供复核；普通用户比较多个 Offer 不单独触发 BOT 结论。面板筛选/分组与这种跨事件查询需单独设计，存在 JSON 内不代表 AE 已支持。阈值和误判率待实测校准，不预置准确率承诺。

### 语言、字体与区域配置的一致性（2026-11-11 补充，候选规则）

用户提出将语言、字体、配置或插件的相互关系作为辅助识别线索。采用技术一致性检查，不把某种语言、所在国家或某个插件缺失直接标为 BOT；正常样本中异常组合的频率尚未测量，不预设为极少数。

来源边界：Unicode CLDR 的葡萄牙语和西班牙语主要示例字符都是拉丁字母及相应重音字符；`es-MX` 表示墨西哥地区的西班牙语配置。字体应按字符覆盖/渲染能力验证，不假设每种语言有专属且必须安装的字体。`navigator.languages` 表示浏览器语言偏好，不是已验证的系统安装语言；插件列表限制见上一节。

| 观察 | 候选解释与动作 |
|---|---|
| 美国出口 IP + es-MX | 不单独加分；地域与语言不是必然一一对应 |
| pt-BR/pt-PT + 未检测到某个指定字体名 | 不单独加分；可能由其他字体或回退字体覆盖所需字形 |
| 声称韩语环境，受控多次检测仍无法渲染选定韩文字形 | 先排除检测方法、加载时机、回退及浏览器限制；确认后作为待复核异常，不等于已证明造假 |
| Accept-Language、navigator.languages、Intl locale 不同 | 先归一地区标签和语言回退，区分请求头偏好与运行时格式设置；差异本身不作为充分判据 |
| 上述异常叠加短时跨 Offer 高频、固定访问序列和会话异常 | 在经过验证的规则中提高风险并展示具体证据 |

采集设计：记录原始语言偏好、格式 locale、时区、受控字符集测试结果及状态、测试版本/时间；按平台、浏览器及版本建立正常基线，先观察后调整权重。网络字体加载失败、检测受限和不支持应分别表达，不能统一记成缺少语言支持。

字体检测实现尚未选定。尤其不能把 `document.fonts.check()` 返回 true 当成指定字体已安装：MDN 明确说明不存在的字体也可能返回 true。候选算法必须验证回退字体、缺字占位符、网络字体和渲染限制，才可用于风险判断。

参考（2026-11-11 已读取的官方源）：
- https://github.com/unicode-org/cldr/blob/main/common/main/pt.xml
- https://github.com/unicode-org/cldr/blob/main/common/main/es.xml
- https://github.com/unicode-org/cldr/blob/main/common/main/es_MX.xml
- https://developer.mozilla.org/en-US/docs/Web/API/Navigator/languages
- https://developer.mozilla.org/en-US/docs/Web/API/FontFaceSet/check

## 候选设计与边界

- 建议按 `network_json`、`software_json`、`hardware_json` 保存结构化特征，带 schema/collector 版本和采集状态；Canvas 存摘要，字体用受控候选集和结果，WebGL 存必要参数及摘要。保存特征不等于保存渲染图片或无限长原始列表。
- 先将全部 blobs 的正常目标设在 12 KB 左右；14 KB 触发容量处理是候选应用预算，均不是平台新增限额。最终预算须计入全部普通字段、JSON、转义、多字节字符和筛选物化重复值，并留余量。
- 超预算时不得静默丢弃完整 cf 或业务参数；若要求全部原始信息保留，需要另一个已批准的归档落点及引用，并记录溢出状态。当前没有已实现的归档兜底，不能声称零丢失。
- 容量足够不等于物理槽位足够：原 13 blobs + 5 个新独立 Sub ID 槽 + 3 个分组 JSON 已为 21。后续批准的兼容修复采用 b1–13 原义、b14–18 Sub1–5、b19 网络投影、b20 扩展上下文（含全十槽）。后到软硬件的独立 browser_observed 事件和完整明细层仍未实现。旧 b13 不充当新 sub_id_1。
- JSON 保存不自动满足至少五槽服务端筛选。后续点击读模型使用五个物理槽，并对指定 JSON 属性提供受限过滤；转化日志仍缺可靠的分页前关联，不能分页后再解析过滤。
- 入口请求 cf 与后到浏览器上报需带独立时间和来源，通过 clickId 关联；后到信息不能被当成 UPDATE 已写 AE 行，也不能重复计作点击。
- 本轮容量测量不证明 AE 可以完整逐条审计或恢复已丢失数据；采样、保留时间和迟到事件是独立设计问题。

结论：在有界结构化字段和摘要的前提下，分组 JSON 有较充足的容量空间；用户样本加模拟负载约 9.05 KiB。尚不能承诺无限制原始数据全量都能装入，具体槽位和超限处理仍待设计与验证。
