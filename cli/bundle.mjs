#!/usr/bin/env node
/**
 * bundle.mjs — produce a single JS file for SEA embedding.
 *
 * Reads cli/src/main.ts (and its transitive imports, which include hub/src/*).
 * Outputs packaging/sea/build/main.cjs. esbuild handles TypeScript-to-JS,
 * ESM-to-CJS (SEA wants CJS), and dependency tree-shaking.
 *
 * Externals:
 *   - node:* modules (built-in, never bundled)
 *   - @modelcontextprotocol/sdk's URL/crypto-heavy deeps that esbuild sometimes
 *     can't statically resolve — we let them resolve at runtime.
 *
 * Everything else (ws, grammy, zod, dotenv) is bundled.
 *
 * To run:
 *   node packaging/sea/bundle.mjs
 */

import esbuild from 'esbuild';
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, chmodSync } from 'fs';

// This script lives in cli/ so `import esbuild from 'esbuild'` resolves against
// cli/node_modules. The output still goes to packaging/sea/build/ so the SEA
// config + generated blob stay colocated.
const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const cliEntry = join(__dirname, 'src', 'main.ts');
const outDir = join(repoRoot, 'packaging', 'sea', 'build');
// Node 22 SEA only supports CJS entry points (ESM support is unshipped).
// esbuild rewrites ESM sources → CJS, polyfills `import.meta.url` via
// `pathToFileURL(__filename)`, and our code avoids top-level await.
const outFile = join(outDir, 'main.cjs');

mkdirSync(outDir, { recursive: true });

// Read version from hub/package.json so builds are self-identifying
const hubPkg = JSON.parse(readFileSync(join(repoRoot, 'hub', 'package.json'), 'utf-8'));
const version = hubPkg.version ?? '0.0.0';

// Build embedded recipes payload (`manifest.json` + all `recipes/*.yaml` raw texts)
// so standalone SEA binaries (`anyagent recipes ...` and `anyagent worker join --recipe ...`)
// work from any directory without requiring an on-disk git checkout.
const recipesDir = join(repoRoot, 'recipes');
const recipesManifestPath = join(recipesDir, 'manifest.json');
if (!existsSync(recipesManifestPath)) {
  throw new Error(`[bundle] Missing recipes manifest: ${recipesManifestPath}`);
}
const recipesManifestRaw = readFileSync(recipesManifestPath, 'utf-8');
const recipesManifestParsed = JSON.parse(recipesManifestRaw);
const embeddedRecipeFiles = {};
for (const [recipeName, entry] of Object.entries(recipesManifestParsed.recipes ?? {})) {
  if (!entry || typeof entry.file !== 'string') {
    throw new Error(`[bundle] Invalid recipe entry "${recipeName}" in recipes/manifest.json`);
  }
  const recipeFilePath = join(recipesDir, entry.file);
  if (!existsSync(recipeFilePath)) {
    throw new Error(`[bundle] Missing recipe YAML for "${recipeName}": ${recipeFilePath}`);
  }
  embeddedRecipeFiles[entry.file] = readFileSync(recipeFilePath, 'utf-8');
}
const embeddedRecipesPayload = {
  manifestRaw: recipesManifestRaw,
  files: embeddedRecipeFiles,
};
console.log(`[bundle] embedded ${Object.keys(embeddedRecipeFiles).length} recipes from ${recipesDir}`);

// Resolve node-pty/lib/utils.js to our shim so `require('./utils')` from
// inside node-pty's bundled code returns the SEA-asset loader. Without this
// the bundled worker would try to require a .node file that doesn't exist in
// the virtual SEA filesystem.
const shimPath = resolve(__dirname, 'src', 'node-pty-shim.cjs');
if (!existsSync(shimPath)) {
  throw new Error(`[bundle] node-pty shim missing: ${shimPath}`);
}

// Locate node-pty/lib/utils.js under worker's node_modules — esbuild follows
// imports from the cli entry → worker/src/run.ts → @anyagent/sdk and worker
// sources → node-pty. By pinning the target we make sure we only shim the
// specific file, not anything else that happens to be called utils.js.
const nodePtyUtilsPath = (() => {
  const candidates = [
    join(repoRoot, 'worker', 'node_modules', 'node-pty', 'lib', 'utils.js'),
    join(repoRoot, 'node_modules', 'node-pty', 'lib', 'utils.js'),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('[bundle] Cannot find node-pty/lib/utils.js — run `npm ci` in worker/');
})();
console.log(`[bundle] shim target: ${nodePtyUtilsPath}`);
console.log(`[bundle] shim source: ${shimPath}`);

// Locate official @cedar-policy/cedar-wasm binary so we can:
//   1. Copy cedar_wasm_bg.wasm alongside packaging/sea/build/main.cjs for direct `node main.cjs` execution.
//   2. Embed cedar_wasm_bg.wasm as a Node 22 SEA raw asset (`getRawAsset('cedar_wasm_bg.wasm')`).
const cedarWasmBinaryPath = (() => {
  const candidates = [
    join(repoRoot, 'cli', 'node_modules', '@cedar-policy', 'cedar-wasm', 'nodejs', 'cedar_wasm_bg.wasm'),
    join(repoRoot, 'hub', 'node_modules', '@cedar-policy', 'cedar-wasm', 'nodejs', 'cedar_wasm_bg.wasm'),
    join(repoRoot, 'node_modules', '@cedar-policy', 'cedar-wasm', 'nodejs', 'cedar_wasm_bg.wasm'),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('[bundle] Cannot find @cedar-policy/cedar-wasm/nodejs/cedar_wasm_bg.wasm — run `npm ci` in cli/ and hub/');
})();
const cedarWasmOutPath = join(outDir, 'cedar_wasm_bg.wasm');
copyFileSync(cedarWasmBinaryPath, cedarWasmOutPath);
console.log(`[bundle] copied cedar_wasm_bg.wasm → ${cedarWasmOutPath}`);

const cedarWasmShimPlugin = {
  name: 'cedar-wasm-sea-shim',
  setup(build) {
    build.onLoad({ filter: /@cedar-policy[/\\]cedar-wasm[/\\]nodejs[/\\]cedar_wasm\.js$/ }, async (args) => {
      const normalized = readFileSync(args.path, 'utf-8').replace(/\r\n/g, '\n');
      const needle = "const wasmPath = `${__dirname}/cedar_wasm_bg.wasm`;\nconst wasmBytes = require('fs').readFileSync(wasmPath);";
      if (!normalized.includes(needle)) {
        throw new Error(`[bundle] Unexpected @cedar-policy/cedar-wasm loader layout in ${args.path}`);
      }
      const replacement = `const wasmBytes = (() => {
  try {
    const sea = require('node:sea');
    if (sea && typeof sea.isSea === 'function' && sea.isSea()) {
      return Buffer.from(sea.getRawAsset('cedar_wasm_bg.wasm'));
    }
  } catch {}
  return require('fs').readFileSync(require('path').join(__dirname, 'cedar_wasm_bg.wasm'));
})();`;
      return {
        contents: normalized.replace(needle, replacement),
        loader: 'js',
      };
    });
  },
};

const nodePtyShimPlugin = {
  name: 'node-pty-shim',
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      // Only swap the exact utils.js inside node-pty/lib. Use endsWith to
      // match regardless of whether the importer path is absolute or via
      // a workspace symlink.
      if (args.path === './utils' || args.path === './utils.js') {
        // Importer resolves it under node-pty/lib/. We trust esbuild's resolver
        // by NOT intercepting here — instead, intercept the final resolution:
      }
      return null;
    });
    build.onLoad({ filter: /node-pty[/\\]lib[/\\]utils\.js$/ }, async (args) => {
      void args;
      return {
        contents: readFileSync(shimPath, 'utf-8'),
        loader: 'js',
      };
    });
  },
};

await esbuild.build({
  entryPoints: [cliEntry],
  bundle: true,
  outfile: outFile,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // SEA bundles are self-contained — `import.meta.url` points INSIDE the
  // blob, which is useless for locating data/log directories at runtime.
  // Instead, we let hub/src/paths.ts resolve via cwd + env var.
  // (No banner: cli/src/main.ts already starts with a shebang, and ESM
  // rejects a duplicate on line 2.)
  // The only things left external are:
  //   node:* — built-in modules
  //   node-gyp-build / bindings / native-loader-y packages we don't actually
  //   use (ws has optional zlib bindings that fall back to pure JS)
  external: [
    // node: built-ins — esbuild handles these, listing for clarity
    'node:*',
    // ws optional deps — fall back to JS implementations when not installed
    'bufferutil',
    'utf-8-validate',
  ],
  define: {
    // Injected into cli/src/main.ts
    __ANYAGENT_VERSION__: JSON.stringify(version),
    __ANYAGENT_EMBEDDED_RECIPES_PAYLOAD__: JSON.stringify(embeddedRecipesPayload),
  },
  plugins: [nodePtyShimPlugin, cedarWasmShimPlugin],
  // SEA wants a single file — don't split
  splitting: false,
  // Slight win: strip legal comments (license text) from transitive deps
  legalComments: 'none',
  // Keep stacktraces pointing at meaningful locations
  sourcemap: false,
  minify: false,
  logLevel: 'info',
});

// Also mirror bundle + cedar wasm + ESM entry into cli/dist/ so `node cli/dist/main.js` works directly
const cliDistDir = join(__dirname, 'dist');
mkdirSync(cliDistDir, { recursive: true });
copyFileSync(outFile, join(cliDistDir, 'main.cjs'));
copyFileSync(cedarWasmBinaryPath, join(cliDistDir, 'cedar_wasm_bg.wasm'));
const cliDistMainJs = join(cliDistDir, 'main.js');
writeFileSync(cliDistMainJs, "#!/usr/bin/env node\nimport './main.cjs';\n", { mode: 0o755 });
try { chmodSync(cliDistMainJs, 0o755); } catch { /* ignore */ }

// Report size
const { statSync } = await import('fs');
const sizeMb = (statSync(outFile).size / 1024 / 1024).toFixed(2);
console.log(`[bundle] wrote ${outFile} (${sizeMb} MB, version ${version})`);
