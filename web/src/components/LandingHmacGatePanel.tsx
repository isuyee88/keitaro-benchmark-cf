/**
 * @module web/src/components/LandingHmacGatePanel
 * Compact toggle & configuration card for Landing HMAC one-time token gate protection.
 * Allows operators to turn direct-access protection ON/OFF per Landing in one click.
 */
import { Badge, NativeSelect, NumberInput, Switch, TextInput, Textarea } from "@mantine/core";
import {
  buildLandingGateTogglePatch,
  readLandingGateForm,
  type LandingGateFormView,
} from "../lib/landing-hmac-gate-form";

interface Props {
  form: Record<string, unknown>;
  onFormPatch: (patch: Record<string, string | number>) => void;
}

function GateOptionsGrid({
  gate,
  onFormPatch,
}: {
  gate: LandingGateFormView;
  onFormPatch: (patch: Record<string, string | number>) => void;
}) {
  return (
    <div className="grid gap-3 pt-1 md:grid-cols-2" data-testid="landing-hmac-gate-options">
      <NativeSelect
        label="未授权直访拦截动作"
        size="xs"
        data-testid="landing-hmac-gate-action"
        value={gate.blockAction}
        data={[
          { value: "403", label: "返回 403 Forbidden" },
          { value: "safe_html", label: "展示安全页 HTML" },
          { value: "redirect", label: "302 跳转至兜底 URL" },
        ]}
        onChange={(e) => onFormPatch({ gate_block_action: e.currentTarget.value })}
      />
      <NumberInput
        label="门禁会话 Cookie TTL（秒）"
        size="xs"
        min={60}
        max={86400}
        data-testid="landing-hmac-gate-ttl"
        value={gate.ttlSeconds}
        onChange={(val) => {
          const num = typeof val === "number" ? val : Number(val);
          if (Number.isFinite(num)) onFormPatch({ gate_ttl_seconds: Math.floor(num) });
        }}
      />
      {gate.blockAction === "redirect" && (
        <div className="md:col-span-2">
          <TextInput
            label="未授权兜底跳转 URL"
            size="xs"
            placeholder="https://example.com"
            data-testid="landing-hmac-gate-fallback-url"
            value={gate.fallbackUrl}
            onChange={(e) => onFormPatch({ gate_fallback_url: e.currentTarget.value })}
          />
        </div>
      )}
      {gate.blockAction === "safe_html" && (
        <div className="md:col-span-2">
          <Textarea
            label="未授权安全页 HTML（留空使用系统默认安全页）"
            size="xs"
            rows={3}
            data-testid="landing-hmac-gate-safe-html"
            value={gate.safeHtml}
            onChange={(e) => onFormPatch({ gate_safe_html: e.currentTarget.value })}
          />
        </div>
      )}
    </div>
  );
}

export default function LandingHmacGatePanel({ form, onFormPatch }: Props) {
  const gate = readLandingGateForm(form);

  return (
    <div
      data-testid="landing-hmac-gate-panel"
      className="mt-4 space-y-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-bg)] p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Switch
          size="sm"
          label="HMAC 一次性门禁保护"
          checked={gate.enabled}
          data-testid="landing-hmac-gate-toggle"
          onChange={(e) => onFormPatch(buildLandingGateTogglePatch(e.currentTarget.checked))}
        />
        <Badge size="xs" variant="light" color={gate.enabled ? "teal" : "gray"} data-testid="landing-hmac-gate-badge">
          {gate.enabled ? "仅限经 Campaign 302 令牌访问" : "允许直接访问"}
        </Badge>
      </div>

      <p className="text-xs text-[var(--tc-muted)]">
        {gate.enabled
          ? "已开启防直访：访客须经 /c/<alias> 302 签发一次性 HMAC-SHA256 令牌（支持同源 1-hop Cookie 与 ?_lp_gate= 清洗重定向）换取域级 HttpOnly __lp_sess 后访问；同域多页漏斗（A→B→C→D）在有效期内免重复拦截，未授权直访按下方策略拦截（自动放行 HEAD/Prefetch，防 AdSpy 扒站）。"
          : "当前允许直接打开 /lp/<alias> 或绑定域路径（适合 SEO、自然流量或直接分享）。付费买量页建议开启门禁保护。"}
      </p>

      {gate.enabled && <GateOptionsGrid gate={gate} onFormPatch={onFormPatch} />}
    </div>
  );
}
