import * as ipaddr from "ipaddr.js";

const MAX_URL_LENGTH = 2048;
export const MAX_POSTBACK_TARGETS = 16;

/** Configuration templates keep their own length limit before parameters are expanded. */
export function isAllowedOutboundPostbackUrlTemplate(value: string): boolean {
  if (value.length === 0 || value.length > MAX_URL_LENGTH) return false;
  return isAllowedOutboundPostbackDestination(value);
}

/** Revalidate the actual fetch destination without imposing a template limit on appended parameters. */
export function isAllowedOutboundPostbackDestination(value: string): boolean {
  const authority = /^https?:\/\/([^/?#]*)/i.exec(value)?.[1];
  if (!authority || authority.includes("{") || authority.includes("}")) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== (url.protocol === "https:" ? "443" : "80")) return false;

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home") ||
    hostname.endsWith(".lan") ||
    hostname.endsWith(".arpa")
  ) {
    return false;
  }

  const ipHost = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (ipaddr.isValid(ipHost)) {
    try {
      if (ipaddr.process(ipHost).range() !== "unicast") return false;
    } catch {
      return false;
    }
  }

  return true;
}

/** Keep the destination host while excluding credentials and identifiers from path or query values. */
export function redactOutboundPostbackUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.origin;
  } catch {
    return "[invalid-url]";
  }
}
