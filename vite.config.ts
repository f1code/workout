import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/** Runs after the write, so the list covers `public/` too. */
function serviceWorker(): Plugin {
  return {
    name: "service-worker",
    apply: "build",
    writeBundle({ dir }) {
      const source = readFileSync(join(import.meta.dirname, "web/sw.js"), "utf8");
      const hash = createHash("sha256").update(source);
      const files = readdirSync(dir!, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
        .map((file) => {
          const url = `/${relative(dir!, file)}`;
          hash.update(url).update(readFileSync(file));
          return url === "/index.html" ? "/" : url;
        });
      const cache = `shell-${hash.digest("hex").slice(0, 12)}`;
      const head = `const CACHE = ${JSON.stringify(cache)};\nconst FILES = ${JSON.stringify(files)};\n`;
      writeFileSync(join(dir!, "sw.js"), head + source);
    },
  };
}

export default defineConfig({
  root: "web",
  plugins: [react(), serviceWorker()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://localhost:8080" } },
  test: { root: ".", include: ["{core,harness,server,web}/**/*.test.ts"] },
});
