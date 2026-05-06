/**
 * Bundles src/index.ts and all its dependencies into a single
 * self-contained dist/index.js. The plugin manifest spawns this file
 * directly with `node dist/index.js`, so the cloned plugin repo doesn't
 * need a `pnpm install` to run.
 */

import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  outfile: "dist/index.js",
  minify: false,
  sourcemap: false,
  banner: { js: "#!/usr/bin/env node" },
  // mathjs uses some optional dynamic features (e.g. expression compile);
  // keep them in the bundle, just don't tree-shake aggressively.
  treeShaking: true,
  legalComments: "none",
});

console.error("[math-mcp] built dist/index.js");
