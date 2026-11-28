import { lazy, Suspense, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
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
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trimmed = query.trim();
  const [hitState, setHitState] = useState<{ query: string; first: ObjectHit | null; busy: boolean }>({
    query: "",
    first: null,
    busy: false,
  });
  const onHitState = useCallback(
    (state: { first: ObjectHit | null; busy: boolean }) => setHitState({ query: trimmed, ...state }),
    [trimmed],
  );
  const firstHit = hitState.query === trimmed ? hitState.first : null;
  const busy = hitState.query !== trimmed || hitState.busy;
  const term = trimmed.toLowerCase();
  const results = term
    ? actions.filter(({ key, label }) => label.toLowerCase().includes(term) || key.toLowerCase().includes(term))
    : [];
  const close = (afterClose?: () => void) => {
    setOpen(false);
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
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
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
          className={`pointer-events-none absolute left-2.5 text-[var(--tc-text-muted)] ${mobile ? "top-3" : "top-2"}`}
        />
        <input
          ref={inputRef}
          aria-label={t("shell.search.label")}
          placeholder={t("shell.search.placeholder")}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onKeyDown={(event) => event.key === "Escape" && setOpen(false)}
          className={`w-full rounded-md pl-8 pr-3 text-sm placeholder:text-[var(--tc-text-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--tc-focus-ring)] ${
            mobile
              ? "h-11 border border-[var(--tc-border)] bg-[var(--tc-surface)] text-[var(--tc-text)]"
              : "h-8 border-0 bg-[var(--tc-topbar-input)] text-[var(--tc-text-invert)]"
          }`}
        />
      </form>
      {open && trimmed && (
        <div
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
          {results.map((result) => (
            <button
              key={result.key}
              type="button"
              role="option"
              aria-selected={false}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                close(result.run);
              }}
              className="block min-h-10 w-full px-3 py-2 text-left hover:bg-[var(--tc-active)]"
            >
              {result.label}
            </button>
          ))}
          <Suspense fallback={null}>
            <SearchObjectHits key={trimmed} query={trimmed} onState={onHitState} onNavigate={gotoObject} />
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
