import * as React from "react";
import { BRAND_ICONS } from "../lib/brand-icons";
import { dimensionVisual, type DeviceIconKey } from "../lib/dimension-visuals";

const DEVICE_PATHS: Record<DeviceIconKey, string> = {
  desktop: "M3 4h18v12H3z M8 21h8 M12 16v5",
  mobile: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z M10 5h4 M11 19h2",
  tablet: "M5 2h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z M11 19h2",
  bot: "M5 7h14a2 2 0 0 1 2 2v10H3V9a2 2 0 0 1 2-2z M12 3v4 M10 3h4 M7 11v2 M17 11v2 M8 16h8 M1 12v4 M23 12v4",
};

/** Decorative, local artwork accompanies the same text used for sorting and CSV. */
export default function DimensionValue({ kind, value }: { kind: string; value: string | number | null | undefined }) {
  const { label, icon } = dimensionVisual(kind, value);
  const [failedFlag, setFailedFlag] = React.useState<string>();
  return (
    <span className="tc-dimension" data-dimension={kind} title={label}>
      {icon && (
        <span className="tc-dimension-mark" aria-hidden="true">
          {icon.type === "flag" ? (
            failedFlag !== icon.key && (
              <img
                src={`/icons/flags/${icon.key}.svg`}
                alt=""
                aria-hidden="true"
                data-dimension-icon={icon.key}
                className="tc-dimension-flag"
                width="20"
                height="15"
                loading="lazy"
                decoding="async"
                onError={() => setFailedFlag(icon.key)}
              />
            )
          ) : icon.type === "brand" ? (
            <svg
              viewBox={`0 0 ${BRAND_ICONS[icon.key].width} ${BRAND_ICONS[icon.key].height}`}
              width="16"
              height="16"
              aria-hidden="true"
              focusable="false"
              data-dimension-icon={icon.key}
              className={`tc-dimension-brand tc-dimension-${icon.key}`}
              fill="currentColor"
            >
              <path d={BRAND_ICONS[icon.key].path} />
            </svg>
          ) : (
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              aria-hidden="true"
              focusable="false"
              data-dimension-icon={icon.key}
              className="tc-dimension-device"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={DEVICE_PATHS[icon.key]} />
            </svg>
          )}
        </span>
      )}
      <span className="tc-dimension-label">{label}</span>
    </span>
  );
}
