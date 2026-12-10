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
      input: {
        main: resolve(root, "index.html"),
        harness: resolve(root, "harness.html"),
      },
    },
  },
  test: { include: ["test/unit/**/*.test.ts"] },
});
