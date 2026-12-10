/**
 * One rule the owner gave: TASVideos.org is off limits. No page, no API, no
 * data from it — not through `webfetch`, not through a search, not through a
 * shell command or a script this plugin's host runs.
 *
 * It is checked on the arguments of every tool call, because a model reaches
 * the web through the host's tools, not through Chimera's.
 */

const BLOCKED = /tasvideos\.org/i;

/** The first string in the call that names the site, so the refusal can quote it. */
export function tasvideosHit(value: unknown, depth = 0): string | undefined {
  if (depth > 8) return undefined;
  if (typeof value === "string") {
    const at = value.search(BLOCKED);
    if (at < 0) return undefined;
    const start = Math.max(0, at - 40);
    return value.slice(start, Math.min(value.length, at + 80)).trim();
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const hit = tasvideosHit(entry, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      const hit = tasvideosHit(entry, depth + 1);
      if (hit) return hit;
    }
  }
  return undefined;
}
