// entity-editor-submit.ts —— #1540/F-FORM-01：实体编辑器统一提交门。
//
// 之前三处 <form onSubmit> 只检查 selectorCatalogBlocked，Save 按钮上的 disabled 条件
// （pending / 校验错误 / 详情未加载 / 批量/创建进行中 / 权限只读）在 Enter 隐式提交时全部被绕过，
// 可能重复写或提交已知无效数据。把「按钮 disabled」与「onSubmit 守卫」收敛到同一个纯谓词，
// 接线在 EntityEditor.tsx：`const saveDisabled = editorSubmitBlocked({...})`。

export interface EditorSubmitBlockState {
  /** save mutation 进行中（慢保存期间 Enter 必须忽略）。 */
  savePending: boolean;
  /** Domains 新建批量循环进行中。 */
  batchBusy?: boolean;
  /** Domains 批量提交：主域名与追加行全空。 */
  domainsBatchEmpty?: boolean;
  /** Flow 新建（共用 recovery 的创建）进行中/待恢复。 */
  creationPending?: boolean;
  creationLocked?: boolean;
  /** 前端校验错误（schema/filters/inbound/landing/...）。 */
  validationError?: string;
  /** 编辑对象详情尚未成功加载（Loading/Error 态）。 */
  detailBlocked?: boolean;
  /** template 选择器目录仍在加载或不可用。 */
  selectorCatalogBlocked?: boolean;
  /** 当前会话对 Offer 只读。 */
  offersBlocked?: boolean;
  /** Campaign Lists 规则无效。 */
  listsInvalid?: boolean;
  /** 必填名称缺失（Campaign / Landing 的保存按钮既有条件）。 */
  missingRequiredName?: boolean;
}

/** 与 Save 按钮 disabled 完全同源的提交门：true 时按钮禁用且 Enter/Submit 不触发写请求。 */
export function editorSubmitBlocked(state: EditorSubmitBlockState): boolean {
  return Boolean(
    state.savePending ||
    state.batchBusy ||
    state.domainsBatchEmpty ||
    state.creationPending ||
    state.creationLocked ||
    state.validationError ||
    state.detailBlocked ||
    state.selectorCatalogBlocked ||
    state.offersBlocked ||
    state.listsInvalid ||
    state.missingRequiredName,
  );
}
