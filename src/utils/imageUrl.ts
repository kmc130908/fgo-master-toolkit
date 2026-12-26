/**
 * Resolve any Atlas Academy static image URL to our local Tauri disk-cached
 * protocol (`http://fgoimg.localhost/<rel_path>`), which:
 *   1. Reads from `%APPDATA%/img_cache/` in <1ms when cached
 *   2. Fetches JP uncensored asset first on cache miss, falling back to CN
 *   3. Persists to disk automatically for future offline use
 */
export function resolveFgoImageUrl(url?: string | null): string {
  if (!url) return "";
  const trimmed = url.trim();
  if (!trimmed) return "";

  const prefixes = [
    "https://static.atlasacademy.io/CN/",
    "https://static.atlasacademy.io/JP/",
    "https://static.atlasacademy.io/NA/",
  ];

  for (const p of prefixes) {
    if (trimmed.startsWith(p)) {
      const rel = trimmed.slice(p.length);
      if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
        return `http://fgoimg.localhost/${rel}`;
      }
      // Browser dev fallback: prefer JP uncensored directly
      return `https://static.atlasacademy.io/JP/${rel}`;
    }
  }
  return trimmed;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}
