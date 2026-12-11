import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  base: "./",
  server: { port: 5179, strictPort: true, fs: { allow: ["..", process.env.VIZ_MEDIA_DIR ?? ""].filter(Boolean) } },
  build: {
    target: "es2022",
    rollupOptions: {
      // The test harness is served by the dev server only; the public build is the app alone.
      input: { main: resolve(root, "index.html") },
    },
  },
  test: { include: ["test/unit/**/*.test.ts"] },
});
