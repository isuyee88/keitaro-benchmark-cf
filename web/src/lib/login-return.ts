/** Keep client-only bookmark state out of the login document request. */
export function loginRedirect(location: { pathname: string; search: string; hash?: string }): string {
  return `/login?next=${encodeURIComponent(location.pathname + location.search)}${location.hash ?? ""}`;
}

export function loginReturnTarget(next: string | null, fragment: string): string {
  if (
    !next?.startsWith("/") ||
    next.startsWith("//") ||
    next.includes("\\") ||
    [...next].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    return "/";
  try {
    const url = new URL(next, "https://local.invalid");
    if (url.origin !== "https://local.invalid" || url.pathname.startsWith("//") || url.pathname === "/login")
      return "/";
    return url.pathname + url.search + (fragment.startsWith("#") ? fragment : url.hash);
  } catch {
    return "/";
  }
}
