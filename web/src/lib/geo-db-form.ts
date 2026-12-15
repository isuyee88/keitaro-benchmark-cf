// geo-db-form.ts —— #1547：Geo DB 代理分类勾选（至少保留一类，禁止静默忽略取消动作）。
import type { IpProxyClass } from "../../../shared/ip-reputation";

export function isLastProxyClass(current: readonly IpProxyClass[], value: IpProxyClass): boolean {
  return current.includes(value) && current.length === 1;
}

/** 返回下一组分类与是否被“至少保留一类”的约束拦下。 */
export function toggleProxyClass(
  current: readonly IpProxyClass[],
  value: IpProxyClass,
  checked: boolean,
): { classes: IpProxyClass[]; blocked: boolean } {
  if (checked) {
    return current.includes(value)
      ? { classes: [...current], blocked: false }
      : { classes: [...current, value], blocked: false };
  }
  if (!current.includes(value)) return { classes: [...current], blocked: false };
  if (current.length === 1) return { classes: [...current], blocked: true };
  return { classes: current.filter((item) => item !== value), blocked: false };
}
