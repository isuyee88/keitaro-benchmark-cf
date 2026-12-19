import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { parseBotUaPatterns, parseLandingRoutingResult, parseRowEntries, parseS2sEntries } from "./entity-editor-json";
import { editorSubmitBlocked } from "./entity-editor-submit";
import { parseRules, parseRulesResult } from "./lists";

// 实体编辑模块（#610/#612/#621/#615）静态回归：仓库 vitest 为 node 环境（无 DOM），
// 几何/交互由 e2e 承担；本文件守卫源码关键结构与既有契约，防后续改动误删。

const editorDir = fileURLToPath(new URL("../pages/entity-editor", import.meta.url));
const editor = [
  readFileSync(fileURLToPath(new URL("../pages/EntityEditor.tsx", import.meta.url)), "utf8"),
  ...readdirSync(editorDir)
    .filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
    .sort()
    .map((f) => readFileSync(`${editorDir}/${f}`, "utf8")),
].join("\n");
const entityModal = readFileSync(fileURLToPath(new URL("../components/EntityModal.tsx", import.meta.url)), "utf8");
const rowEditor = readFileSync(fileURLToPath(new URL("../components/RowFieldEditor.tsx", import.meta.url)), "utf8");
const s2sEditor = readFileSync(fileURLToPath(new URL("../components/S2sPostbacksEditor.tsx", import.meta.url)), "utf8");
const botUaEditor = readFileSync(fileURLToPath(new URL("../components/FlowBotUaEditor.tsx", import.meta.url)), "utf8");
const landingRouting = readFileSync(
  fileURLToPath(new URL("../components/LandingRoutingPanel.tsx", import.meta.url)),
  "utf8",
);
const api = readFileSync(fileURLToPath(new URL("../lib/api.ts", import.meta.url)), "utf8");
const entities = readFileSync(fileURLToPath(new URL("../lib/entities.ts", import.meta.url)), "utf8");
const guard = readFileSync(fileURLToPath(new URL("../lib/entity-leave-guard.ts", import.meta.url)), "utf8");
const mabDialog = readFileSync(fileURLToPath(new URL("../components/CampaignMabDialog.tsx", import.meta.url)), "utf8");
const enLocale = JSON.parse(
  readFileSync(fileURLToPath(new URL("../locales/en-US.json", import.meta.url)), "utf8"),
) as Record<string, string>;
const zhLocale = JSON.parse(
  readFileSync(fileURLToPath(new URL("../locales/zh-CN.json", import.meta.url)), "utf8"),
) as Record<string, string>;

describe("#610 实体弹窗短视口布局", () => {
  it("浮层收敛为共享 EntityModal：两处 MantineModal.Content 在组件内且恒 flex 布局，正文单一纵滚，无 55vh 上限", () => {
    const dialogs = [...entityModal.matchAll(/<MantineModal\.Content\b([\s\S]*?)<\/MantineModal\.Content>/g)];
    expect(dialogs).toHaveLength(1);
    for (const [dialog] of dialogs) {
      expect(dialog).toMatch(
        /style=\{\{\s*display: "flex",\s*flexDirection: "column",\s*maxHeight: "calc\(100dvh - 1rem\)",\s*overflow: "hidden"/,
      );
    }
    // #881 Phase2：页面只负责接线——两处浮层都走 EntityModal，不再手写 MantineModal.Root。
    expect(editor.match(/<EntityModal\b/g)).toHaveLength(2);
    expect(editor).not.toContain("MantineModal.Root");
    expect(editor).toContain('pageLayout ? "flex flex-col" : "flex min-h-0 flex-1 flex-col overflow-hidden"');
    expect(editor).toContain('className="min-h-0 overflow-y-auto px-6 py-5"');
    expect(editor).not.toContain("max-h-[55vh]");
  });
  it("关闭/遮罩/Esc 仍走同一 close 路径；遮罩/内容 testid 契约经 EntityModal 透传", () => {
    expect(editor).toContain("close: () => go(leaveTo),");
    expect(editor).toContain('overlayTestId="entity-modal-backdrop"');
    expect(editor).toContain('contentTestId="entity-modal"');
    expect(entityModal).toContain("data-testid={overlayTestId}");
    expect(entityModal).toContain("data-testid={contentTestId}");
  });
});

describe("#612 未保存草稿离开保护", () => {
  it("整棵编辑树唯一 blocker（SingleLeaveBlocker），按 nextLocation 组合判定，内嵌实例不注册", () => {
    expect(editor).toContain("function SingleLeaveBlocker()");
    expect(editor).toContain("shouldBlock: (next) => shouldBlockNavigation(next)");
    // #1540/F-UX-02：接入 #1546 共享 useUnsavedChangesGuard（SPA blocker + beforeunload 双出口）。
    expect(editor).toContain("useUnsavedChangesGuard({");
    expect(editor).toContain("isDirty: anyLeaveDirty");
    expect(editor).toContain("<ConfirmDialog {...leaveGuard.confirmProps} />");
    expect(editor).not.toContain("const blocker = useBlocker(");
    expect(editor).toContain("{!embedded && <SingleLeaveBlocker />}");
    expect(editor).toContain("registerEditTreeGuard(");
    expect(editor).toContain("stillEditing: (next) =>");
    expect(editor).toContain('new URLSearchParams(next.search).get("flow")');
    // 内嵌 Flow 实例显式 embedded：不渲染 blocker。
    expect(editor).toContain("embedded");
  });
  it("离开确认文案走语义 key，zh-CN 保持既有 e2e 契约，en-US 有对应英文", () => {
    expect(editor).toContain('title: t("editor.leave.title")');
    expect(editor).toContain('message: t("editor.leave.message")');
    expect(zhLocale["editor.leave.title"]).toBe("未保存的更改");
    expect(zhLocale["editor.leave.message"]).toBe("放弃未保存的更改？");
    expect(zhLocale["editor.leave.discard"]).toBe("放弃更改");
    expect(enLocale["editor.leave.title"]).toBeTruthy();
    expect(enLocale["editor.leave.message"]).toBeTruthy();
    expect(enLocale["editor.leave.title"]).not.toBe(zhLocale["editor.leave.title"]);
    for (const key of [
      "editor.leave.title",
      "editor.leave.message",
      "editor.leave.discard",
      "editor.leave.cancel",
      "editor.createFlow.discardTitle",
      "editor.createFlow.discardMessage",
      "editor.createFlow.discardConfirm",
    ]) {
      expect(enLocale[key], key).toBeTruthy();
      expect(zhLocale[key], key).toBeTruthy();
    }
  });
  it("成功基线绑定提交瞬间快照（form + Flow payload），慢保存期间新编辑保持 dirty", () => {
    expect(editor).toContain("submittedFormSnapshot");
    expect(editor).toContain("submittedPayloadSnapshot");
    expect(editor).toContain("markCleanSnapshot(submittedFormSnapshot.current)");
    expect(editor).toContain("flowPayloadCleanRef.current = payload ?? submittedPayloadSnapshot.current");
    expect(editor).toContain("opts.markPayloadClean()");
    // Flow rows/pools/monitoring 计入脏。
    expect(editor).toContain("flowPayloadNowRef.current !== flowPayloadCleanRef.current");
  });
  it("Flow 内嵌 Esc 豁免保留；保存/删除成功先标记 clean 再导航", () => {
    // Campaign 页面 Esc 兜底：Flow 覆盖层 / Create Flow / Attach / MAB / 确认弹窗打开时不得抢先离开。
    expect(editor).toContain("!params.flowOverlayId &&");
    expect(editor).toContain("!params.flowOpen &&");
    expect(editor).toContain("!params.attachOpen &&");
    expect(editor).toContain("!params.mabOpen &&");
    expect(editor).toContain("!params.editorConfirm");
    expect(editor).toContain("opts.navigate(opts.leaveTo);");
    expect(editor).toContain("opts.markCleanSnapshot(opts.submittedFormSnapshot.current);");
  });
  it("createFlow 内不再写父提交快照（子成功不可清父）", () => {
    const start = editor.indexOf("const createFlow =");
    const block = editor.slice(start, start + 400);
    expect(block).not.toContain("markSubmitted(");
  });
  it("leave-guard 模块提供组合注册、按 next 判定与计数", () => {
    expect(guard).toContain("export function registerEditTreeGuard");
    expect(guard).toContain("export function shouldBlockNavigation");
    expect(guard).toContain("stillEditing(next");
  });
  it("Domains 批量追加：仅非空有效草稿计入脏；稳定 id 身份清理（成功且值相同）、primary 消费一次、batchBusy 防重", () => {
    expect(editor).toContain('(params.name === "domains" && params.moreHosts.some((row) => row.value.trim() !== ""))');
    expect(editor).toContain("succeededIds");
    expect(editor).toContain("stillSame && succeededIds.has(row.id)");
    expect(editor).toContain("if (batchBusy) return;");
    expect(editor).toContain('String(opts.formRef.current.hostname ?? "").trim() === primary');
    expect(editor).toContain("batchBusy,");
    expect(editor).toContain('{ id: crypto.randomUUID(), value: "" }');
    expect(editor).toContain("x.id === row.id");
    // 不按 index/成功 hostname 集合充当身份。
    expect(editor).not.toContain("succeededIndexes");
  });
  it("standalone Flow 成功基线：与已提交载荷一致（恢复派生基线优先，否则提交瞬间快照），不匹配保持脏", () => {
    expect(editor).toContain("pendingRecoveryBaseline");
    expect(editor).toContain("recoveryBaselineRef");
    expect(editor).toContain("derived.form === currentForm");
    expect(editor).toContain("submittedFormSnapshot.current === currentForm");
    expect(editor).toContain("markCleanSnapshot(derived.form)");
    // 成功基线必须是同一请求的派生 payload，不能用响应时的 flowPayloadNowRef（异步导入竞态）。
    expect(editor).toContain("flowState.markPayloadClean(derived.payload);");
    expect(editor).not.toContain("flowPayloadCleanRef.current = flowPayloadNowRef.current;");
    expect(editor).toContain('if (name === "campaigns") resetInlineFlow();');
  });
  it("Flow 恢复载荷防御不完整收据（缺省 monitoring/rows/pools 不崩溃）", () => {
    expect(editor).toContain("Array.isArray(payload.monitoring_tasks) ? payload.monitoring_tasks : []");
    expect(editor).toContain("Array.isArray(payload.rows) ? parseFlowRows(payload.rows) : []");
    expect(editor).toContain('function safePool(raw: unknown, key: "landing_id" | "offer_id"): FlowPoolEntry[] {');
  });
  it("entityRef 字段带稳定 testid（#474/#621 同款实践，修复 i18n label 定位）", () => {
    expect(editor).toContain("testId={testId}");
  });
  it("Domains 批量 HTML required/业务校验按有效行语义；主域名单条保存、全部空拒绝提交", () => {
    expect(editor).toContain("required={Boolean(f.required) && !batchHostRelaxed}");
    expect(editor).toContain('moreHosts.some((row) => row.value.trim() !== "")');
    expect(editor).toContain("domainsBatchEmpty");
    // primary-only 必须走普通单条保存（旧 `if (validRows.length === 0) return;` 会吞掉提交）。
    expect(editor).toContain("if (!primary && validRows.length === 0) return;");
    expect(editor).toContain("if (primary && validRows.length === 0) return triggerSingleSave();");
    expect(editor).not.toContain("if (validRows.length === 0) return;");
  });
  it("Flow 脏签名排除随机 UI key；恢复触发用稳定业务签名", () => {
    expect(editor).toContain("monitoringDrafts.map((draft) => draft.form)");
    expect(editor).toContain("recoverySignature");
    expect(editor).toContain("create_request_id");
  });
});

describe("#621 字段级校验错误", () => {
  it("ApiError 暴露类型化 fieldIssues，message 拼接契约保留", () => {
    expect(api).toContain("get fieldIssues(): ReadonlyArray<{ path: string; message: string }>");
    expect(api).toContain("validationDetails(this.payload?.issues)");
    expect(api).toContain("const detailText = details.map(({ path, message: detail }) =>");
  });
  it("编辑器以字段 key 匹配 issue.path 注入字段错误，未知路径留在总提示", () => {
    expect(editor).toContain("err instanceof ApiError ? err.fieldIssues : []");
    expect(editor).toContain("fieldIssueFor(f.key)");
    expect(editor).toContain("field-error-${name}-${f.key}");
    expect(editor).toContain('data-testid="entity-form-error"');
  });
});

describe("#615 Campaign Tracking 标签与产物", () => {
  it("标签与实际产物对齐：两入口标注同一稳定投放地址，testid/关键说明保留", () => {
    expect(editor).toContain("Campaign tracking link");
    expect(editor).toContain("For landing pages");
    expect(editor).toContain('data-testid="tracking-method-js"');
    expect(editor).toContain('data-testid="tracking-method-code"');
    expect(editor).toContain("已保存的 Campaign / Flow 配置");
  });
  it("不改签名与协议：createTrackingLink 参数形状不变", () => {
    expect(entities).toContain("export async function createTrackingLink(");
    expect(entities).toContain("macros: readonly string[] = []");
    expect(entities).toContain("TrackingLinkTargets");
  });
});

describe("常用宏一键追加（RowsEditor macros）", () => {
  it("术语库提供常用点击态宏并挂到网络 Offer parameters / 源 Parameters 的行编辑器", () => {
    expect(editor).toContain("const CLICK_MACROS = [");
    for (const token of [
      "{click_id}",
      "{subid}",
      "{sub_id_1}",
      "{external_id}",
      "{source}",
      "{keyword}",
      "{cost}",
      "{currency}",
    ]) {
      expect(editor).toContain(`"${token}"`);
    }
    expect(editor).toContain('sources: {\n    api_config: { label: "Parameter", macros: CLICK_MACROS },');
    expect(editor).toContain('offer_parameters: { label: "Offer parameter", macros: CLICK_MACROS },');
  });
  it("RowsEditor 渲染宏条并切到最近聚焦行追加；无行时新建一行", () => {
    expect(editor).toContain("macros?: string[]");
    expect(rowEditor).toContain("const appendMacro = (token: string) => {");
    expect(rowEditor).toContain(
      "const target = activeIdx >= 0 && activeIdx < rows.length ? activeIdx : rows.length - 1;",
    );
    expect(rowEditor).toContain("value: r.value + token");
    expect(rowEditor).toContain('const first = [{ name: "", value: token }];');
    expect(rowEditor).toContain("setActiveIdx(0);");
    expect(rowEditor).toContain('data-testid={`macros-${label.toLowerCase().replace(/\\s+/g, "-")}`}');
    expect(rowEditor).toContain('aria-label={t("rowField.appendMacro", { token })}');
    // blur-before-click 时序：焦点离开整个编辑器才重置目标行（宏条在容器内，点击不丢聚焦行）。
    expect(rowEditor).toContain("const keepRowFocus = (e: FocusEvent<HTMLDivElement>) => {");
    expect(rowEditor).toContain("containerRef.current?.contains(e.relatedTarget");
    expect(rowEditor).toContain("onBlur={keepRowFocus}");
  });
});

describe("#1540 编辑器错误恢复、提交门与路由状态", () => {
  it("F-EDITOR-03：编辑体 key 含实体名 + 记录 id (+ Offer 会话身份)，id 变化整棵重建", () => {
    expect(editor).toContain(
      'const identityKey = `${props.name}:${props.recordId ?? routeId ?? "new"}:${offersIdentity}`;',
    );
    expect(editor).toContain("const { id: routeId } = useParams();");
    expect(editor).toContain("<EntityEditorBody key={identityKey} {...props} />");
    expect(editor).not.toContain('key={props.name === "offers" ? sessionIdentity() : "entity"}');
  });

  it("F-EDITOR-01：Landing 分支三态——加载/查询失败 Retry/成功；失败不渲染可提交表单", () => {
    const start = editor.indexOf("function LandingWorkspaceBody(");
    const end = editor.indexOf("export function LandingEditorSection(");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const landing = editor.slice(start, end);
    expect(landing).toContain("detailError");
    expect(landing).toContain("if (!isNew && !qIsError && seenQData === null) return");
    expect(landing).toContain("if (qIsError) return <>{detailError}</>;");
    // 失败/未加载由同一 saveDisabled 门阻断提交（含 detailBlocked）。
    expect(editor).toContain("detailBlocked: !opts.isNew && (!opts.qIsSuccess || opts.seenQData === null),");
  });

  it("F-FORM-01：Save disabled 与 onSubmit/提交入口共用纯函数门，同步防重", () => {
    expect(editor).toContain("editorSubmitBlocked({");
    expect(editor).toContain("if (saveDisabled || saveGateRef.current) return;");
    expect(editor).toContain("saveGateRef.current = true;");
    expect(editor).toContain("onSettled: () => {");
    expect(editor).toContain("saveGateRef.current = false;");
    // 三处表单 onSubmit 都不再只查 selectorCatalogBlocked。
    expect(
      (editor.match(/if \(!?(?:props\.)?saveDisabled\) (?:return|.*(?:onSubmit|submit)\(\))/g) ?? []).length,
    ).toBeGreaterThanOrEqual(3);
    expect(editor).toContain("disabled={saveDisabled}");
    expect(editor).not.toContain("if (!selectorCatalogBlocked) submit();");
    expect(editor).not.toContain("if (!selectorCatalogBlocked) void submit();");
    expect(editor).not.toContain("if (!selectorCatalogBlocked) save.mutate();");
  });

  it("F-FORM-01：editorSubmitBlocked 逐维阻断（pending/校验/详情/选择器/权限/名单/必填名/创建/批量）", () => {
    expect(editorSubmitBlocked({ savePending: false })).toBe(false);
    const blocked: Array<Parameters<typeof editorSubmitBlocked>[0]> = [
      { savePending: true },
      { savePending: false, batchBusy: true },
      { savePending: false, domainsBatchEmpty: true },
      { savePending: false, creationPending: true },
      { savePending: false, creationLocked: true },
      { savePending: false, validationError: "invalid" },
      { savePending: false, detailBlocked: true },
      { savePending: false, selectorCatalogBlocked: true },
      { savePending: false, offersBlocked: true },
      { savePending: false, listsInvalid: true },
      { savePending: false, missingRequiredName: true },
    ];
    for (const state of blocked) expect(editorSubmitBlocked(state)).toBe(true);
    expect(editorSubmitBlocked({ savePending: false, validationError: "" })).toBe(false);
  });

  it("F-MODAL-04：整页编辑器操作栏固化（sticky header + page 对象粘底 footer / 流式 form）", () => {
    expect((editor.match(/sticky top-\[44px\] z-10/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(editor).toContain("sticky bottom-0 z-10");
    // page 对象：form 改为流式布局让 form 内粘底 footer 相对视口生效；modal 回退保留 flex 填充。
    expect(editor).toContain('pageLayout ? "flex flex-col" : "flex min-h-0 flex-1 flex-col overflow-hidden"');
    expect(editor).toContain('{renderFooter(isNew ? ui.submitLabel : "Save")}');
    expect(editor).toContain("const pageLayout = PAGE_EDITOR_ENTITIES.has(name);");
  });

  it("F-EDITOR-04：当前 Tab 写入 URL（?tab=），刷新/后退恢复且保留 ?flow", () => {
    expect(editor).toContain('useState(() => tabFromUrl(searchParams.get("tab")))');
    expect(editor).toContain('params.set("tab", next)');
    expect(editor).toContain('params.delete("tab")');
    expect(editor).toContain("onClick={() => changeTab(t)}");
    // 无 Tab 的实体（landings/sources/...）不写 tab 参数：changeTab 仅由 tabs UI/内联动作调用。
    expect(editor).toContain("export function useEditorTabsState(\n  editorTabs: readonly string[] | undefined,");
  });

  it("F-FORM-03：非法历史 JSON 保留原文并进入 repair 态，不在首次编辑时静默清空", () => {
    expect(rowEditor).toContain("parseRowEntries");
    // #1549 follow-up：repair 文案迁入语义 key，英文回归值保留在 locale。
    expect(rowEditor).toContain('t("rowField.repair", { label })');
    expect(enLocale["rowField.repair"]).toContain("rows could not be read as JSON");
    expect(enLocale["rowField.repair"]).toContain("it has not been cleared");
    expect(s2sEditor).toContain("parseS2sEntries");
    expect(s2sEditor).toContain('t("s2sEditor.repair")');
    expect(enLocale["s2sEditor.repair"]).toContain("S2S postbacks could not be read as JSON");
    expect(botUaEditor).toContain("parseBotUaPatterns");
    expect(botUaEditor).toContain('t("flowBotUa.repair")');
    expect(enLocale["flowBotUa.repair"]).toContain("Saved Bot UA patterns could not be read as JSON");
    expect(landingRouting).toContain("parseLandingRoutingResult");
    expect(landingRouting).toContain('t("landingRouting.repair")');
    expect(enLocale["landingRouting.repair"]).toContain("Saved routing JSON could not be read");
    // Campaign Lists 的 repair 在 EntityEditor 内完成（CampaignLists.tsx 由 #1539 并行修改，避免冲突）。
    expect(editor).toContain("parseRulesResult");
    expect(editor).toContain("campaign-lists-repair");
    expect(editor).toContain("Saved list JSON could not be read");
    expect(editor).toContain("(listsMalformed || campaignListsInvalid");
  });

  it("F-MODAL-03：Create Flow 草稿计入编辑树 dirty；脏关闭弹确认，pending/locked 禁止关闭", () => {
    expect(editor).toContain("inlineFlowDraftDirty({");
    expect(editor).toContain('(params.name === "campaigns" && params.inlineFlowDirty)');
    expect(editor).toContain("const flowCloseBlocked = creation.isPending || creation.locked;");
    expect(editor).toContain("const requestCloseInlineFlow = () => {");
    expect(editor).toContain("if (flowCloseBlocked) return;");
    expect(editor).toContain('title: t("editor.createFlow.discardTitle")');
    expect(editor).toContain('message: t("editor.createFlow.discardMessage")');
    expect(editor).toContain("if (params.flowOpen) params.requestCloseInlineFlow();");
    // 遮罩（EntityModal onClose）、X、Cancel 与 Esc 全部走受保护关闭路径。
    expect(editor).toContain("onClose={onRequestClose}");
    expect(editor).toContain("onClick={onRequestClose}");
    expect(editor).toContain("disabled={flowCloseBlocked}");
  });

  it("F-MODAL-02：MAB 弹窗改走共享 Modal dialog 栈（Esc 栈顶独占）；Campaign 层排除 MAB 打开态", () => {
    expect(editor).toContain("onOpenChange={setMabOpen}");
    expect(editor).toContain("const [mabOpen, setMabOpen] = useState(false);");
    expect(mabDialog).toContain('from "./Modal"');
    expect(mabDialog).not.toMatch(/import\s*\{\s*Modal\s*\}\s*from\s*"@mantine\/core"/);
    expect(mabDialog).toContain("closeDisabled={apply.isPending}");
    expect(mabDialog).toContain("onOpenChange");
  });

  it("F-CROSS-14：EntityEditor 字段错误以 aria-invalid/aria-describedby 关联错误文本 id", () => {
    expect(editor).toContain("fieldErrorId: (key: string) => `field-error-${name}-${key}`");
    expect(editor).toContain('"aria-invalid": true as const');
    expect(editor).toContain('"aria-describedby": errorId');
    expect(editor).toContain("errorId={fieldErrorId(f.key)}");
    expect(editor).toContain("id={errorId}");
    // 错误摘要保持可读的 role=alert。
    expect(editor).toContain('data-testid="entity-validation-error"');
    expect(editor).toContain('data-testid="entity-form-error"');
  });

  it("F-CROSS-14：四个编辑器组件把 repair 错误与修复输入框程序化关联", () => {
    for (const [label, source] of [
      ["RowFieldEditor", rowEditor],
      ["S2sPostbacksEditor", s2sEditor],
      ["FlowBotUaEditor", botUaEditor],
      ["LandingRoutingPanel", landingRouting],
    ] as const) {
      expect(source, label).toContain("aria-invalid");
      expect(source, label).toContain("aria-describedby");
      expect(source, label).toContain("useId()");
    }
  });

  it("F-UX-01：EntityEditor 不再使用不透明 _24 key，改用语义 common.close", () => {
    expect(editor).not.toContain('t("_24")');
    expect(editor).toContain('t("common.close")');
    expect(enLocale["common.close"]).toBe("Close");
    expect(zhLocale["common.close"]).toBe("关闭");
  });
});

describe("#1540 历史 JSON 往返契约（纯函数）", () => {
  it("parseRowEntries：空/数组/对象兼容；损坏或不可还原形态返回原文 repair", () => {
    expect(parseRowEntries("")).toEqual({ ok: true, rows: [] });
    expect(parseRowEntries('[{"name":"a","value":"b"}]')).toEqual({ ok: true, rows: [{ name: "a", value: "b" }] });
    expect(parseRowEntries('{"a":"b"}')).toEqual({ ok: true, rows: [{ name: "a", value: "b" }] });
    expect(parseRowEntries("{broken")).toEqual({ ok: false, raw: "{broken" });
    expect(parseRowEntries('"scalar"')).toEqual({ ok: false, raw: '"scalar"' });
    expect(parseRowEntries('[{"name":"a","value":"b"}, 1]')).toEqual({
      ok: false,
      raw: '[{"name":"a","value":"b"}, 1]',
    });
  });

  it("parseS2sEntries：非数组/损坏/非对象项返回 repair；合法数组规范化 method/statuses/params", () => {
    expect(parseS2sEntries("")).toEqual({ ok: true, rows: [] });
    expect(parseS2sEntries("{broken")).toEqual({ ok: false, raw: "{broken" });
    expect(parseS2sEntries('{"name":"x"}')).toEqual({ ok: false, raw: '{"name":"x"}' });
    expect(parseS2sEntries("[1]")).toEqual({ ok: false, raw: "[1]" });
    const rows = parseS2sEntries(
      '[{"name":"post","value":"https://x.example","method":"POST","statuses":["sale"],"params":[{"name":"subid","value":"{subid}"}]}]',
    );
    expect(rows.ok && rows.rows).toEqual([
      {
        name: "post",
        value: "https://x.example",
        method: "POST",
        statuses: ["sale"],
        params: [{ name: "subid", value: "{subid}" }],
      },
    ]);
  });

  it("parseBotUaPatterns：null/空串=无模式；损坏/非数组 repair；合法数组保留行内未知键", () => {
    expect(parseBotUaPatterns(null)).toEqual({ ok: true, patterns: [] });
    expect(parseBotUaPatterns("")).toEqual({ ok: true, patterns: [] });
    expect(parseBotUaPatterns("{broken")).toEqual({ ok: false, raw: "{broken" });
    expect(parseBotUaPatterns('{"pattern":"x"}')).toEqual({ ok: false, raw: '{"pattern":"x"}' });
    const parsed = parseBotUaPatterns('[{"pattern":"qa","enabled":true,"comment":"","future":1}]');
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect((parsed.patterns[0] as BotUaPatternWithExtras).future).toBe(1);
  });

  it("parseLandingRoutingResult：合法空数组 vs 损坏原文；schema 失败返回 repair", () => {
    expect(parseLandingRoutingResult("")).toEqual({ ok: true, rules: [] });
    expect(parseLandingRoutingResult("[]")).toEqual({ ok: true, rules: [] });
    expect(parseLandingRoutingResult("{broken")).toEqual({ ok: false, raw: "{broken" });
    expect(parseLandingRoutingResult("{}")).toEqual({ ok: false, raw: "{}" });
    const valid = JSON.stringify([
      {
        id: "r1",
        name: "Rule",
        enabled: true,
        filters: "",
        variants: [{ id: "v1", name: "A", weight: 100, type: "local" }],
      },
    ]);
    const parsed = parseLandingRoutingResult(valid);
    expect(parsed.ok && parsed.rules).toHaveLength(1);
    // 修复后（合法 JSON）可继续编辑；写回使用同一 schema 序列化。
    expect(parsed.ok && JSON.stringify(parsed.rules[0])).toContain('"variants"');
  });

  it("parseRulesResult：损坏/非数组/未知类型 repair 原文；合法规则与宽松 parseRules 一致", () => {
    expect(parseRulesResult("")).toEqual({ ok: true, rules: [] });
    const good = '[{"type":"ip","value":"1.2.3.0/24"}]';
    expect(parseRulesResult(good)).toEqual({ ok: true, rules: [{ type: "ip", value: "1.2.3.0/24" }] });
    expect(parseRules(good)).toEqual([{ type: "ip", value: "1.2.3.0/24" }]);
    expect(parseRulesResult("not-json")).toMatchObject({ ok: false, raw: "not-json" });
    expect(parseRulesResult("{}")).toMatchObject({ ok: false, raw: "{}" });
    expect(parseRulesResult('[{"type":"domain","value":"x"}]')).toMatchObject({ ok: false });
  });
});

// 行内未知键必须原样回写（读回宽松 → 写回保留），防止 schema 归一化丢字段。
type BotUaPatternWithExtras = { pattern: string; enabled: boolean; comment: string; future?: number };
