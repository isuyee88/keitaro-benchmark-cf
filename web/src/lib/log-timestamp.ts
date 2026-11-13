const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?$/;

/** AE zone-less timestamps are UTC; ISO offsets identify an instant, never browser local time. */
export function logTimestampUtc(timestamp: string): string | null {
  const match = TIMESTAMP.exec(timestamp);
  if (!match) return null;
  const [, date, time, fraction = "", zone = "Z"] = match;
  const clock = date + "T" + time + "." + fraction.padEnd(3, "0").slice(0, 3);
  const wallClock = Date.parse(clock + "Z");
  // Reject calendar/clock rollover, including 24:00, before applying an explicit offset.
  if (!Number.isFinite(wallClock) || new Date(wallClock).toISOString() !== clock + "Z") return null;
  const instant = Date.parse(clock + zone);
  if (!Number.isFinite(instant)) return null;
  const iso = new Date(instant).toISOString();
  return iso.length === 24 ? iso : null;
}
