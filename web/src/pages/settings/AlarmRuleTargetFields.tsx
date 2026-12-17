// AlarmRuleTargetFields.tsx —— #1185 D4 F4：告警规则表单的渠道/冷却与作用域目标选择控件。
// 拆出本文件以保持 AlarmRulesSection 在 ESLint 400 有效行棘轮内；Select 浮层统一走 StackedSelect。
import { Group, NumberInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import StackedSelect from "../../components/StackedSelect";
import { useRemoteEntityOptions } from "../../lib/use-remote-entity-options";
import { ALARM_SCOPE_ALL } from "../../lib/alarm-rule-form";

export function ChannelCooldownField({
  channel,
  cooldownMin,
  cooldownError,
  onChannel,
  onCooldown,
}: {
  channel: "feishu" | "console";
  cooldownMin: string;
  cooldownError?: string;
  onChannel: (v: "feishu" | "console") => void;
  onCooldown: (v: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Group gap="xs" align="flex-start" wrap="wrap">
      <StackedSelect
        label={t("settings.alarms.channel", { defaultValue: "Channel" })}
        size="xs"
        w={120}
        allowDeselect={false}
        data={[
          { value: "feishu", label: t("settings.alarms.channel.feishu", { defaultValue: "Feishu" }) },
          { value: "console", label: t("settings.alarms.channel.console", { defaultValue: "Console" }) },
        ]}
        value={channel}
        onChange={(v) => onChannel((v as "feishu" | "console") ?? "console")}
      />
      <NumberInput
        label={t("settings.alarms.cooldown", { defaultValue: "Cooldown (min)" })}
        size="xs"
        min={1}
        max={10080}
        w={110}
        value={cooldownMin === "" ? undefined : Number(cooldownMin)}
        onChange={(v) => onCooldown(v == null ? "" : String(v))}
        error={cooldownError}
      />
    </Group>
  );
}

/** campaign/offer 目标选择器：首项为通配“全部活跃目标”，其余按服务端搜索有界拉取。 */
export function ScopeTargetSelect({
  scopeType,
  value,
  onChange,
}: {
  scopeType: "campaign" | "offer";
  value: string;
  onChange: (v: string) => void;
}) {
  const { t } = useTranslation();
  const entity = useRemoteEntityOptions(
    scopeType === "campaign" ? "campaigns" : "offers",
    value === ALARM_SCOPE_ALL ? null : value,
  );
  const data = [
    { value: ALARM_SCOPE_ALL, label: t("settings.alarms.scopeAll", { defaultValue: "All active" }) },
    ...entity.options,
  ];
  return (
    <StackedSelect
      label={t("settings.alarms.scopeTarget", { defaultValue: "Target" })}
      size="xs"
      data-testid="alarm-rule-scope-target"
      allowDeselect={false}
      searchable
      data={data}
      searchValue={entity.search}
      onSearchChange={entity.setSearch}
      filter={(input) => input.options}
      loading={entity.isFetching}
      value={value}
      onChange={(v) => onChange(v ?? ALARM_SCOPE_ALL)}
    />
  );
}
