/**
 * @module web/src/components/FlowFavouriteFilter
 * Flow 列表页「仅看收藏」过滤复选框组件。
 */
import { Checkbox } from "@mantine/core";
import { useTranslation } from "react-i18next";

/** 渲染用于筛选已收藏 Flow 的复选框。 */
export default function FlowFavouriteFilter({
  value,
  onChange,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Checkbox
      size="sm"
      className="inline-flex min-h-9 items-center"
      label={t("flowFavourite.filter", { defaultValue: "Favourite flows" })}
      checked={value}
      onChange={(event) => onChange(event.currentTarget.checked)}
    />
  );
}
