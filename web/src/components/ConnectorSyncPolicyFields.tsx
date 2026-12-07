export interface ConnectorCredentialMeta {
  hasStoredCredential: boolean;
  hint: string;
  updatedAt: string | null;
}

export function StoredCredentialBadge({
  cred,
  busy,
  onClear,
}: {
  cred?: ConnectorCredentialMeta;
  busy: boolean;
  onClear: () => void;
}) {
  if (!cred?.hasStoredCredential) return null;
  return (
    <span className="flex items-center gap-1 text-[var(--tc-pos)]">
      Stored ({cred.hint})
      <button type="button" className="tc-link text-xs" disabled={busy} onClick={onClear}>
        Clear
      </button>
    </span>
  );
}

export function SyncPolicySelectors<P extends string>({
  syncMode,
  syncIntervalMinutes,
  updatePolicy,
  policyLabel,
  policyOptions,
  onChangeMode,
  onChangeInterval,
  onChangePolicy,
}: {
  syncMode: "manual" | "scheduled";
  syncIntervalMinutes: number;
  updatePolicy: P;
  policyLabel: string;
  policyOptions: ReadonlyArray<{ value: P; label: string }>;
  onChangeMode: (v: "manual" | "scheduled") => void;
  onChangeInterval: (v: number) => void;
  onChangePolicy: (v: P) => void;
}) {
  return (
    <>
      <label className="block text-xs text-[var(--tc-text-muted)]">
        Sync Mode
        <select
          className="tc-input mt-1 w-full"
          value={syncMode}
          onChange={(e) => onChangeMode(e.target.value as "manual" | "scheduled")}
        >
          <option value="manual">Manual only</option>
          <option value="scheduled">Scheduled (Auto)</option>
        </select>
      </label>
      <label className="block text-xs text-[var(--tc-text-muted)]">
        {policyLabel}
        <select
          className="tc-input mt-1 w-full"
          value={updatePolicy}
          onChange={(e) => onChangePolicy(e.target.value as P)}
        >
          {policyOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
      {syncMode === "scheduled" && (
        <label className="block text-xs text-[var(--tc-text-muted)] sm:col-span-2">
          Auto-Sync Interval
          <select
            className="tc-input mt-1 w-full"
            value={syncIntervalMinutes}
            onChange={(e) => onChangeInterval(Number(e.target.value))}
          >
            <option value={15}>Every 15 minutes</option>
            <option value={30}>Every 30 minutes</option>
            <option value={60}>Every 1 hour</option>
            <option value={360}>Every 6 hours</option>
            <option value={1440}>Every 24 hours</option>
          </select>
        </label>
      )}
    </>
  );
}
