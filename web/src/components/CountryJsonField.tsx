import CountrySelect from "./CountrySelect";

/** Keep persisted JSON untouched until the user edits this note-only field. */
export default function CountryJsonField({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  let countries: string[] | null = null;
  try {
    const parsed: unknown = value.trim() ? JSON.parse(value) : [];
    if (Array.isArray(parsed) && parsed.every((country) => typeof country === "string")) countries = parsed;
  } catch {
    // Preserve malformed historical values for explicit repair, never replace them with an empty array.
  }
  return (
    <div className="space-y-2">
      {countries === null ? (
        <>
          <p role="alert" className="text-sm text-[var(--tc-danger)]">
            Countries could not be read. Repair the original JSON below; it has not been cleared.
          </p>
          <textarea
            aria-label="Countries JSON (repair)"
            className="tc-input h-auto w-full py-2 font-mono text-xs"
            rows={4}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </>
      ) : (
        <CountrySelect value={countries} onChange={(next) => onChange(JSON.stringify(next))} />
      )}
      <p className="text-xs text-[var(--tc-muted)]">
        Notes only. Country targeting is configured in Flow filters. Up to 100 country codes can be saved.
      </p>
    </div>
  );
}
