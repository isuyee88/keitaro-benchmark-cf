// LandingSimulatorDrawer.tsx —— 着陆页「模拟访问（Traffic Simulator）」轻量抽屉：
// 输入国家、UA/设备、SubID1，直接调用 POST /api/admin/landings/:id/simulate 预览命中的 Flow 规则与 A/B 变体。
import { useContext, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button, Modal } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../lib/api";
import { DialogDepth, closeIntent, layerZIndex, useEscapeLayer } from "../lib/dialog-layer";

interface SimResult {
  matchedRuleName: string | null;
  variantName: string;
  deliveryType: string;
  targetUrl: string | null;
  actionType: string | null;
  htmlPreview: string | null;
}

function SimResultCard({ result }: { result: SimResult }) {
  const { t } = useTranslation();
  const tr = (key: string, defaultValue: string): string => t(key, defaultValue);
  return (
    <div
      data-testid="landing-simulate-result"
      className="space-y-1.5 rounded border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 text-xs"
    >
      <div>
        <span className="text-[var(--tc-muted)]">{tr("landingSimulator.matchedRule", "Matched Rule: ")}</span>
        <strong className="text-[var(--tc-text-strong)]">
          {result.matchedRuleName ?? tr("landingSimulator.defaultFallback", "(Default fallback)")}
        </strong>
      </div>
      <div>
        <span className="text-[var(--tc-muted)]">{tr("landingSimulator.selectedVariant", "Selected Variant: ")}</span>
        <strong className="text-[var(--tc-text-strong)]">{result.variantName}</strong>
        <span className="ml-2 text-[var(--tc-muted)]">({result.deliveryType})</span>
      </div>
      {result.targetUrl && (
        <div>
          <span className="text-[var(--tc-muted)]">{tr("landingSimulator.targetUrl", "Target URL: ")}</span>
          <code className="break-all">{result.targetUrl}</code>
        </div>
      )}
      {result.actionType && (
        <div>
          <span className="text-[var(--tc-muted)]">{tr("landingSimulator.action", "Action: ")}</span>
          <code>{result.actionType}</code>
        </div>
      )}
      {result.htmlPreview && (
        <pre className="max-h-36 overflow-auto rounded border border-[var(--tc-border)] bg-[var(--tc-surface)] p-2 font-mono text-[11px]">
          {result.htmlPreview}
        </pre>
      )}
    </div>
  );
}

export default function LandingSimulatorDrawer({ landingId }: { landingId: string }) {
  const { t } = useTranslation();
  const tr = (key: string, defaultValue: string): string => t(key, defaultValue);
  const [open, setOpen] = useState(false);
  const [country, setCountry] = useState("PH");
  const [ua, setUa] = useState("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile");
  const [subId1, setSubId1] = useState("190609624");
  // #1545：裸 Mantine Modal 默认的 capture 级 Esc 会被整页编辑器的 dialog-layer 抢先关掉编辑器；
  // 这里把 Simulator 注册为更高的栈层（Esc 只关抽屉、不离开 Landing 编辑页），并关闭 Mantine 自带的
  // Esc 监听避免双重处理。层级走 --z-modal 语义 token（叠加所在 DialogDepth）。
  const depth = useContext(DialogDepth) + 1;

  const sim = useMutation<{ ok: boolean; simulation: SimResult }, Error, void>({
    mutationFn: () =>
      apiFetch(`/api/admin/landings/${encodeURIComponent(landingId)}/simulate`, {
        method: "POST",
        body: JSON.stringify({ country, ua, subId1 }),
      }),
  });
  // #1545/F-MODAL-08：模拟请求进行中不接受 Esc / X / 遮罩关闭，结果/失败保留可见。
  const close = () => {
    if (closeIntent(sim.isPending) === "close") setOpen(false);
  };
  useEscapeLayer(close, open);

  return (
    <>
      <button type="button" className="tc-btn" data-testid="landing-simulate-open" onClick={() => setOpen(true)}>
        {tr("landingSimulator.open", "Simulate")}
      </button>
      <Modal
        opened={open}
        onClose={close}
        title={tr("landingSimulator.title", "Traffic Simulator (Dry Run)")}
        centered
        size={560}
        zIndex={layerZIndex(depth)}
        closeOnEscape={false}
        transitionProps={{ transition: "pop", duration: 180 }}
      >
        <div className="space-y-3 text-sm">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-xs text-[var(--tc-muted)]">
                {tr("landingSimulator.country", "Country (ISO-2)")}
              </span>
              <input className="tc-input w-full" value={country} onChange={(e) => setCountry(e.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-[var(--tc-muted)]">
                {tr("landingSimulator.zoneId", "Zone ID (sub_id_1)")}
              </span>
              <input className="tc-input w-full" value={subId1} onChange={(e) => setSubId1(e.target.value)} />
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-xs text-[var(--tc-muted)]">{tr("landingSimulator.userAgent", "User-Agent")}</span>
            <input className="tc-input w-full font-mono text-xs" value={ua} onChange={(e) => setUa(e.target.value)} />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="tc-btn tc-btn-primary"
              disabled={sim.isPending}
              onClick={() => sim.mutate()}
              data-testid="landing-simulate-run"
            >
              {sim.isPending
                ? tr("landingSimulator.running", "Simulating…")
                : tr("landingSimulator.run", "Run Simulation")}
            </button>
          </div>
          {sim.isError && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-[var(--tc-neg)]">
              <span>{sim.error.message}</span>
              <Button size="xs" variant="default" onClick={() => sim.mutate()} loading={sim.isPending}>
                {t("common.retry", { defaultValue: "Retry" })}
              </Button>
            </div>
          )}
          {sim.data?.simulation && <SimResultCard result={sim.data.simulation} />}
        </div>
      </Modal>
    </>
  );
}
