import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    emptyOutDir: true,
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
      external: [/^node:/, "jsonc-parser"],
      output: {
        banner: (chunk) => chunk.name === "cli" ? "#!/usr/bin/env node" : "",
      },
    },
  },
});
