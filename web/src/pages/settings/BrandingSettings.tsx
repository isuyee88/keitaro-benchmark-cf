// BrandingSettings.tsx —— Settings → Branding。
// 参考是 logo/favicon 文件上传；本仓没有 R2/静态资产写入通道，因此如实禁用而非伪造保存。
import { SettingsShell } from "./SettingsShell";

export default function BrandingSettings() {
  return (
    <SettingsShell title="Branding">
      <div className="mb-6 grid grid-cols-[211px_374px] items-start">
        <span className="pt-[9px] text-sm">Your logo</span>
        <div>
          <button type="button" className="tc-btn" disabled data-testid="branding-logo">
            Choose file
          </button>
          <p className="mt-1 text-xs text-[#9E9E9E]">.png, .svg, .svgz. (size 51x17px)</p>
        </div>
      </div>
      <div className="mb-6 grid grid-cols-[211px_374px] items-start">
        <span className="pt-[9px] text-sm">Favicon</span>
        <div>
          <button type="button" className="tc-btn" disabled data-testid="branding-favicon">
            Choose file
          </button>
          <p className="mt-1 text-xs text-[#9E9E9E]">.ico, .png, .svg, .svgz. (size 16x16px)</p>
        </div>
      </div>
      <p className="text-xs text-[#9E9E9E]">
        Asset upload is not available: this deployment has no R2/static write path yet (F7, issue #6).
      </p>
    </SettingsShell>
  );
}
