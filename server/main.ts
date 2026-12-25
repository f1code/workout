import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, relative } from "node:path";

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

export function createApp(dist: string) {
  const files = loadFiles(dist);
  if (!files.has("/index.html")) throw new Error(`${dist}/index.html is missing: run npm run build`);

  return createServer((req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const path = (req.url ?? "/").replace(/\?.*/, "");
    if (path === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }
    const file = path === "/" ? "/index.html" : path;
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
  const server = createApp(join(import.meta.dirname, "../dist"));
  const port = Number(process.env.PORT ?? 8080);
  server.listen(port, () => console.log(`listening on ${port}`));
  process.on("SIGTERM", () => server.close());
}
