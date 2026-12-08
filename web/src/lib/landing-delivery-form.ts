import { INBOUND_PARAMETER_KEYS } from "../../../shared/inbound-parameters";

const macros = new Set(INBOUND_PARAMETER_KEYS);

/** Early form feedback; the API additionally validates every dependent Campaign domain. */
export function landingFormError(form: Record<string, string | number>, trackerOrigin: string): string {
  if (form.type === "action") {
    return String(form.action_type ?? "") ? "" : "Choose an Action type for the Action Landing.";
  }
  if (form.type !== "redirect" && form.type !== "preload") return "";
  const value = String(form.url ?? "");
  const error = "Landing URL must be an external HTTPS URL without credentials or a prefilled _cta parameter.";
  try {
    if (
      !value ||
      value.trim() !== value ||
      [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
      value.includes("\\") ||
      new TextEncoder().encode(value).length > 8192
    )
      return error;
    const authority = /^[a-z]+:\/\/([^/?#]*)/i.exec(value)?.[1];
    if (!authority || /[{}]/.test(authority)) return error;
    let known = true;
    const expanded = value.replace(/\{([a-z][a-z0-9_]*)\}/g, (_whole, name: string) => {
      if (!macros.has(name)) known = false;
      return "x";
    });
    if (!known || /[{}]/.test(expanded)) return error;
    const url = new URL(value);
    const tracker = new URL(trackerOrigin);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username ||
      url.password ||
      `${url.hostname.replace(/\.+$/, "")}:${url.port}` === `${tracker.hostname.replace(/\.+$/, "")}:${tracker.port}` ||
      [...url.searchParams.keys()].some((key) => key.toLowerCase() === "_cta" || /[{}]/.test(key))
    )
      return error;
    return "";
  } catch {
    return error;
  }
}

/** The inactive variant remains in form state, but is explicitly cleared in the request. */
export function landingVariantPayload(form: Record<string, string | number>, payload: Record<string, unknown>) {
  if (form.type === "redirect")
    return { ...payload, html: null, folder: null, action_type: null, action_payload: null };
  if (form.type === "preload")
    return { ...payload, html: null, folder: null, redirect_type: "302", action_type: null, action_payload: null };
  if (form.type === "action") return { ...payload, url: null, redirect_type: "302" };
  // local：不携带重定向或 Action 字段；HTML/ZIP 由 local 承载。
  return { ...payload, url: null, redirect_type: "302", action_type: null, action_payload: null };
}

/** Relay only one opaque capability to the fixed trusted endpoint from this deployment. */
export function externalLandingOfferExample(trackerOrigin: string): string {
  const endpoint = new URL("/cta/", trackerOrigin).href;
  return `<meta name="referrer" content="no-referrer">
<a id="offer-link" rel="noreferrer noopener">Continue</a>
<script>
  const TRACKER_CTA = ${JSON.stringify(endpoint)};
  const values = new URL(location.href).searchParams.getAll("_cta");
  const capability = values.length === 1 ? values[0] : "";
  if (capability.length <= 8192 && /^cte2\\.[A-Za-z0-9_-]{16}\\.[A-Za-z0-9_-]{22,}$/.test(capability)) {
    document.getElementById("offer-link").href = TRACKER_CTA + encodeURIComponent(capability);
  }
</script>`;
}
