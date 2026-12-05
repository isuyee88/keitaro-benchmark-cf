import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { parseSearchIntent } from "../lib/search-intent";
import { useDialogLayer } from "../lib/dialog-layer";
import { Icon } from "./icons";
import type { ObjectHit } from "./SearchObjectHits";

const SearchObjectHits = lazy(() => import("./SearchObjectHits"));
type SearchAction = { key: string; label: string; run: () => void };
type CloseSearch = (afterClose?: () => void) => void;

function SearchForm({
  actions,
  mobile = false,
  onClose,
  inputRef,
}: {
  actions: SearchAction[];
  mobile?: boolean;
  onClose?: CloseSearch;
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const idBase = `gs-${useId().replaceAll(":", "")}`;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  // #611 C09：统一活动项索引，覆盖动作建议与对象命中（与渲染 DOM 顺序一致）。
  const [activeIndex, setActiveIndex] = useState(-1);
  const ref = useRef<HTMLDivElement>(null);
  const trimmed = query.trim();
  const [hitState, setHitState] = useState<{
    query: string;
    first: ObjectHit | null;
    busy: boolean;
    hits: ObjectHit[];
  }>({ query: "", first: null, busy: false, hits: [] });
  const onHitState = useCallback(
    (state: { first: ObjectHit | null; busy: boolean; hits: ObjectHit[] }) => setHitState({ query: trimmed, ...state }),
    [trimmed],
  );
  const firstHit = hitState.query === trimmed ? hitState.first : null;
  const busy = hitState.query !== trimmed || hitState.busy;
  const hits = hitState.query === trimmed ? hitState.hits : [];
  const term = trimmed.toLowerCase();
  const matchedActions = term
    ? actions.filter(({ key, label }) => label.toLowerCase().includes(term) || key.toLowerCase().includes(term))
    : [];
  const intentActions: SearchAction[] = term
    ? parseSearchIntent(trimmed).map((intent) => ({
        key: intent.key,
        label: intent.label,
        run: () => navigate(intent.path),
      }))
    : [];
  const results = [...matchedActions, ...intentActions];
  const objectOptions = hits.flatMap((hit) => hit.rows.map((row) => ({ hit, row })));
  const totalOptions = results.length + objectOptions.length;

  const optionIdFor = (i: number): string | undefined => {
    if (i < 0) return undefined;
    if (i < results.length) return `${idBase}-a-${results[i].key}`;
    const obj = objectOptions[i - results.length];
    return obj ? `${idBase}-o-${obj.hit.entity}-${obj.row.id}` : undefined;
  };

  // 派生收敛：折叠（open=false）或集合收缩/为空时活动索引视为 -1——
  // aria-activedescendant 不指向已卸载选项，输入留焦点时 Enter 不激活隐藏项；
  // 不用 effect setState，避免 react-hooks/set-state-in-effect。
  const safeActive = !open || totalOptions === 0 || activeIndex >= totalOptions ? -1 : activeIndex;
  const activeId = safeActive >= 0 ? optionIdFor(safeActive) : undefined;

  // 活动项滚入视野（只读 DOM，无状态副作用）。
  useEffect(() => {
    if (!activeId) return;
    document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const runOption = (i: number) => {
    if (i < results.length) {
      close(results[i].run);
      return;
    }
    const obj = objectOptions[i - results.length];
    if (obj) gotoObject(obj.hit.path, obj.row.label);
  };

  const close = (afterClose?: () => void) => {
    setOpen(false);
    setActiveIndex(-1);
    setQuery("");
    if (onClose) onClose(afterClose);
    else afterClose?.();
  };
  const gotoObject = (path: string, q: string) => {
    close(() => navigate(`${path}?q=${encodeURIComponent(q)}`));
  };

  useEffect(() => {
    if (!open || mobile) return;
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
        setActiveIndex(-1); // 关闭同时清空活动项，防折叠后 Enter 激活隐藏选项。
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, mobile]);

  return (
    <div ref={ref} className="relative min-w-0">
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          // #611 C09：键盘/悬停选中项优先于默认首项路径。
          if (safeActive >= 0) return runOption(safeActive);
          if (firstHit) return gotoObject(firstHit.path, trimmed);
          const first = results[0];
          if (!first) return;
          close(first.run);
        }}
      >
        <Icon
          name="search"
          width={18}
          height={18}
          className={`pointer-events-none absolute left-2.5 ${mobile ? "top-3" : "top-2"} ${
            mobile ? "text-[var(--tc-text-muted)]" : "text-[var(--tc-topbar-input-muted)]"
          }`}
        />
        <input
          ref={inputRef}
          role="combobox"
          aria-label={t("shell.search.label")}
          aria-expanded={Boolean(open && trimmed)}
          aria-controls={open && trimmed ? `${idBase}-listbox` : undefined}
          aria-activedescendant={activeId}
          placeholder={t("shell.search.placeholder")}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(-1);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            // 列表关闭时 Arrow 不改变活动项（防指向隐藏选项后被 Enter 激活）。
            if (!open) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (totalOptions > 0) setActiveIndex((i) => (i + 1) % totalOptions);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              if (totalOptions > 0) setActiveIndex((i) => (i <= 0 ? totalOptions - 1 : i - 1));
            } else if (event.key === "Escape") {
              setOpen(false);
              setActiveIndex(-1);
            }
          }}
          className={`w-full rounded-md pl-8 pr-3 text-sm focus:outline-none focus:ring-1 focus:ring-[var(--tc-focus-ring)] ${
            mobile
              ? "h-11 border border-[var(--tc-border)] bg-[var(--tc-surface)] text-[var(--tc-text)] placeholder:text-[var(--tc-text-muted)]"
              : "h-8 border-0 bg-[var(--tc-topbar-input)] text-[var(--tc-text-invert)] placeholder:text-[var(--tc-topbar-input-muted)]"
          }`}
        />
      </form>
      {open && trimmed && (
        <div
          id={`${idBase}-listbox`}
          role="listbox"
          aria-label={t("shell.search.results")}
          className={`w-full overflow-y-auto rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] py-1 text-sm text-[var(--tc-text)] ${
            mobile ? "mt-2 max-h-[65dvh]" : "absolute top-9 max-h-[75dvh] shadow-lg"
          }`}
        >
          {results.length === 0 && !firstHit && (
            <p className="px-3 py-2 text-[var(--tc-muted)]">
              {busy ? t("shell.search.busy") : t("shell.search.empty")}
            </p>
          )}
          {results.map((result, i) => (
            <button
              key={result.key}
              id={optionIdFor(i)}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={safeActive === i}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActiveIndex(i)}
              onClick={() => {
                close(result.run);
              }}
              className={`block min-h-10 w-full px-3 py-2 text-left ${
                safeActive === i ? "bg-[var(--tc-active)]" : "hover:bg-[var(--tc-active)]"
              }`}
            >
              {result.label}
            </button>
          ))}
          <Suspense fallback={null}>
            <SearchObjectHits
              key={trimmed}
              query={trimmed}
              optionIdBase={idBase}
              activeId={activeId}
              onState={onHitState}
              onNavigate={gotoObject}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}

function MobileSearch({ actions, onClose }: { actions: SearchAction[]; onClose: CloseSearch }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { zIndex } = useDialogLayer(dialog, onClose, input);
  return (
    <div
      className="fixed inset-0 overflow-y-auto bg-black/40 p-3 pt-4"
      style={{ zIndex }}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("shell.search.label")}
        tabIndex={-1}
        className="rounded-md bg-[var(--tc-surface)] p-3 text-[var(--tc-text)] shadow-xl"
      >
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-medium">{t("shell.search.label")}</h2>
          <button
            type="button"
            aria-label={t("shell.search.close")}
            onClick={() => onClose()}
            className="grid h-10 w-10 place-items-center rounded hover:bg-[var(--tc-active)]"
          >
            <Icon name="close" width={20} height={20} />
          </button>
        </div>
        <SearchForm actions={actions} mobile onClose={onClose} inputRef={input} />
      </div>
    </div>
  );
}

/** One active search form, shared by desktop and the mobile dialog. */
export default function GlobalSearch({ actions, onMobileOpen }: { actions: SearchAction[]; onMobileOpen: () => void }) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 768px)").matches);
  const mobileOpen = location.state?.mobileGlobalSearch === true;
  const afterClose = useRef<(() => void) | undefined>(undefined);
  const closeMobile = useCallback<CloseSearch>(
    (next) => {
      afterClose.current = next;
      if (mobileOpen) void navigate(-1);
      else {
        afterClose.current = undefined;
        next?.();
      }
    },
    [mobileOpen, navigate],
  );
  useEffect(() => {
    if (mobileOpen) return;
    const next = afterClose.current;
    afterClose.current = undefined;
    next?.();
  }, [mobileOpen]);
  useEffect(() => {
    const media = window.matchMedia("(min-width: 768px)");
    const onChange = () => {
      setDesktop(media.matches);
      if (media.matches) closeMobile();
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [closeMobile]);
  if (desktop)
    return (
      <div className="absolute w-[384px]" style={{ left: "calc(50% - 176.5px)" }}>
        <SearchForm actions={actions} />
      </div>
    );
  return (
    <>
      <button
        type="button"
        aria-label={t("shell.search.open")}
        aria-haspopup="dialog"
        aria-expanded={mobileOpen}
        onClick={() => {
          onMobileOpen();
          void navigate(location.pathname + location.search + location.hash, {
            state: { ...location.state, mobileGlobalSearch: true },
            preventScrollReset: true,
          });
        }}
        className="grid h-10 w-10 shrink-0 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
      >
        <Icon name="search" width={20} height={20} />
      </button>
      {mobileOpen && <MobileSearch actions={actions} onClose={closeMobile} />}
    </>
  );
}
