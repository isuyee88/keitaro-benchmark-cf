// Legacy component name; Reports → Click filtering lists（#136）。
// Campaign 级点击过滤入口；与 Keitaro 资源名单收集/导出语义分开。
// Campaigns 下拉选作用域 → 编辑 blacklist/whitelist/list_mode/block_redirect，
// 复用 CampaignLists 组件与既有 entity PUT（/api/admin/campaigns/:id）持久化。
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import Modal from "./Modal";
import CampaignLists from "./CampaignLists";
import { listAllEntities, updateEntity, type EntityRow } from "../lib/entities";
import { campaignListsInvalid } from "../lib/lists";
import { refreshEntityCache } from "../lib/entity-cache";

type ListKey = "blacklist" | "whitelist" | "list_mode" | "block_redirect";

export default function BlackWhiteListsModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  // 下拉作用域：全部未归档 campaigns（listEntity 返回含 blacklist/whitelist/list_mode/block_redirect 列）。
  const campaigns = useQuery({
    queryKey: ["entities", "campaigns"],
    queryFn: () => listAllEntities("campaigns"),
    retry: false,
  });

  const [selectedId, setSelectedId] = useState<string>("");
  const [draft, setDraft] = useState<Record<ListKey, string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // #84：下拉切换/查询返回时把该 campaign 现有规则载入草稿——渲染期重置模式
  // （React 官方推荐，替代 effect 内 setState；依赖=selectedId + campaigns.data）。
  const [prevKey, setPrevKey] = useState<{ id: string; data: typeof campaigns.data }>({ id: "", data: undefined });
  if (prevKey.id !== selectedId || prevKey.data !== campaigns.data) {
    setPrevKey({ id: selectedId, data: campaigns.data });
    const row = campaigns.data?.find((c) => c.id === selectedId);
    setDraft(
      row
        ? {
            blacklist: String(row.blacklist ?? ""),
            whitelist: String(row.whitelist ?? ""),
            list_mode: String(row.list_mode ?? "blacklist"),
            block_redirect: String(row.block_redirect ?? ""),
          }
        : null,
    );
  }

  const invalid = useMemo(
    () => (draft ? campaignListsInvalid(draft.blacklist, draft.whitelist, draft.block_redirect) : null),
    [draft],
  );

  const change = (key: ListKey, value: string) => setDraft((d) => (d ? { ...d, [key]: value } : d));

  const save = async () => {
    if (!selectedId || !draft || invalid) return;
    setSaving(true);
    setError(null);
    try {
      // 全量 PUT：继承该 campaign 现有字段，仅覆盖 4 个名单字段（schema 非 strict，多余键被忽略）。
      const row = campaigns.data!.find((c) => c.id === selectedId)!;
      await updateEntity("campaigns", selectedId, {
        ...row,
        blacklist: draft.blacklist || null,
        whitelist: draft.whitelist || null,
        list_mode: draft.list_mode,
        block_redirect: draft.block_redirect || null,
      });
      await refreshEntityCache(qc, "campaigns", [selectedId]);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const rows = campaigns.data ?? [];
  const selected = rows.find((c) => c.id === selectedId);

  return (
    <Modal title="Click filtering lists" onClose={onClose} width={500}>
      {campaigns.isLoading && <p className="text-sm text-[var(--tc-muted)]">Loading…</p>}
      {campaigns.error && (
        <p role="alert" className="text-sm text-[var(--tc-neg)]">
          Load failed: {(campaigns.error as Error).message}
        </p>
      )}
      {!campaigns.isLoading && !campaigns.error && (
        <div data-testid="black-white-lists-panel" className="space-y-4">
          <label className="block space-y-2 text-sm">
            <span className="block text-[var(--tc-text)]">Campaign</span>
            <select
              aria-label="Campaign"
              data-testid="bwl-campaign-select"
              className="tc-select w-full"
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
            >
              <option value="">{rows.length === 0 ? "No campaigns" : "Select a campaign…"}</option>
              {rows.map((c: EntityRow) => (
                <option key={c.id} value={c.id}>
                  {String(c.name ?? c.id)}
                </option>
              ))}
            </select>
          </label>

          {selected && draft && (
            <>
              <CampaignLists
                blacklist={draft.blacklist}
                whitelist={draft.whitelist}
                listMode={draft.list_mode}
                blockRedirect={draft.block_redirect}
                onChange={(key, value) => change(key, value)}
              />
              {selected.blacklist && selected.blacklist !== "[]" ? (
                <p className="text-xs text-[var(--tc-muted)]">
                  Editing rules for <span className="font-medium text-[var(--tc-text)]">{String(selected.name)}</span>.
                  These are the same rules shown in that campaign's Lists tab.
                </p>
              ) : null}
            </>
          )}

          {selected && draft && invalid && (
            <p role="alert" data-testid="bwl-invalid" className="text-sm text-[var(--tc-danger)]">
              {invalid}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-[var(--tc-neg)]">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 border-t border-[var(--tc-border)] pt-4">
            <button type="button" className="tc-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="tc-btn tc-btn-primary"
              onClick={save}
              disabled={saving || !selectedId || !draft || Boolean(invalid)}
              data-testid="bwl-save"
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
