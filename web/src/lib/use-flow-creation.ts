import { useEffect, useRef, useState } from "react";
import { apiFetch, ApiError } from "./api";
import {
  clearFlowCreationRecovery,
  readFlowCreationRecovery,
  saveFlowCreationRecovery,
  type Recovery,
} from "./flow-creation-recovery";

const emptyRecovery: Recovery = { payload: null, error: "" };
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const definitelyRejected = (error: unknown) =>
  error instanceof ApiError &&
  ([400, 401, 403, 404, 422].includes(error.status) ||
    (error.status === 409 && error.code === "flow_create_not_committed"));

/** One request identity for both creation entries, including unknown-result recovery. */
export function useFlowCreation(scope: string | null, onSuccess: () => void) {
  const [state, setState] = useState(() => ({
    scope,
    recovery: scope ? readFlowCreationRecovery(scope) : emptyRecovery,
    pending: false,
    error: "",
  }));
  const active = useRef(true);
  const busy = useRef(false);
  const generation = useRef(0);
  const currentScope = useRef(scope);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  if (state.scope !== scope) {
    generation.current += 1;
    currentScope.current = scope;
    busy.current = false;
    setState({ scope, recovery: scope ? readFlowCreationRecovery(scope) : emptyRecovery, pending: false, error: "" });
  }

  async function submit(build?: () => Record<string, unknown>) {
    if (!scope || state.scope !== scope || busy.current || state.recovery.error) return;
    const previousUnknown = Boolean(state.recovery.payload);
    let requestId = "";
    let submissionId = "";
    let sent = false;
    busy.current = true;
    const attempt = ++generation.current;
    const isCurrent = () => active.current && currentScope.current === scope && generation.current === attempt;
    setState((current) => ({ ...current, pending: true, error: "" }));
    try {
      const payload = state.recovery.payload ?? { ...build!(), create_request_id: crypto.randomUUID() };
      requestId = String(payload.create_request_id);
      submissionId = saveFlowCreationRecovery(scope, payload);
      const recovery = readFlowCreationRecovery(scope);
      if (!recovery.payload || recovery.error)
        throw new Error(recovery.error || "Could not verify saved Flow recovery.");
      if (isCurrent()) setState((current) => ({ ...current, recovery }));
      // Use the serialized snapshot, not mutable editor state or a newly selected Campaign.
      sent = true;
      const response = await apiFetch<{ ok: true; row: Record<string, unknown>; monitoring_tasks?: unknown }>(
        "/api/admin/flows",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(recovery.payload),
        },
      );
      if (!response?.ok || !response.row || !/^[1-9]\d*$/.test(String(response.row.id)))
        throw new Error("The server returned an incomplete Flow creation response.");
      const tasks = response.monitoring_tasks;
      if (
        !Array.isArray(tasks) ||
        tasks.length !== recovery.payload.monitoring_tasks.length ||
        tasks.some((task: unknown) => {
          if (!task || typeof task !== "object" || Array.isArray(task)) return true;
          const row = task as Record<string, unknown>;
          return !Number.isSafeInteger(row.id) || Number(row.id) < 1 || String(row.flow_id) !== String(response.row.id);
        }) ||
        new Set(tasks.map((task) => task.id)).size !== tasks.length
      )
        throw new Error("The server returned an incomplete Monitoring creation receipt.");
      clearFlowCreationRecovery(scope, { requestId, submissionId });
      if (isCurrent()) {
        setState({ scope, recovery: emptyRecovery, pending: false, error: "" });
        onSuccess();
      }
    } catch (error) {
      const rejected = !previousUnknown && (!sent || definitelyRejected(error));
      if (rejected && submissionId) clearFlowCreationRecovery(scope, { requestId, submissionId });
      if (isCurrent())
        setState((current) => ({
          ...current,
          pending: false,
          recovery: rejected ? emptyRecovery : current.recovery,
          error: message(error),
        }));
    } finally {
      if (isCurrent()) busy.current = false;
    }
  }

  return {
    submit,
    retry: () => submit(),
    isPending: state.pending,
    locked: Boolean(state.recovery.payload || state.recovery.error),
    error: state.recovery.error || state.error,
    recovery: state.recovery,
  };
}
