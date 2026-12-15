// cloudflare-workers-stub.ts —— 仅测试用：vitest node 环境没有 cloudflare:workers 模块。
// 生产代码（src/durable/UniqueShard.ts 等 DO 类）import { DurableObject } from "cloudflare:workers"，
// vitest.config.ts 用 resolve.alias 把该模块指到本文件，让 DO 类可被 node 直接实例化。
// DurableObject 基类在 workerd 内的行为（RPC brand/hibernation）测试不依赖——
// 构造器只存 ctx/env（与 workerd 类型声明一致：protected ctx / protected env）。

export class DurableObject {
  // 与 workerd 声明同名的 protected 字段；子类经 this.ctx.storage 访问。
  protected ctx: unknown;
  protected env: unknown;
  constructor(ctx: unknown, env: unknown) {
    this.ctx = ctx;
    this.env = env;
  }
}
/** 仅测试用：WorkerEntrypoint 基类（生产走 workerd；单测只验证 fetch 逻辑）。 */
export class WorkerEntrypoint {
  protected ctx: unknown;
  protected env: unknown;
  constructor(ctx: unknown, env: unknown) {
    this.ctx = ctx;
    this.env = env;
  }
}
export default { DurableObject, WorkerEntrypoint };
export const CloudflareWorkersModule = { DurableObject, WorkerEntrypoint };
