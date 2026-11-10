/** #190 public seam. The RED checkpoint intentionally has no ledger implementation. */
export function buildFlowClickHourQuery(..._args: unknown[]): never {
  throw new Error("Flow click ledger is not implemented");
}

export async function rollupFlowClickHour(..._args: unknown[]): Promise<never> {
  throw new Error("Flow click ledger is not implemented");
}

export async function readFlowClickHistory(..._args: unknown[]): Promise<never> {
  throw new Error("Flow click ledger is not implemented");
}
