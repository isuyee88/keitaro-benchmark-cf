/**
 * @module web/src/components/CampaignLists
 * Campaign 编辑器「Lists」面板（F7 #9）：结构化编辑黑/白名单规则并序列化为 JSON。
 */
import { useEffect, useRef, useState } from "react";
import { ActionIcon, Button, NativeSelect, TextInput } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";

import { Icon } from "./icons";
import TcDataTable from "./TcDataTable";
import { COUNTRIES } from "../../../shared/countries";
import {
  LIST_IP_CLASS_VALUES,
  LIST_TYPES,
  parseRules,
  redirectError,
  ruleError,
  serializeRules,
  type ListRule,
} from "../lib/lists";

type ListKey = "blacklist" | "whitelist";

interface Props {
  blacklist: string;
  whitelist: string;
  listMode: string;
  blockRedirect: string;
  onChange: (key: ListKey | "list_mode" | "block_redirect", value: string) => void;
}

const blankRule = (): ListRule => ({ type: "ip", value: "" });

/** Campaign 黑/白名单与拦截跳转编辑器。 */
export default function CampaignLists({ blacklist, whitelist, listMode, blockRedirect, onChange }: Props) {
  const { t } = useTranslation();
  const listLabel = (key: string, defaultValue: string, values?: Record<string, unknown>) =>
    t(key, defaultValue, values ?? {});
  const [black, setBlack] = useState<ListRule[]>(() => parseRules(blacklist));
  const [white, setWhite] = useState<ListRule[]>(() => parseRules(whitelist));
  // 记住最近一次由本组件写出的 JSON，避免回写触发的 effect 把编辑中的行重置。
  const blackRef = useRef(blacklist);
  const whiteRef = useRef(whitelist);

  useEffect(() => {
    if (blackRef.current !== blacklist) {
      blackRef.current = blacklist;
      setBlack(parseRules(blacklist));
    }
  }, [blacklist]);

  useEffect(() => {
    if (whiteRef.current !== whitelist) {
      whiteRef.current = whitelist;
      setWhite(parseRules(whitelist));
    }
  }, [whitelist]);

  const redirectErr = redirectError(blockRedirect, listLabel);

  const commit = (key: ListKey, rows: ListRule[]) => {
    const json = serializeRules(rows);
    if (key === "blacklist") {
      blackRef.current = json;
      setBlack(rows);
    } else {
      whiteRef.current = json;
      setWhite(rows);
    }
    onChange(key, json);
  };

  const updateRule = (key: ListKey, rows: ListRule[], index: number, patch: Partial<ListRule>) => {
    commit(
      key,
      rows.map((r, i) => (i === index ? { ...r, ...patch } : r)),
    );
  };

  const section = (key: ListKey, label: string, rows: ListRule[], hint: string) => (
    <section data-testid={`${key}-section`} className="space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-medium text-[var(--tc-text)]">{label}</h3>
          <p className="text-xs text-[var(--tc-muted)]">{hint}</p>
        </div>
        <Button
          variant="default"
          size="xs"
          data-testid={`${key}-add`}
          onClick={() => commit(key, [...rows, blankRule()])}
        >
          {t("campaignLists.addRule")}
        </Button>
      </div>
      <div data-testid={`${key}-rules`}>
        <TcDataTable<ListRule & { __i: number }>
          rows={rows.map((rule, i) => ({ ...rule, __i: i }))}
          getKey={(rule) => String(rule.__i)}
          emptyText={t("campaignLists.noRules")}
          resizableColumns
          storeColumnsKey="campaign-lists.columns.v1"
          columnToggleKey="campaign-lists.columns-visible.v1"
          columns={
            [
              {
                accessor: "type",
                title: t("campaignLists.colType"),
                width: 180,
                render: (rule, i) => (
                  // #1539：TcDataTable 会按表头客户端重排；编辑/删除必须用稳定原始索引 __i，而非显示索引 i。
                  <NativeSelect
                    size="xs"
                    data-testid={`${key}-row-${i}`}
                    aria-label={t("campaignLists.ruleTypeAria", { section: label, n: i + 1 })}
                    value={rule.type}
                    onChange={(e) =>
                      updateRule(key, rows, rule.__i, { type: e.currentTarget.value as ListRule["type"] })
                    }
                    data={LIST_TYPES.map((option) => ({
                      value: option.value,
                      label: t(`campaignLists.type.${option.value}`, { defaultValue: option.label }),
                    }))}
                  />
                ),
              },
              {
                accessor: "value",
                title: t("campaignLists.colValue"),
                render: (rule, i) => {
                  const error = ruleError(rule, listLabel);
                  return (
                    <>
                      {rule.type === "ip_class" ? (
                        <NativeSelect
                          size="xs"
                          aria-label={t("campaignLists.ruleValueAria", { section: label, n: i + 1 })}
                          value={rule.value}
                          onChange={(e) => updateRule(key, rows, rule.__i, { value: e.currentTarget.value })}
                          data={[
                            { value: "", label: t("campaignLists.chooseClass") },
                            ...LIST_IP_CLASS_VALUES.map((value) => ({ value, label: value })),
                          ]}
                        />
                      ) : rule.type === "country" ? (
                        <NativeSelect
                          size="xs"
                          aria-label={t("campaignLists.ruleValueAria", { section: label, n: i + 1 })}
                          value={rule.value.toUpperCase()}
                          onChange={(e) => updateRule(key, rows, rule.__i, { value: e.currentTarget.value })}
                          data={[
                            { value: "", label: t("campaignLists.chooseCountry") },
                            ...(rule.value && !COUNTRIES.some((c) => c.code === rule.value.toUpperCase())
                              ? [{ value: rule.value.toUpperCase(), label: rule.value }]
                              : []),
                            ...COUNTRIES.map((c) => ({ value: c.code, label: `${c.name} (${c.code})` })),
                          ]}
                        />
                      ) : (
                        <TextInput
                          size="xs"
                          aria-label={t("campaignLists.ruleValueAria", { section: label, n: i + 1 })}
                          placeholder={LIST_TYPES.find((t) => t.value === rule.type)?.placeholder}
                          value={rule.value}
                          onChange={(e) => updateRule(key, rows, rule.__i, { value: e.currentTarget.value })}
                        />
                      )}
                      {error && (
                        <p role="alert" data-testid={`${key}-error-${i}`} className="mt-1 text-xs text-[var(--tc-neg)]">
                          {error}
                        </p>
                      )}
                    </>
                  );
                },
              },
              {
                accessor: "__actions",
                title: "",
                width: 70,
                render: (rule, i) => (
                  <div className="text-right">
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size="sm"
                      aria-label={t("campaignLists.removeRuleAria", { section: label, n: i + 1 })}
                      onClick={() =>
                        commit(
                          key,
                          rows.filter((_, j) => j !== rule.__i),
                        )
                      }
                    >
                      <Icon name="close" width={16} height={16} />
                    </ActionIcon>
                  </div>
                ),
              },
            ] satisfies DataTableColumn<ListRule & { __i: number }>[]
          }
        />
      </div>
    </section>
  );

  return (
    <div data-testid="campaign-lists" className="space-y-6">
      <p data-testid="click-filtering-help" className="text-sm text-[var(--tc-muted)]">
        {t("campaignLists.help")}
      </p>
      <section className="space-y-4">
        <div className="space-y-2">
          <NativeSelect
            size="sm"
            label={t("campaignLists.priority")}
            aria-label={t("campaignLists.listModeAria")}
            data-testid="list-mode"
            value={listMode === "whitelist" ? "whitelist" : "blacklist"}
            onChange={(e) => onChange("list_mode", e.currentTarget.value)}
            data={[
              { value: "blacklist", label: t("campaignLists.blacklistWins") },
              { value: "whitelist", label: t("campaignLists.whitelistWins") },
            ]}
          />
          <p className="text-xs text-[var(--tc-muted)]">{t("campaignLists.whitelistNote")}</p>
        </div>
        <div className="space-y-1.5">
          <TextInput
            size="sm"
            label={t("campaignLists.blockedUrl")}
            aria-label={t("campaignLists.blockedUrl")}
            data-testid="list-block-redirect"
            placeholder={t("campaignLists.blockedUrlPlaceholder")}
            value={blockRedirect}
            onChange={(e) => onChange("block_redirect", e.currentTarget.value)}
          />
          {redirectErr ? (
            <span role="alert" data-testid="block-redirect-error" className="block text-xs text-[var(--tc-neg)]">
              {redirectErr}
            </span>
          ) : (
            <span className="block text-xs text-[var(--tc-muted)]">{t("campaignLists.blockedUrlHint")}</span>
          )}
        </div>
      </section>

      {section("blacklist", t("campaignLists.section.blacklist"), black, t("campaignLists.hint.blacklist"))}
      {section("whitelist", t("campaignLists.section.whitelist"), white, t("campaignLists.hint.whitelist"))}
    </div>
  );
}
