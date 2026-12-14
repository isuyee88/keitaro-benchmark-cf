/**
 * money.ts —— 金额两位四舍五入的单一事实源（B12 收编 connector 计划与 ledger 对账两侧的重复实现）。
 * 仅承载「金额展示/账本求和」的舍入原语；不引入其它工具函数（避免万能 utils）。
 */

/** 金额：×100 后四舍五入再 ÷100（银行家舍入不适用，以既有两侧为准）。 */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
