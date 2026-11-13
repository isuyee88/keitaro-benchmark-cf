/** Shared eligibility for relation candidates and an already selected detail. */
export function canSelectEntityReference(row: Record<string, unknown> | undefined, state?: string): boolean {
  return Boolean(
    row &&
    !row.archived_at &&
    row.status !== "archived" &&
    row.state !== "archived" &&
    (!state || (row.state ?? row.status) === state),
  );
}
