# W-E3 任务报告：Landing ZIP 解包托管多文件站点（#543 后端差距 K2）

- 分支：`module/w-e3-landingzip`
- 工作树：`D:\suyee\affiliate\track-we3`
- 状态：已实现 + 测试绿 + lint/typecheck 绿（待 commit）
- 禁区遵守：`migrations/`、`wrangler.jsonc`、`worker-configuration.d.ts` 均未改动。

---

## 一、现状核验（先读）

- `src/modules/landings/routes.ts` 的 `POST /:id/zip` 只存 KV envelope（base64 原包），不解压。
- `src/lib/landing-delivery-runtime.ts` 仅 local/redirect 分支，无站点资源服务端点。
- **仓库无既有 zip 能力、无 R2 binding**：`Env` 只有 `LANDING_PAGE_CACHE`(KV)，KV 单值上限 25 MiB；package.json 无 zip 依赖。grep 确认无 `DecompressionStream`/unzip 复用点 → 走「新增零依赖实现」。

---

## 二、解包实现（新增，零依赖）

`src/lib/landing-site/zip.ts`
- 手工解析 ZIP 中央目录（扫 EOCD → 中央目录文件头 → 每条记录本地头偏移），
  store(0) 直拷、deflate(8) 用 Worker/Node 原生 `DecompressionStream('deflate-raw')` 解压；其他压缩方法拒绝。
- `unpackZip(bytes, maxFileBytes)` 返回 `{ files, skipped }`，跳过条目带原因
  `unsafe_path | type | oversize | inflate`。
- **复用说明**：无既有 zip 可复用；采用内置流能力，不引入新依赖（符合任务“优先复用、否则最小新增”）。

## 三、资源服务端点

`src/modules/landings/site-routes.ts` + `src/app.ts` 挂载 `app.route("/lp", ...)`
- `GET /lp/site/:landingId/<path>`：按相对路径从 KV 读文件。
- Content-Type 按扩展名白名单映射（`src/lib/landing-site/paths.ts`），`Cache-Control`：
  HTML `public, max-age=300`、其余 `public, max-age=3600`；`X-Content-Type-Options: nosniff`；
  HTML 加 `Referrer-Policy: no-referrer`。
- 根路径 `/` 兜底 `index.html`（或 `INDEX.html`）；未收录/无索引 404。
- 单测直接挂载 `createLandingSiteRouter` 独立验证，也经 `app.request("/lp/...")` 端到端验证。

## 四、CTA/Offer 宏替换

`src/lib/landing-site/macros.ts`
- `applyLandingMacros(html, { offerName, offerValues, ctaUrl })`：替换
  `{offer_name}`、`{offer_value:<key>}`、`{offer}`，插值做 HTML 转义。
- 语义与 `landing-delivery-runtime` 的 `rewriteLandingCta` **宏契约一致**（复用其 token 形式），
  但作为纯文本替换、不经 DOM 解析，适合对整体出任包 HTML 做一次替换。
- 服务端通过 `createLandingSiteRouter({ resolveOffer })` 注入动态 Offer 元数据；
  解析不到（默认 null）则宏保留字面量。
- **在 HTML 生效已验收**：serve 端到端测试断言 `{offer_name}`/`{offer_value}` 在返回 HTML 中被替换并转义。

## 五、安全防护

- **路径穿越**：`normalizeSitePath` 拒绝 `..` 段/空段/`.`/绝对路径 `/`/反斜杠 `\`/盘符 `:`/`~`/控制字符/长度>512；
  上传解包与下载服务共用同一入口。测试覆盖裸 `..`、URL 编码 `%2e%2e`、`..\` 三种穿越形态均不返回 2xx。
- **超大**：整包 ≤5 MiB（沿用既有 `MAX_ZIP_BYTES` 校验）；单文件未解压尺寸 >5 MiB 视为包级缺陷，
  整包 400 拒绝（测试用 deflate 高压缩比构造 5 MiB+1 单文件验证解压守卫而非包长守卫）。
- **非白名单类型**：扩展名白名单（html/css/js/mjs/png/jpg/jpeg/svg/webp/woff/woff2/map/ico），
  不命中即跳过不落 KV、服务端 404；不会因站点含 `robots.txt` 等杂项误拒整包（取舍见下）。
- 含 `unsafe_path`/`oversize` 条目的 ZIP **整包拒绝**（400），不写入站点树。

## 六、存储取舍（KV / R2）

- 当前 Env **无 R2 binding**，故用 KV：每个文件按相对路径存一条（`landing-site:<id>:file:<path>`，
  base64 值，单文件 ≤5 MiB → ~6.7 MiB，远低于 25 MiB，无需分片）；索引一条
  `landing-site:<id>:index`（路径 → Content-Type/size/isHtml/uploadedAt + index.html 规范路径）。
- **覆盖/回滚**：`replaceLandingSite` 覆盖式写入并**读旧索引删除已不存在的旧文件键**（无 migration，
  复用 KV）；新版本重传即覆盖、可切回（保留原包 envelope `landing-zip:<id>` 供 `GET /:id/zip`）。
- R2 未选：绑定不存在；KV 上限对本任务 ≤5 MiB 站点足够。大站点/R2 落地见 remaining。

## 七、测试 / lint / typecheck / 格式（全部绿）

- `npx vitest run`（新增 + 受影响全部通过）：
  - `src/lib/landing-site/zip.test.ts`、`macros.test.ts`、`src/modules/landings/site-routes.test.ts`（16 条）
  - `src/routes/admin.test.ts`（86 条，含新增 2 条 #543 端到端：真实 ZIP 上传即解包落 KV + `/lp` 回读；
    穿越/单文件超限整包 400）
  - `src/lib/landing-delivery-runtime.test.ts` 等 8 文件（204 条）→ 总计 102 + 204 全绿。
- `npx eslint .` → **0 error**（仅 web/src 存量 301 warning，均在既有白名单，非本次改动）。
- `npx tsc --noEmit` → **0 error**。
- 改动文件 `npx prettier --write` 已执行。
- 体量/复杂度门禁：新文件均 ≤400 行、函数 ≤80 行、复杂度 ≤15（eslint 硬 error 未命中）。

## 八、验收逐条核对（#543）

| #543 验收 | 结果 |
|---|---|
| ≤5MiB ZIP（index.html+css/js/子目录）经绑定域名可访问完整站点 | ✅ 经 `/lp/site/<id>/` 可访问完整站点；index.html+css/js+子目录字节正确（测试）。绑定到既有 delivery 域裸路径映射为 remaining |
| 路径穿越拒绝 | ✅ 裸/URL 编码/反斜杠三形态均非 2xx；含穿越条目整包 400 |
| 超大包拒绝 | ✅ 整包 ≤5MiB + 单文件 ≤5MiB 双重守卫，超限整包 400 |
| CTA/Offer 宏替换在 HTML 生效 | ✅ `{offer_name}`/`{offer_value}`/`{offer}` 在服务 HTML 中替换并经 HTML 转义（端到端断言） |
| 新版本可覆盖、可切回 | ✅ 覆盖式写入 + 旧键清理，复用 KV，无 migration |

## 九、remaining（本切片未纳入，已文档化）

1. **绑定域名裸路径映射**：落地页所在 delivery 域上 `/`、`/css/…` 等裸路径 → landingId 的宿主映射
   （当前用显式 `/lp/site/<landingId>/<path>` 形式；需按「经既有 delivery 绑定域路径」接入 host/router 层）。
2. **动态逐点击 Offer 宏上下文**：静态站点服务无点击上下文，`resolveOffer` 默认 null（宏保留字面量）；
   逐点击的 CTA/Offer 替换仍由既有 `rewriteLandingCta`（delivery 运行时）承担。
   将来若需静态页也填 Offer 值，接一个 landing→Offer 元数据缓存即可。
3. **非白名单扩展名策略**：当前「跳过不服务」而非「整包拒绝」，避免 `robots.txt` 等误拒整包；如需严格白名单可收紧。
4. **R2 迁移**：站点规模增长 / 需大对象分片时迁移 `LANDING_PAGE_CACHE` → R2（本次无 R2 binding，未做）。

## Commit

- 见 git log（本报告提交时记录 hash）。