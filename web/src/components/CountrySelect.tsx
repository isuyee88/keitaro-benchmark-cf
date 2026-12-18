/**
 * @module web/src/components/CountrySelect
 * Multi-country selector with search filtering, canonical code normalization, and removal chips.
 */
import { useId, useState } from "react";
import { Button, NativeSelect, TextInput, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { COUNTRIES, countryCode, countryLabel, normalizeCountryValues } from "../../../shared/countries";

/** Adds canonical codes while keeping unknown historical values visible and explicitly removable. */
export default function CountrySelect({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: readonly string[];
  onChange: (values: string[]) => void;
  label?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const resolvedLabel = label ?? t("countrySelect.label", { defaultValue: "Countries" });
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
      <legend className="mb-1 text-sm">{resolvedLabel}</legend>
      <TextInput
        id={`${id}-search`}
        type="search"
        size="xs"
        aria-label={t("countrySelect.searchAria", {
          label: resolvedLabel,
          defaultValue: `Search ${resolvedLabel}`,
        })}
        placeholder={t("countrySelect.searchPlaceholder", { defaultValue: "Search country name or code" })}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <NativeSelect
        aria-label={resolvedLabel}
        aria-describedby={`${id}-help`}
        multiple
        size="xs"
        rightSection={<span />}
        styles={{ input: { height: "auto", minHeight: 144, overflowY: "auto" } }}
        value={[]}
        onChange={(event) =>
          onChange(
            normalizeCountryValues([
              ...selected,
              ...Array.from(event.currentTarget.selectedOptions, (option) => option.value),
            ]),
          )
        }
      >
        {options.map((country) => (
          <option key={country.code} value={country.code}>
            {country.name} ({country.code})
          </option>
        ))}
      </NativeSelect>
      {options.length === 0 && (
        <p role="status" className="text-xs text-[var(--tc-muted)]">
          {t("countrySelect.noMatch", { defaultValue: "No unselected countries match." })}
        </p>
      )}
      <div
        className="flex flex-wrap gap-2"
        aria-label={t("countrySelect.selectedAria", {
          label: resolvedLabel,
          defaultValue: `Selected ${resolvedLabel}`,
        })}
      >
        {selected.map((country) => {
          const code = countryCode(country);
          return (
            <span
              key={country}
              className="inline-flex items-center gap-1 rounded border border-[var(--tc-border)] px-2 py-1 text-xs"
            >
              {countryLabel(country)}
              {code ? ` (${code})` : ""}
              <UnstyledButton
                type="button"
                className="tc-link"
                aria-label={t("countrySelect.removeAria", {
                  country,
                  defaultValue: `Remove country ${country}`,
                })}
                onClick={() => onChange(selected.filter((value) => value !== country))}
              >
                ×
              </UnstyledButton>
            </span>
          );
        })}
      </div>
      {selected.length > 0 && (
        <Button type="button" variant="default" size="xs" onClick={() => onChange([])}>
          {t("countrySelect.clear", { label: resolvedLabel, defaultValue: `Clear ${resolvedLabel}` })}
        </Button>
      )}
      <p id={`${id}-help`} className="text-xs text-[var(--tc-muted)]">
        {t("countrySelect.help", {
          defaultValue:
            "Select countries to add them; remove a selected country with ×. Names are displayed and codes are saved. Unknown historical values are kept until you remove them.",
        })}
      </p>
    </fieldset>
  );
}
