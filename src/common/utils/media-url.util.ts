/**
 * Uploads done without PUBLIC_API_URL stored `http://localhost:PORT/media/...`.
 * Rewrite those to the configured public API base so browsers can load them.
 */
export function rewriteLocalMediaUrl(
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  const publicBase = (process.env.PUBLIC_API_URL ?? '').replace(/\/$/, '');
  if (!publicBase) return url;

  const m = url.match(
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/media\/.+)$/i,
  );
  if (m) return `${publicBase}${m[3]}`;
  return url;
}
