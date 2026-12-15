// CampaignLists.tsx —— Campaign 编辑器「Lists」面板（F7 #9）。
// 结构化编辑黑/白名单规则，序列化为 JSON 写入 campaign 表单；
// 前端预校验与后端同口径，存在错误时父组件禁用保存。
import { useEffect, useRef, useState } from "react";
import type { DataTableColumn } from "mantine-datatable";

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

export default function CampaignLists({ blacklist, whitelist, listMode, blockRedirect, onChange }: Props) {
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

  const redirectErr = redirectError(blockRedirect);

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
        <button
          type="button"
          data-testid={`${key}-add`}
          className="tc-btn"
          onClick={() => commit(key, [...rows, blankRule()])}
        >
          Add rule
        </button>
      </div>
      <div data-testid={`${key}-rules`}>
        <TcDataTable<ListRule & { __i: number }>
          rows={rows.map((rule, i) => ({ ...rule, __i: i }))}
          getKey={(rule) => String(rule.__i)}
          emptyText="No rules."
          resizableColumns
          storeColumnsKey="campaign-lists.columns.v1"
          columnToggleKey="campaign-lists.columns-visible.v1"
          columns={
            [
              {
                accessor: "type",
                title: "Type",
                width: 180,
                render: (rule, i) => (
                  // #1539：TcDataTable 会按表头客户端重排；编辑/删除必须用稳定原始索引 __i，而非显示索引 i。
                  <select
                    data-testid={`${key}-row-${i}`}
                    aria-label={`${label} rule ${i + 1} type`}
                    className="tc-select w-full"
                    value={rule.type}
                    onChange={(e) => updateRule(key, rows, rule.__i, { type: e.target.value as ListRule["type"] })}
                  >
                    {LIST_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                ),
              },
              {
                accessor: "value",
                title: "Value",
                render: (rule, i) => {
                  const error = ruleError(rule);
                  return (
                    <>
                      {rule.type === "ip_class" ? (
                        <select
                          aria-label={`${label} rule ${i + 1} value`}
                          className="tc-select w-full"
                          value={rule.value}
                          onChange={(e) => updateRule(key, rows, rule.__i, { value: e.target.value })}
                        >
                          <option value="">Choose a class…</option>
                          {LIST_IP_CLASS_VALUES.map((value) => (
                            <option key={value} value={value}>
                              {value}
                            </option>
                          ))}
                        </select>
                      ) : rule.type === "country" ? (
                        <select
                          aria-label={`${label} rule ${i + 1} value`}
                          className="tc-select w-full"
                          value={rule.value.toUpperCase()}
                          onChange={(e) => updateRule(key, rows, rule.__i, { value: e.target.value })}
                        >
                          <option value="">Choose a country…</option>
                          {rule.value && !COUNTRIES.some((c) => c.code === rule.value.toUpperCase()) && (
                            <option value={rule.value.toUpperCase()}>{rule.value}</option>
                          )}
                          {COUNTRIES.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.name} ({c.code})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          aria-label={`${label} rule ${i + 1} value`}
                          className="tc-input w-full"
                          placeholder={LIST_TYPES.find((t) => t.value === rule.type)?.placeholder}
                          value={rule.value}
                          onChange={(e) => updateRule(key, rows, rule.__i, { value: e.target.value })}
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
                    <button
                      type="button"
                      aria-label={`Remove ${label} rule ${i + 1}`}
                      className="p-1 text-[var(--tc-muted)] hover:text-[var(--tc-text)]"
                      onClick={() =>
                        commit(
                          key,
                          rows.filter((_, j) => j !== rule.__i),
                        )
                      }
                    >
                      <Icon name="close" width={16} height={16} />
                    </button>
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
        Filter incoming campaign clicks by IP/CIDR, country, User-Agent or referrer. These rules do not collect or
        export resource lists for advertising networks.
      </p>
      <section className="space-y-4">
        <div className="space-y-2">
          <label className="block space-y-2 text-sm">
            <span className="block text-[var(--tc-text)]">Priority when both lists match</span>
            <select
              aria-label="List mode"
              data-testid="list-mode"
              className="tc-select w-full"
              value={listMode === "whitelist" ? "whitelist" : "blacklist"}
              onChange={(e) => onChange("list_mode", e.target.value)}
            >
              <option value="blacklist">Blacklist wins</option>
              <option value="whitelist">Whitelist wins</option>
            </select>
          </label>
          <p className="text-xs text-[var(--tc-muted)]">
            A non-empty whitelist always gates traffic: visitors not listed are blocked. Blocked clicks are never
            counted in reports.
          </p>
        </div>
        <label className="block space-y-2 text-sm">
          <span className="block text-[var(--tc-text)]">Blocked redirect URL (optional)</span>
          <input
            aria-label="Blocked redirect URL"
            data-testid="list-block-redirect"
            className="tc-input w-full"
            placeholder="https://blocked.example/"
            value={blockRedirect}
            onChange={(e) => onChange("block_redirect", e.target.value)}
          />
          {redirectErr ? (
            <span role="alert" data-testid="block-redirect-error" className="block text-xs text-[var(--tc-neg)]">
              {redirectErr}
            </span>
          ) : (
            <span className="block text-xs text-[var(--tc-muted)]">
              Blocked clicks 302 here; leave empty to return 404.
            </span>
          )}
        </label>
      </section>

      {section("blacklist", "Blacklist", black, "Block matching visitors.")}
      {section("whitelist", "Whitelist", white, "Allow only matching visitors.")}
    </div>
  );
}
