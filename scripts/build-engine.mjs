import { build } from 'esbuild';

await build({
  entryPoints: ['engine/src/main.ts'],
  outfile: 'dist/engine/engine.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: false,
  // Native module: copied next to the bundle by install-host.mjs.
  external: ['@napi-rs/keyring'],
  // CommonJS dependencies inside an ESM bundle still call require().
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
