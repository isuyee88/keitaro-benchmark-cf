import { useEffect, useMemo, useState } from "react";
import { BOT_UA_RULE_LIMIT, importUaRules, validateUaRules, type BotUaRule } from "../../../shared/bot-ua";
import type { DataTableColumn } from "mantine-datatable";
import { Button, Checkbox, NativeSelect, Textarea, TextInput } from "@mantine/core";

import CursorPager from "./CursorPager";
import Modal from "./Modal";
import TcDataTable from "./TcDataTable";

type BotUaSeedModule = { version: string; rules: BotUaRule[] };
const PAGE_SIZE = 25;

export default function BotUaCatalog({
  value,
  extraSignatures,
  onChange,
}: {
  value: BotUaRule[];
  extraSignatures: string;
  onChange: (rules: BotUaRule[], extraSignatures?: string) => void;
}) {
  const [seed, setSeed] = useState<BotUaSeedModule | null>(null);
  useEffect(() => {
    let active = true;
    void import("../../../shared/bot-ua-seed.json").then((mod) => {
      if (active) setSeed((mod.default ?? mod) as BotUaSeedModule);
    });
    return () => {
      active = false;
    };
  }, []);
  const recommended = seed?.rules ?? [];
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<BotUaRule | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const error = validateUaRules(value);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return value.filter(
      (rule) =>
        !needle ||
        [rule.pattern, rule.category, rule.source, rule.comment].some((text) => text.toLowerCase().includes(needle)),
    );
  }, [value, query]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
  const existingIds = new Set(value.map((rule) => rule.id));
  const missingCount = recommended.filter((rule) => !existingIds.has(rule.id)).length;
  const mergedCount = value.length + missingCount;
  const pending = editing
    ? adding
      ? [...value, editing]
      : value.map((rule) => (rule.id === editing.id ? editing : rule))
    : value;
  const editError = editing ? validateUaRules(pending) : null;
  const importRules = () => {
    const imported = importUaRules(value, recommended, extraSignatures);
    onChange(imported.rules, imported.extraSignatures);
    setNotice(
      `Added ${missingCount} rules to this draft. Identical additional signatures now use catalog matching. Save to apply. Existing edits and disabled rules were kept.`,
    );
  };
  const beginAdd = () => {
    setAdding(true);
    setEditing({
      id: `custom:${crypto.randomUUID()}`,
      pattern: "",
      match: "exact",
      enabled: true,
      category: "custom",
      source: "manual",
      comment: "",
    });
  };
  const update = <K extends keyof BotUaRule>(key: K, next: BotUaRule[K]) =>
    setEditing((current) => (current ? { ...current, [key]: next } : null));
  return (
    <section aria-label="Bot UA catalog" className="mt-6 rounded-md border border-[var(--tc-border)] p-3">
      <h2 className="mb-2 text-sm font-medium">Bot UA catalog</h2>
      <p className="mb-3 text-xs text-[var(--tc-text-muted)]">
        Identify automated clients, crawlers, monitors and scanners. A Bot label does not by itself mean malicious
        traffic. Campaign and Flow rules control how clicks are handled.
      </p>
      <p className="mb-3 text-xs text-[var(--tc-text-muted)]">
        Recommended snapshot: {seed?.version ?? "loading…"}. Sources: Arcjet well-known-bots (MIT), NGINX Ultimate Bad
        Bot Blocker (selected scanners, MIT), and locally confirmed tests. Ambiguous application identities start
        disabled.
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        <Button
          size="xs"
          variant="default"
          type="button"
          onClick={importRules}
          disabled={!missingCount || mergedCount > BOT_UA_RULE_LIMIT}
        >
          Import recommended rules
        </Button>
        <Button
          size="xs"
          variant="default"
          type="button"
          onClick={beginAdd}
          disabled={value.length >= BOT_UA_RULE_LIMIT}
        >
          Add UA rule
        </Button>
      </div>
      <p className="mb-3 text-xs text-[var(--tc-text-muted)]">
        {value.length} rules, {value.filter((rule) => rule.enabled).length} enabled. Import adds missing entries and
        keeps your edits. Disable a public entry to keep it excluded on future imports. Import moves identical
        Additional signatures into the catalog, using the catalog match type. Other manual signatures remain
        independent.
      </p>
      {notice && (
        <p role="status" className="mb-2 text-sm">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-2 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      {mergedCount > BOT_UA_RULE_LIMIT && missingCount > 0 && (
        <p role="alert">Import would exceed {BOT_UA_RULE_LIMIT} rules.</p>
      )}
      <TextInput
        type="search"
        aria-label="Search UA rules"
        className="mb-3"
        value={query}
        placeholder="Search pattern, category, source or notes"
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setPage(0);
        }}
      />
      <div className="overflow-x-auto">
        <TcDataTable<BotUaRule>
          rows={filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)}
          getKey={(rule) => rule.id}
          emptyText="No matching rules."
          resizableColumns
          storeColumnsKey="bot-ua-catalog.columns.v1"
          columnToggleKey="bot-ua-catalog.columns-visible.v1"
          columns={
            [
              {
                accessor: "pattern",
                title: "Pattern",
                width: 220,
                render: (rule) => <span className="break-words">{rule.pattern}</span>,
              },
              {
                accessor: "match",
                title: "Match",
                render: (rule) => (rule.match === "exact" ? "Exact" : rule.match === "prefix" ? "Prefix" : "Contains"),
              },
              {
                accessor: "enabled",
                title: "Status",
                render: (rule) => (rule.enabled ? "Enabled" : "Disabled"),
              },
              {
                accessor: "category",
                title: "Category / Source",
                width: 180,
                render: (rule) => (
                  <>
                    {rule.category}
                    <br />
                    {rule.source}
                  </>
                ),
              },
              {
                accessor: "__actions",
                title: "Actions",
                render: (rule) => (
                  <>
                    <Button
                      size="xs"
                      variant="default"
                      type="button"
                      onClick={() => {
                        setAdding(false);
                        setEditing({ ...rule });
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      size="xs"
                      variant="subtle"
                      color="red"
                      type="button"
                      ml={4}
                      aria-label={`Remove UA rule ${rule.pattern}`}
                      onClick={() => onChange(value.filter((item) => item.id !== rule.id))}
                    >
                      Remove
                    </Button>
                  </>
                ),
              },
            ] satisfies DataTableColumn<BotUaRule>[]
          }
        />
      </div>
      {filtered.length > PAGE_SIZE && (
        <div className="mt-3 flex items-center gap-2">
          <CursorPager
            onPrevious={() => setPage(currentPage - 1)}
            previousDisabled={!currentPage}
            onNext={() => setPage(currentPage + 1)}
            nextDisabled={(currentPage + 1) * PAGE_SIZE >= filtered.length}
            textPrevious="Previous"
            textNext="Next"
            separator={
              <span>
                {currentPage + 1} / {Math.ceil(filtered.length / PAGE_SIZE)}
              </span>
            }
          />
        </div>
      )}
      {editing && (
        <Modal title={adding ? "Add UA rule" : "Edit UA rule"} width={500} onClose={() => setEditing(null)}>
          <TextInput
            label="User-Agent pattern"
            mb="md"
            maxLength={256}
            value={editing.pattern}
            onChange={(event) => update("pattern", event.currentTarget.value)}
          />
          <NativeSelect
            label="Match type"
            mb="md"
            value={editing.match}
            onChange={(event) => update("match", event.currentTarget.value as BotUaRule["match"])}
            data={[
              { value: "exact", label: "Exact" },
              { value: "prefix", label: "Prefix" },
              { value: "contains", label: "Contains" },
            ]}
          />
          <Checkbox
            label="Enabled"
            mb="md"
            checked={editing.enabled}
            onChange={(event) => update("enabled", event.currentTarget.checked)}
          />
          <TextInput
            label="Category"
            mb="md"
            maxLength={100}
            value={editing.category}
            onChange={(event) => update("category", event.currentTarget.value)}
          />
          <p className="mb-3 text-xs">Source: {editing.source}</p>
          <Textarea
            label="Notes"
            mb="md"
            maxLength={500}
            value={editing.comment}
            onChange={(event) => update("comment", event.currentTarget.value)}
          />
          <p className="mb-3 text-xs text-[var(--tc-text-muted)]">
            Matching ignores letter case. Patterns are literal text. Exact matching is recommended for short client
            names.
          </p>
          {editError && (
            <p role="alert" className="mb-3 text-sm">
              {editError}
            </p>
          )}
          <Button
            size="xs"
            variant="default"
            type="button"
            disabled={Boolean(editError)}
            onClick={() => {
              onChange(pending);
              setEditing(null);
            }}
          >
            Apply
          </Button>
        </Modal>
      )}
    </section>
  );
}
