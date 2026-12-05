import React, { type ReactNode } from "react";
import { Link } from "react-router";

import type { EntityName } from "../lib/entities";
import { entityHref } from "../lib/entity-link";
import { createPrefetchHandlers, prefetchEntityDetail } from "../lib/prefetch";

export interface EntityRefLinkProps {
  entity: EntityName;
  id: string | number | null | undefined;
  /** Visible label (usually the entity name); falls back to the id. */
  label?: ReactNode;
  title?: string;
  className?: string;
  /** Override the target (e.g. a filtered list) instead of the entity detail page. */
  to?: string;
}

/**
 * Shared inline reference to another entity (#677). Renders a real <a> through React Router so
 * normal clicks stay inside the SPA while Ctrl/Cmd-click and middle-click open a new tab; it is
 * keyboard focusable and exposes the entity in `data-entity-ref`.
 *
 * Empty/unknown ids degrade to plain text (no dead links). `stopPropagation` keeps a cell click
 * from also triggering the surrounding row's selection/expansion.
 */
export default function EntityRefLink({ entity, id, label, title, className, to }: EntityRefLinkProps) {
  const href = to ?? entityHref(entity, id);
  const text = label != null && String(label).trim() !== "" ? String(label) : String(id ?? "—");
  if (!href) return <span className={className}>{text}</span>;
  const sid = id == null ? "" : String(id);
  const prefetch = createPrefetchHandlers(() => prefetchEntityDetail(entity, sid));
  return (
    <Link
      className={`tc-link tc-entity-ref${className ? ` ${className}` : ""}`}
      to={href}
      title={title ?? text}
      data-entity-ref={entity}
      {...prefetch}
      onClick={(event) => event.stopPropagation()}
    >
      {text}
    </Link>
  );
}
