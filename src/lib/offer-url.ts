/** Validate syntax without rewriting stored path/query macro templates or probing a destination. */
export function validOfferUrl(value: string): boolean {
  try {
    // The Offer API retains its existing boundary trim. Stored/runtime references must
    // already be canonical there; URL's parser must not silently strip embedded controls.
    if (value !== value.trim() || [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
      return false;
    const url = new URL(value);
    return /^https?:\/\//i.test(value) && ["http:", "https:"].includes(url.protocol) && !!url.hostname;
  } catch {
    return false;
  }
}
