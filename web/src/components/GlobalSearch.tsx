import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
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
  const listboxId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const ref = useRef<HTMLDivElement>(null);
  const trimmed = query.trim();
  const [hitState, setHitState] = useState<{
    query: string;
    first: ObjectHit | null;
    hits: ObjectHit[];
    busy: boolean;
  }>({
    query: "",
    first: null,
    hits: [],
    busy: false,
  });
  const onHitState = useCallback(
    (state: { first: ObjectHit | null; hits: ObjectHit[]; busy: boolean }) => setHitState({ query: trimmed, ...state }),
    [trimmed],
  );
  const firstHit = hitState.query === trimmed ? hitState.first : null;
  const activeHits = useMemo(() => (hitState.query === trimmed ? hitState.hits : []), [hitState, trimmed]);
  const busy = hitState.query !== trimmed || hitState.busy;
  const term = trimmed.toLowerCase();
  const results = useMemo(
    () =>
      term
        ? actions.filter(({ key, label }) => label.toLowerCase().includes(term) || key.toLowerCase().includes(term))
        : [],
    [actions, term],
  );
  const close = useCallback(
    (afterClose?: () => void) => {
      setOpen(false);
      setQuery("");
      setActiveIndex(-1);
      if (onClose) onClose(afterClose);
      else afterClose?.();
    },
    [onClose],
  );
  const gotoObject = useCallback(
    (path: string, q: string) => {
      close(() => navigate(`${path}?q=${encodeURIComponent(q)}`));
    },
    [close, navigate],
  );
  const flatOptions = useMemo(() => {
    const actionOpts = results.map((result) => ({
      id: `search-opt-action-${result.key}`,
      run: () => close(result.run),
    }));
    const objectOpts = activeHits.flatMap((hit) =>
      hit.rows.map((row) => ({
        id: `search-opt-${hit.entity}-${row.id}`,
        run: () => gotoObject(hit.path, row.label),
      })),
    );
    return [...actionOpts, ...objectOpts];
  }, [results, activeHits, close, gotoObject]);
  const resolvedActiveIndex = activeIndex >= 0 && activeIndex < flatOptions.length ? activeIndex : -1;
  const activeOption = resolvedActiveIndex >= 0 ? flatOptions[resolvedActiveIndex] : null;
  const listVisible = Boolean(open && trimmed);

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
          if (activeOption) return activeOption.run();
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
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={listVisible}
          aria-controls={listVisible ? listboxId : undefined}
          aria-activedescendant={activeOption?.id}
          aria-label={t("shell.search.label")}
          placeholder={t("shell.search.placeholder")}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(-1);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setOpen(false);
              setActiveIndex(-1);
              return;
            }
            if (!listVisible || flatOptions.length === 0) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActiveIndex((prev) => (prev + 1) % flatOptions.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActiveIndex((prev) => (prev <= 0 ? flatOptions.length - 1 : prev - 1));
            } else if (event.key === "Home") {
              event.preventDefault();
              setActiveIndex(0);
            } else if (event.key === "End") {
              event.preventDefault();
              setActiveIndex(flatOptions.length - 1);
            }
          }}
          className={`w-full rounded-md pl-8 pr-3 text-sm placeholder:text-[var(--tc-text-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--tc-focus-ring)] ${
            mobile
              ? "h-11 border border-[var(--tc-border)] bg-[var(--tc-surface)] text-[var(--tc-text)]"
              : "h-8 border-0 bg-[var(--tc-topbar-input)] text-[var(--tc-text-invert)]"
          }`}
        />
      </form>
      {listVisible && (
        <div
          id={listboxId}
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
          {results.map((result) => {
            const optionId = `search-opt-action-${result.key}`;
            const selected = activeOption?.id === optionId;
            return (
              <button
                key={result.key}
                id={optionId}
                type="button"
                role="option"
                aria-selected={selected}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  close(result.run);
                }}
                className={`block min-h-10 w-full px-3 py-2 text-left hover:bg-[var(--tc-active)] ${selected ? "bg-[var(--tc-active)]" : ""}`}
              >
                {result.label}
              </button>
            );
          })}
          <Suspense fallback={null}>
            <SearchObjectHits
              key={trimmed}
              query={trimmed}
              onState={onHitState}
              onNavigate={gotoObject}
              activeOptionId={activeOption?.id}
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
