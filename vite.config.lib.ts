import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    emptyOutDir: true,
    license: { fileName: "THIRD_PARTY_LICENSES.md" },
    lib: {
      entry: {
        core: fileURLToPath(new URL("./src/core.ts", import.meta.url)),
        cli: fileURLToPath(new URL("./src/cli.ts", import.meta.url)),
      },
      fileName: (_, name) => `${name}.js`,
      formats: ["es"],
    },
    outDir: "lib",
    rollupOptions: {
      external: /^node:/,
      output: {
        banner: (chunk) => chunk.name === "cli" ? "#!/usr/bin/env node" : "",
      },
    },
  },
});
