import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: ["src/cli.ts", "src/index.ts"],
    outDir: "dist",
    format: ["cjs"],
    platform: "node",
    target: "es2022",
    bundle: true,
    splitting: false,
    sourcemap: true,
    minify: false,
    clean: false,
  },
  {
    entry: { app: "src/viewer/client/main.tsx" },
    outDir: "dist/viewer",
    format: ["iife"],
    platform: "browser",
    target: "es2022",
    bundle: true,
    splitting: false,
    sourcemap: false,
    minify: true,
    clean: false,
    tsconfig: "tsconfig.viewer.json",
    noExternal: [/.*/],
    outExtension() {
      return { js: ".js" };
    },
    esbuildOptions(options) {
      options.jsx = "automatic";
      options.jsxImportSource = "lithent";
    },
  },
]);
