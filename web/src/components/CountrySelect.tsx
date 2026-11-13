import { useId, useState } from "react";
import { COUNTRIES, countryCode, countryLabel, normalizeCountryValues } from "../../../shared/countries";

/** Adds canonical codes while keeping unknown historical values visible and explicitly removable. */
export default function CountrySelect({
  value,
  onChange,
  label = "Countries",
  disabled = false,
}: {
  value: readonly string[];
  onChange: (values: string[]) => void;
  label?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const selected = normalizeCountryValues(value);
  const query = search.trim().toLocaleLowerCase("en");
  const options = COUNTRIES.filter(
    (country) =>
      !selected.includes(country.code) &&
      (!query || country.code.toLowerCase().includes(query) || country.name.toLocaleLowerCase("en").includes(query)),
  );
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="mb-1 text-sm">{label}</legend>
      <input
        id={`${id}-search`}
        type="search"
        className="tc-input w-full"
        aria-label={`Search ${label}`}
        placeholder="Search country name or code"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <select
        aria-label={label}
        aria-describedby={`${id}-help`}
        multiple
        size={6}
        className="tc-select w-full"
        style={{ height: "auto", minHeight: 144 }}
        value={[]}
        onChange={(event) =>
          onChange(
            normalizeCountryValues([
              ...selected,
              ...Array.from(event.target.selectedOptions, (option) => option.value),
            ]),
          )
        }
      >
        {options.map((country) => (
          <option key={country.code} value={country.code}>
            {country.name} ({country.code})
          </option>
        ))}
      </select>
      {options.length === 0 && (
        <p role="status" className="text-xs text-[var(--tc-muted)]">
          No unselected countries match.
        </p>
      )}
      <div className="flex flex-wrap gap-2" aria-label={`Selected ${label}`}>
        {selected.map((country) => {
          const code = countryCode(country);
          return (
            <span
              key={country}
              className="inline-flex items-center gap-1 rounded border border-[var(--tc-border)] px-2 py-1 text-xs"
            >
              {countryLabel(country)}
              {code ? ` (${code})` : ""}
              <button
                type="button"
                className="tc-link"
                aria-label={`Remove country ${country}`}
                onClick={() => onChange(selected.filter((value) => value !== country))}
              >
                ×
              </button>
            </span>
          );
        })}
      </div>
      {selected.length > 0 && (
        <button type="button" className="tc-btn text-xs" onClick={() => onChange([])}>
          Clear {label}
        </button>
      )}
      <p id={`${id}-help`} className="text-xs text-[var(--tc-muted)]">
        Select countries to add them; remove a selected country with ×. Names are displayed and codes are saved. Unknown
        historical values are kept until you remove them.
      </p>
    </fieldset>
  );
}
