import { useTranslation } from "react-i18next";

export default function FlowFavouriteFilter({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <label className="inline-flex min-h-9 items-center gap-2 text-sm">
      <input type="checkbox" checked={value} onChange={(event) => onChange(event.target.checked)} />
      {t("flowFavourite.filter", { defaultValue: "Favourite flows" })}
    </label>
  );
}
