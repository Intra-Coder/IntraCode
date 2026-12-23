import { existsSync } from "node:fs";
import path from "node:path";

const BUILD = path.resolve(import.meta.dir, "../../web/dist");

/** The panel loads only its own files and cannot be framed. */
const HEADERS = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/**
 * Serves the built panel. These files hold no data, so they need no token: the
 * page asks for one and sends it with each API request.
 */
export async function servePanel(
  method: string,
  pathname: string,
  env: Record<string, string | undefined>,
): Promise<Response | null> {
  if (method !== "GET") return null;
  const root = env.FACTORY_WEB_DIR?.trim() || BUILD;
  if (/^\/assets\/[\w.-]+$/.test(pathname)) {
    const file = Bun.file(path.join(root, pathname));
    if (!(await file.exists())) return new Response(null, { status: 404 });
    return new Response(file, {
      headers: {
        ...HEADERS,
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }
  if (pathname !== "/") return null;
  const index = path.join(root, "index.html");
  if (!existsSync(index))
    return new Response("O painel não foi compilado. Rode: bun run web:build\n", {
      status: 503,
      headers: HEADERS,
    });
  return new Response(Bun.file(index), {
    headers: { ...HEADERS, "cache-control": "no-cache" },
  });
}
