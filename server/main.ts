import { readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { extname, join, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { createAuth, DB, ORIGIN, openDb, type Reply } from "./auth.ts";
import { createDocs } from "./docs.ts";

const MAX_BODY = 64 * 1024;
// nginx refuses more before the server sees it (client_max_body_size).
const MAX_PUSH = 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

// In memory, so a request path never reaches the disk.
function loadFiles(dist: string) {
  const files = new Map<string, Buffer>();
  for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    files.set(`/${relative(dist, file)}`, readFileSync(file));
  }
  return files;
}

/** An empty body reads as `{}`. A number is the status to answer with. */
async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown> | 400 | 413> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Reads past the limit without keeping it: stopping early would cut the connection before the answer.
  for await (const chunk of req) if ((size += chunk.length) <= limit) chunks.push(chunk);
  if (size > limit) return 413;
  try {
    const body = size ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    return body && typeof body === "object" && !Array.isArray(body) ? body : 400;
  } catch {
    return 400;
  }
}

export function createApp(dist: string, db: DatabaseSync, origin: string) {
  const files = loadFiles(dist);
  if (!files.has("/index.html")) throw new Error(`${dist}/index.html is missing: run npm run build`);
  const auth = createAuth(db, origin);
  const docs = createDocs(db);

  async function api(req: IncomingMessage, path: string): Promise<Reply> {
    const route = `${req.method} ${path}`;
    const open = auth.open[route];
    if (open) {
      const body = await readJson(req, MAX_BODY);
      return typeof body === "number" ? { status: body } : open(body);
    }
    const userId = auth.userOf(req);
    if (!userId) return { status: 401 };
    if (path !== "/api/docs") return auth.signedIn[route]?.(req, userId) ?? { status: 404 };
    // The app sends the user whose docs it holds. The cookie may be another's: someone enrolled in this browser
    // and left at "Passkey saved".
    if (req.headers["x-user"] !== userId) return { status: 401 };
    if (req.method === "GET") return docs.pull(userId, req.url!);
    if (req.method !== "POST") return { status: 404 };
    const body = await readJson(req, MAX_PUSH);
    if (typeof body === "number") return { status: body };
    // Again: the sign-in session may have ended during the read.
    return auth.userOf(req) === userId ? docs.push(userId, body) : { status: 401 };
  }

  return createServer((req, res) => {
    const path = (req.url ?? "/").replace(/\?.*/, "");
    if (path.startsWith("/api/")) {
      api(req, path)
        .catch((error): Reply => {
          console.error(error);
          return { status: 500 };
        })
        .then(({ status, json, cookie }) => {
          res.writeHead(status, {
            "Cache-Control": "no-store",
            ...(cookie && { "Set-Cookie": cookie }),
            ...(json !== undefined && { "Content-Type": "application/json" }),
          });
          res.end(JSON.stringify(json));
        });
      return;
    }
    res.setHeader("Cache-Control", "no-cache");
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    if (path === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }
    // /enroll, not /#token: an old service worker answers / with its old shell.
    const file = path === "/" || path === "/enroll" ? "/index.html" : path;
    const body = files.get(file);
    if (!body) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
      return;
    }
    res
      .writeHead(200, {
        "Content-Type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
        "Content-Length": body.length,
        ...(file.startsWith("/assets/") && { "Cache-Control": "public, max-age=31536000, immutable" }),
      })
      .end(body);
  });
}

if (import.meta.main) {
  const db = openDb(DB);
  const server = createApp(join(import.meta.dirname, "../dist"), db, ORIGIN);
  const port = Number(process.env.PORT ?? 8080);
  server.listen(port, () => console.log(`listening on ${port}`));
  process.on("SIGTERM", () => server.close(() => db.close()));
}
