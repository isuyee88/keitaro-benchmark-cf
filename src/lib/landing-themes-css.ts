import type { LandingThemeId } from "../../shared/landing-modular";

const THEME_TOKEN_MAP: Record<LandingThemeId, string> = {
  "rehub-green":
    "--bg:#f8fafc;--card:#ffffff;--fg:#0f172a;--muted:#475569;--border:#e2e8f0;--accent:#009755;--accent-fg:#ffffff;--badge:#dc2626;",
  "repick-corner":
    "--bg:#fffafb;--card:#ffffff;--fg:#18181b;--muted:#52525b;--border:#f4d4dc;--accent:#e11d48;--accent-fg:#ffffff;--badge:#f59e0b;",
  "versus-battle":
    "--bg:#f1f5f9;--card:#ffffff;--fg:#0f172a;--muted:#475569;--border:#cbd5e1;--accent:#2563eb;--accent-fg:#ffffff;--badge:#0f172a;",
  "coupon-hub":
    "--bg:#fff7ed;--card:#ffffff;--fg:#1c1917;--muted:#57534e;--border:#fed7aa;--accent:#ea580c;--accent-fg:#ffffff;--badge:#dc2626;",
  "editorial-presell":
    "--bg:#faf9f6;--card:#ffffff;--fg:#1f2937;--muted:#4b5563;--border:#e5e7eb;--accent:#0f766e;--accent-fg:#ffffff;--badge:#115e59;font-family:Georgia,Cambria,serif;",
  "dark-fintech":
    "--bg:#0b0f19;--card:#111827;--fg:#f8fafc;--muted:#94a3b8;--border:#1e293b;--accent:#06b6d4;--accent-fg:#042f2e;--badge:#f59e0b;",
  "minimal-bridge":
    "--bg:#ffffff;--card:#f8fafc;--fg:#0f172a;--muted:#475569;--border:#e2e8f0;--accent:#1d4ed8;--accent-fg:#ffffff;--badge:#334155;",
  "mobile-app":
    "--bg:#f5f3ff;--card:#ffffff;--fg:#1e1b4b;--muted:#4c1d95;--border:#ddd6fe;--accent:#7c3aed;--accent-fg:#ffffff;--badge:#db2777;",
};

export const MODULAR_BASE_CSS = `
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.55;-webkit-font-smoothing:antialiased}
.lp-shell{max-width:880px;margin:0 auto;padding:16px 16px 88px}
.mod-block{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:16px}
.mod-trust{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:10px 14px;font-size:13px;color:var(--muted)}
.mod-trust strong{color:var(--fg)}
.mod-disclosure{width:100%;font-size:12px;opacity:.85;border-top:1px dashed var(--border);padding-top:6px}
.mod-hero{text-align:center;padding:28px 20px}
.mod-badge{display:inline-block;background:var(--badge);color:#fff;font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;margin-bottom:10px}
.mod-hero h1{margin:0 0 10px;font-size:clamp(24px,4vw,36px);line-height:1.2}
.mod-hero p{margin:0 auto 16px;max-width:640px;color:var(--muted)}
.mod-hero img{max-width:100%;border-radius:10px;margin:12px auto;display:block}
.mod-cta{display:inline-block;background:var(--accent);color:var(--accent-fg);font-weight:700;text-decoration:none;padding:12px 24px;border-radius:8px;transition:opacity .15s}
.mod-cta:hover{opacity:.9}
.mod-cta-secondary{background:transparent;color:var(--fg);border:1.5px solid var(--border)}
.mod-trust-micro{margin:8px 0 0;font-size:12px;color:var(--muted)}
.mod-offer-img{max-width:100%;max-height:280px;object-fit:contain;border-radius:8px;margin:10px auto;display:block}
.mod-offer{position:relative;border:2px solid var(--accent)}
.mod-offer-corner{position:absolute;top:12px;right:12px;background:var(--badge);color:#fff;font-weight:700;font-size:12px;padding:4px 10px;border-radius:6px}
.mod-offer-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.mod-score{background:var(--badge);color:#fff;font-weight:800;padding:6px 12px;border-radius:8px;font-size:18px}
.mod-price-row{display:flex;align-items:baseline;gap:10px;margin:10px 0;flex-wrap:wrap}
.mod-price-old{text-decoration:line-through;color:var(--muted);font-size:14px}
.mod-price-now{font-size:22px;font-weight:800;color:var(--accent)}
.mod-coupon{display:inline-flex;align-items:center;gap:8px;border:1.5px dashed var(--accent);padding:6px 12px;border-radius:6px;font-family:monospace;font-weight:700;cursor:pointer;background:transparent;color:var(--fg)}
.mod-pros-cons{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:12px 0}
.mod-pros,.mod-cons{margin:0;padding-left:18px;font-size:14px}
.mod-pros li::marker{color:#16a34a}
.mod-cons li::marker{color:#dc2626}
.mod-list-card{border:1px solid var(--border);border-radius:10px;padding:14px;margin-top:12px}
.mod-list-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}
.mod-list-meta{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:6px 0 8px}
.mod-list-price{font-weight:800;color:var(--accent);font-size:16px}
.mod-rank{background:var(--fg);color:var(--bg);font-weight:800;padding:2px 8px;border-radius:6px;font-size:13px}
.mod-table-wrap{overflow-x:auto}
.mod-table{width:100%;border-collapse:collapse;font-size:14px}
.mod-table th,.mod-table td{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left}
.mod-vs-grid{display:grid;grid-template-columns:1fr auto 1fr;gap:12px;align-items:center;text-align:center}
.mod-vs-badge{background:var(--badge);color:#fff;font-weight:900;width:44px;height:44px;line-height:44px;border-radius:999px;margin:0 auto}
.mod-quiz-progress{display:flex;align-items:center;gap:10px;margin:8px 0 14px}
.mod-quiz-bar{flex:1;height:6px;background:var(--border);border-radius:999px;overflow:hidden}
.mod-quiz-fill{height:100%;background:var(--accent);transition:width .2s ease}
.mod-quiz-meta{font-size:12px;color:var(--muted);white-space:nowrap}
.mod-quiz-q{font-weight:700;margin:0 0 4px}
.mod-quiz-sub{margin:0 0 10px;font-size:13px;color:var(--muted)}
.mod-quiz-opts{display:grid;gap:8px;margin-top:12px}
.mod-quiz-btn{padding:12px 16px;border:1.5px solid var(--border);border-radius:8px;background:var(--bg);color:var(--fg);font-weight:600;cursor:pointer;text-align:left;min-height:44px}
.mod-quiz-btn:hover{border-color:var(--accent)}
.mod-quiz-nav{display:flex;justify-content:space-between;align-items:center;margin-top:12px}
.mod-quiz-back,.mod-quiz-retake{background:transparent;border:1px solid var(--border);color:var(--muted);border-radius:6px;padding:6px 12px;font-size:13px;cursor:pointer;min-height:36px}
.mod-quiz-back:hover,.mod-quiz-retake:hover{border-color:var(--accent);color:var(--fg)}
.mod-quiz-matching{padding:20px 0;text-align:center;color:var(--muted);font-weight:600}
.mod-quiz-result{margin-top:12px}
.mod-quiz-badge{display:inline-block;background:var(--accent);color:var(--accent-fg);font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;margin-bottom:8px}
.mod-quiz-actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:12px}
.mod-reviews{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}
.mod-review-card{border:1px solid var(--border);border-radius:8px;padding:12px;font-size:14px}
.mod-author-box{background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:12px;margin-bottom:12px;font-size:14px}
.mod-author-date{display:inline-block;margin-left:8px;font-size:12px;color:var(--muted)}
.mod-author-bio{margin:6px 0 4px;color:var(--fg)}
.mod-author-note{margin:0;font-size:12px;color:var(--muted)}
.mod-rubric-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
.mod-rubric-card{border:1px solid var(--border);border-radius:8px;padding:10px;font-size:13px}
.mod-rubric-head{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px}
.mod-rubric-weight{background:var(--accent);color:var(--accent-fg);font-size:11px;font-weight:700;padding:2px 7px;border-radius:999px}
.mod-rubric-card p{margin:0;color:var(--muted);font-size:12px}
.mod-faq-list{display:grid;gap:8px}
.mod-faq-item,.mod-policy-item{border:1px solid var(--border);border-radius:8px;padding:10px 12px;text-align:left}
.mod-faq-item summary,.mod-policy-item summary{cursor:pointer;font-weight:700;font-size:14px;color:var(--fg)}
.mod-faq-item p,.mod-policy-item p{margin:8px 0 0;font-size:13px;color:var(--muted)}
.mod-policy-grid{display:grid;gap:8px;margin-bottom:14px}
.mod-footer{text-align:center;font-size:12px;color:var(--muted)}
.mod-footer-links{display:flex;justify-content:center;gap:16px;margin-top:8px;flex-wrap:wrap}
.mod-footer-links a{color:var(--muted)}
.mod-countdown{position:sticky;top:0;z-index:40;background:var(--badge);color:#fff;text-align:center;padding:8px 12px;font-size:13px;font-weight:700}
.mod-sticky-toc{position:sticky;top:0;z-index:30;display:flex;gap:8px;overflow-x:auto;background:var(--card);border-bottom:1px solid var(--border);padding:8px 12px;margin-bottom:12px}
.mod-sticky-toc a{font-size:12px;white-space:nowrap;color:var(--fg);text-decoration:none;padding:4px 10px;border:1px solid var(--border);border-radius:999px}
.mod-sticky-toc a:hover{border-color:var(--accent);color:var(--accent)}
.mod-sticky-bar{position:fixed;left:0;right:0;bottom:0;z-index:50;background:var(--card);border-top:2px solid var(--accent);padding:10px 16px;display:flex;justify-content:space-between;align-items:center;gap:12px;box-shadow:0 -4px 16px rgba(0,0,0,.12)}
.mod-sticky-bar[data-scroll-hidden="1"]{display:none}
@media(max-width:600px){.mod-vs-grid{grid-template-columns:1fr}.mod-cta{display:block;width:100%;text-align:center;min-height:48px;line-height:24px}.mod-sticky-bar{padding:10px 12px max(10px,env(safe-area-inset-bottom))}.mod-sticky-bar .mod-cta{width:auto;min-height:40px;line-height:18px;padding:10px 16px}}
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
