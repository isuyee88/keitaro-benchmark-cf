import type { LandingThemeId } from "../../shared/landing-modular";

const THEME_TOKEN_MAP: Record<LandingThemeId, string> = {
  "rehub-green":
    "--bg:#f4f7f6;--card:#ffffff;--surface-subtle:#f0fdf4;--fg:#0f172a;--muted:#475569;--border:#dce5e0;--accent:#009755;--accent-hover:#007d46;--accent-fg:#ffffff;--badge:#dc2626;--hero-bg:linear-gradient(180deg,#ffffff 0%,#f0fdf4 100%);--shadow-card:0 4px 18px rgba(15,23,42,.06);--shadow-cta:0 6px 16px rgba(0,151,85,.28);--radius:14px;",
  "repick-corner":
    "--bg:#fff8fa;--card:#ffffff;--surface-subtle:#fff1f4;--fg:#18181b;--muted:#52525b;--border:#f4d4dc;--accent:#e11d48;--accent-hover:#be123c;--accent-fg:#ffffff;--badge:#f59e0b;--badge-fg:#111827;--hero-bg:linear-gradient(180deg,#ffffff 0%,#fff1f5 100%);--shadow-card:0 4px 18px rgba(225,29,72,.07);--shadow-cta:0 6px 16px rgba(225,29,72,.28);--radius:14px;",
  "versus-battle":
    "--bg:#eef2f7;--card:#ffffff;--surface-subtle:#eff6ff;--fg:#0f172a;--muted:#475569;--border:#cbd5e1;--accent:#2563eb;--accent-hover:#1d4ed8;--accent-fg:#ffffff;--badge:#0f172a;--hero-bg:linear-gradient(135deg,#ffffff 0%,#eff6ff 100%);--shadow-card:0 4px 18px rgba(15,23,42,.07);--shadow-cta:0 6px 16px rgba(37,99,235,.28);--radius:12px;",
  "coupon-hub":
    "--bg:#fff8f1;--card:#ffffff;--surface-subtle:#fff7ed;--fg:#1c1917;--muted:#57534e;--border:#fed7aa;--accent:#ea580c;--accent-hover:#c2410c;--accent-fg:#ffffff;--badge:#dc2626;--hero-bg:linear-gradient(180deg,#ffffff 0%,#ffedd5 100%);--shadow-card:0 4px 18px rgba(234,88,12,.08);--shadow-cta:0 6px 16px rgba(234,88,12,.28);--radius:14px;",
  "editorial-presell":
    "--bg:#faf8f4;--card:#ffffff;--surface-subtle:#f4f2ec;--fg:#1f2937;--muted:#4b5563;--border:#e5e2d9;--accent:#0f766e;--accent-hover:#115e59;--accent-fg:#ffffff;--badge:#115e59;--hero-bg:linear-gradient(180deg,#ffffff 0%,#f5f3ec 100%);--shadow-card:0 3px 14px rgba(31,41,55,.05);--shadow-cta:0 5px 14px rgba(15,118,110,.24);--radius:10px;--font-body:Georgia,Cambria,'Times New Roman',serif;",
  "dark-fintech":
    "--bg:#070b14;--card:#111827;--surface-subtle:#162032;--fg:#f8fafc;--muted:#94a3b8;--border:#1e293b;--accent:#06b6d4;--accent-hover:#22d3ee;--accent-fg:#042f2e;--badge:#f59e0b;--badge-fg:#111827;--hero-bg:radial-gradient(circle at 50% 0%,#16243b 0%,#111827 72%);--shadow-card:0 8px 28px rgba(0,0,0,.38);--shadow-cta:0 6px 20px rgba(6,182,212,.32);--radius:14px;",
  "minimal-bridge":
    "--bg:#f8fafc;--card:#ffffff;--surface-subtle:#f1f5f9;--fg:#0f172a;--muted:#475569;--border:#e2e8f0;--accent:#1d4ed8;--accent-hover:#1e40af;--accent-fg:#ffffff;--badge:#334155;--hero-bg:linear-gradient(180deg,#ffffff 0%,#f8fafc 100%);--shadow-card:0 2px 12px rgba(15,23,42,.04);--shadow-cta:0 5px 14px rgba(29,78,216,.24);--radius:12px;",
  "mobile-app":
    "--bg:#f4f1ff;--card:#ffffff;--surface-subtle:#f5f3ff;--fg:#1e1b4b;--muted:#4c1d95;--border:#ddd6fe;--accent:#7c3aed;--accent-hover:#6d28d9;--accent-fg:#ffffff;--badge:#db2777;--hero-bg:linear-gradient(180deg,#ffffff 0%,#ede9fe 100%);--shadow-card:0 6px 20px rgba(124,58,237,.09);--shadow-cta:0 6px 18px rgba(124,58,237,.30);--radius:16px;",
};

export const MODULAR_BASE_CSS = `
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font-family:var(--font-body,system-ui,-apple-system,Segoe UI,Roboto,sans-serif);line-height:1.6;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.lp-shell{max-width:900px;margin:0 auto;padding:18px 16px 96px}
.mod-block{background:var(--card);border:1px solid var(--border);border-radius:var(--radius,14px);padding:22px;margin-bottom:18px;box-shadow:var(--shadow-card,0 4px 16px rgba(15,23,42,.05))}
.mod-trust{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:11px 16px;font-size:13px;color:var(--muted)}
.mod-trust strong{color:var(--fg);letter-spacing:-0.01em}
.mod-disclosure{width:100%;font-size:12px;opacity:.88;border-top:1px dashed var(--border);padding-top:7px}
.mod-hero{text-align:center;padding:34px 24px;background:var(--hero-bg,var(--card))}
.mod-badge{display:inline-block;background:var(--badge);color:var(--badge-fg,#fff);font-size:12px;font-weight:700;letter-spacing:.02em;padding:4px 12px;border-radius:999px;margin-bottom:12px}
.mod-hero h1{margin:0 0 12px;font-size:clamp(26px,4.2vw,40px);line-height:1.18;letter-spacing:-0.025em;font-weight:800}
.mod-hero p{margin:0 auto 18px;max-width:620px;color:var(--muted);font-size:16px}
.mod-hero img{max-width:100%;border-radius:12px;margin:16px auto;display:block;box-shadow:0 6px 20px rgba(15,23,42,.1)}
.mod-cta{display:inline-flex;align-items:center;justify-content:center;gap:6px;background:var(--accent);color:var(--accent-fg);font-weight:700;font-size:15px;text-decoration:none;padding:13px 26px;border-radius:10px;box-shadow:var(--shadow-cta,none);transition:transform .14s ease,background-color .14s ease,box-shadow .14s ease}
.mod-cta:hover{background:var(--accent-hover,var(--accent));transform:translateY(-1px)}
.mod-cta:active{transform:translateY(0)}
.mod-cta:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.mod-cta-secondary{background:transparent;color:var(--fg);border:1.5px solid var(--border);box-shadow:none}
.mod-cta-secondary:hover{background:var(--surface-subtle,var(--bg));border-color:var(--accent)}
.mod-trust-micro{margin:10px 0 0;font-size:12px;color:var(--muted)}
.mod-offer-img{max-width:100%;max-height:280px;object-fit:contain;border-radius:10px;margin:12px auto;display:block}
.mod-offer{position:relative;border:2px solid var(--accent)}
.mod-offer-corner{position:absolute;top:14px;right:14px;background:var(--badge);color:var(--badge-fg,#fff);font-weight:700;font-size:12px;padding:4px 10px;border-radius:999px}
.mod-offer-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.mod-score{background:var(--badge);color:var(--badge-fg,#fff);font-weight:800;padding:6px 12px;border-radius:10px;font-size:18px;font-variant-numeric:tabular-nums}
.mod-price-row{display:flex;align-items:baseline;gap:10px;margin:12px 0;flex-wrap:wrap}
.mod-price-old{text-decoration:line-through;color:var(--muted);font-size:14px;font-variant-numeric:tabular-nums}
.mod-price-now{font-size:24px;font-weight:800;color:var(--accent);font-variant-numeric:tabular-nums}
.mod-coupon{display:inline-flex;align-items:center;gap:8px;border:1.5px dashed var(--accent);padding:7px 14px;border-radius:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;cursor:pointer;background:var(--surface-subtle,transparent);color:var(--fg);transition:border-color .14s ease,transform .12s ease}
.mod-coupon:hover{transform:translateY(-1px)}
.mod-pros-cons{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:14px 0;background:var(--surface-subtle,transparent);padding:12px 14px;border-radius:10px}
.mod-pros,.mod-cons{margin:0;padding-left:18px;font-size:14px}
.mod-pros li,.mod-cons li{margin-bottom:4px}
.mod-pros li::marker{color:#16a34a}
.mod-cons li::marker{color:#dc2626}
.mod-list-card{border:1px solid var(--border);border-radius:12px;padding:16px;margin-top:14px;background:var(--card);transition:border-color .15s ease,box-shadow .15s ease}
.mod-list-card:hover{border-color:var(--accent);box-shadow:var(--shadow-card,none)}
.mod-list-card:first-of-type{border:2px solid var(--accent);background:var(--hero-bg,var(--card))}
.mod-list-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}
.mod-list-meta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:6px 0 10px}
.mod-list-price{font-weight:800;color:var(--accent);font-size:17px;font-variant-numeric:tabular-nums}
.mod-rank{background:var(--fg);color:var(--bg);font-weight:800;padding:3px 9px;border-radius:8px;font-size:13px;font-variant-numeric:tabular-nums}
.mod-list-card:first-of-type .mod-rank{background:var(--accent);color:var(--accent-fg)}
.mod-table-wrap{overflow-x:auto;border:1px solid var(--border);border-radius:10px}
.mod-table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}
.mod-table thead th{background:var(--surface-subtle,var(--bg));font-weight:700;font-size:13px;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.mod-table th,.mod-table td{padding:11px 14px;border-bottom:1px solid var(--border);text-align:left}
.mod-table tbody tr:nth-child(even){background:var(--surface-subtle,transparent)}
.mod-table tbody tr:last-child td{border-bottom:none}
.mod-vs-grid{display:grid;grid-template-columns:1fr auto 1fr;gap:14px;align-items:center;text-align:center}
.mod-vs-badge{background:var(--badge);color:var(--badge-fg,#fff);font-weight:900;width:48px;height:48px;line-height:48px;border-radius:999px;margin:0 auto;box-shadow:0 4px 12px rgba(0,0,0,.15)}
.mod-quiz-progress{display:flex;align-items:center;gap:10px;margin:8px 0 14px}
.mod-quiz-bar{flex:1;height:7px;background:var(--border);border-radius:999px;overflow:hidden}
.mod-quiz-fill{height:100%;background:var(--accent);transition:width .24s ease}
.mod-quiz-meta{font-size:12px;color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}
.mod-quiz-q{font-weight:700;font-size:17px;margin:0 0 4px}
.mod-quiz-sub{margin:0 0 12px;font-size:13px;color:var(--muted)}
.mod-quiz-opts{display:grid;gap:10px;margin-top:12px}
.mod-quiz-btn{padding:13px 16px;border:1.5px solid var(--border);border-radius:10px;background:var(--bg);color:var(--fg);font-weight:600;font-size:14px;cursor:pointer;text-align:left;min-height:46px;transition:border-color .14s ease,background-color .14s ease,transform .12s ease}
.mod-quiz-btn:hover{border-color:var(--accent);background:var(--surface-subtle,var(--bg));transform:translateY(-1px)}
.mod-quiz-nav{display:flex;justify-content:space-between;align-items:center;margin-top:14px}
.mod-quiz-back,.mod-quiz-retake{background:transparent;border:1px solid var(--border);color:var(--muted);border-radius:8px;padding:7px 14px;font-size:13px;cursor:pointer;min-height:38px}
.mod-quiz-back:hover,.mod-quiz-retake:hover{border-color:var(--accent);color:var(--fg)}
.mod-quiz-matching{padding:24px 0;text-align:center;color:var(--muted);font-weight:600}
.mod-quiz-result{margin-top:14px;padding:16px;border-radius:12px;background:var(--surface-subtle,var(--bg));border:1px solid var(--border)}
.mod-quiz-badge{display:inline-block;background:var(--accent);color:var(--accent-fg);font-size:11px;font-weight:700;padding:3px 10px;border-radius:999px;margin-bottom:8px}
.mod-quiz-actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:14px}
.mod-reviews{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.mod-review-card{border:1px solid var(--border);border-radius:10px;padding:14px;font-size:14px;background:var(--surface-subtle,var(--card))}
.mod-author-box{background:var(--surface-subtle,var(--bg));border:1px solid var(--border);border-radius:10px;padding:14px;margin-bottom:14px;font-size:14px}
.mod-author-date{display:inline-block;margin-left:8px;font-size:12px;color:var(--muted)}
.mod-author-bio{margin:6px 0 4px;color:var(--fg)}
.mod-author-note{margin:0;font-size:12px;color:var(--muted)}
.mod-rubric-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
.mod-rubric-card{border:1px solid var(--border);border-radius:10px;padding:12px;font-size:13px;background:var(--card)}
.mod-rubric-head{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px}
.mod-rubric-weight{background:var(--accent);color:var(--accent-fg);font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px}
.mod-rubric-card p{margin:0;color:var(--muted);font-size:12px}
.mod-faq-list{display:grid;gap:10px}
.mod-faq-item,.mod-policy-item{border:1px solid var(--border);border-radius:10px;padding:12px 14px;text-align:left;background:var(--card)}
.mod-faq-item summary,.mod-policy-item summary{cursor:pointer;font-weight:700;font-size:14px;color:var(--fg)}
.mod-faq-item p,.mod-policy-item p{margin:8px 0 0;font-size:13px;color:var(--muted)}
.mod-policy-grid{display:grid;gap:8px;margin-bottom:14px}
.mod-footer{text-align:center;font-size:12px;color:var(--muted)}
.mod-footer-links{display:flex;justify-content:center;gap:18px;margin-top:10px;flex-wrap:wrap}
.mod-footer-links a{color:var(--muted);text-decoration:underline;text-underline-offset:3px}
.mod-footer-links a:hover{color:var(--fg)}
.mod-countdown{position:sticky;top:0;z-index:40;background:var(--badge);color:var(--badge-fg,#fff);text-align:center;padding:8px 12px;font-size:13px;font-weight:700}
.mod-sticky-toc{position:sticky;top:0;z-index:30;display:flex;gap:8px;overflow-x:auto;background:var(--card);border-bottom:1px solid var(--border);padding:9px 14px;margin-bottom:14px}
.mod-sticky-toc a{font-size:12px;font-weight:600;white-space:nowrap;color:var(--fg);text-decoration:none;padding:5px 12px;border:1px solid var(--border);border-radius:999px;transition:border-color .14s ease,color .14s ease}
.mod-sticky-toc a:hover{border-color:var(--accent);color:var(--accent)}
.mod-sticky-bar{position:fixed;left:0;right:0;bottom:0;z-index:50;background:var(--card);border-top:2px solid var(--accent);padding:10px 18px;display:flex;justify-content:space-between;align-items:center;gap:12px;box-shadow:0 -6px 20px rgba(0,0,0,.14)}
.mod-sticky-bar[data-scroll-hidden="1"]{display:none}
@media(max-width:600px){.lp-shell{padding:12px 12px 92px}.mod-block{padding:16px;margin-bottom:14px}.mod-hero{padding:24px 16px}.mod-vs-grid{grid-template-columns:1fr}.mod-cta{display:flex;width:100%;min-height:48px}.mod-sticky-bar{padding:10px 12px max(10px,env(safe-area-inset-bottom))}.mod-sticky-bar .mod-cta{width:auto;min-height:42px;padding:10px 16px}}
@media(min-width:641px){.mod-vis-mobile{display:none!important}}
@media(max-width:640px){.mod-vis-desktop{display:none!important}}
`;

export function buildBuiltInThemeSkeleton(theme: LandingThemeId = "rehub-green", title = "Landing Page"): string {
  const safeTitle = title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const tokenCss = THEME_TOKEN_MAP[theme] ?? THEME_TOKEN_MAP["rehub-green"];
  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${safeTitle}</title>
<style>:root{${tokenCss}}${MODULAR_BASE_CSS}</style>
</head>
<body>
<div data-slot="floating.top"></div>
<div class="lp-shell">
  <main data-slot="blocks"></main>
</div>
<div data-slot="floating.bottom"></div>
</body>
</html>`;
}
