// use-me.ts —— #614 会话权限消费者：服务端 /auth/me 验签返回 role/permissions，
// 列表/操作层据此做只读判定（与 src/lib/users.ts 的 canAccess 同语义，不在前端新建 ACL）。
import { useQuery } from "@tanstack/react-query";

import { getToken } from "./auth";
import { queryKeys } from "./query-keys";
import { fetchMe, type Me } from "./session";

const ADMIN = "administrator";

/** 会话身份指纹：仅用于查询键隔离（不可逆），不保存/暴露原始 token。 */
function sessionFingerprint(token: string | null): string {
  if (!token) return "anon";
  let hash = 5381;
  for (let index = 0; index < token.length; index += 1) {
    hash = (hash * 33) ^ token.charCodeAt(index);
  }
  return (hash >>> 0).toString(36);
}

/** #614-C21：暴露既有会话身份键（不可逆）——详情/列表/占位缓存按身份隔离，不新建会话系统。 */
export function sessionIdentity(): string {
  return sessionFingerprint(getToken());
}

export function useMe(): {
  me: Me | undefined;
  loaded: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
} {
  // #614：按会话身份隔离缓存并立即失鲜——同文档换账号（writer→signout→reader）后，
  // 不能复用上一个身份的 me（60s stale 会让只读账号仍显示写入口）。
  const q = useQuery({
    queryKey: queryKeys.session.me(sessionFingerprint(getToken())),
    queryFn: () => fetchMe(),
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  // F-INT-04：调用方需要区分「加载中」与「加载失败」；只暴露 loaded 会让失败永久显示 Loading。
  return { me: q.data, loaded: q.isSuccess, error: q.error, refetch: q.refetch };
}

/** 读成员可读可访问数据；administrator 全放行（write 隐含可读）。 */
export function canRead(me: Me | undefined, entity: string): boolean {
  if (!me) return false;
  if (me.role === ADMIN) return true;
  return Array.isArray(me.permissions?.[entity]) && me.permissions![entity].length > 0;
}

/** 写入口判定：administrator 全放行；member 需 objects 含 write。 */
export function canWrite(me: Me | undefined, entity: string): boolean {
  if (!me) return false;
  if (me.role === ADMIN) return true;
  return Array.isArray(me.permissions?.[entity]) && me.permissions![entity].includes("write");
}
