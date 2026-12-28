import react from '@vitejs/plugin-react';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/** package.json is the single source of the version number. */
const version = () => ({
  name: 'si-version',
  closeBundle() {
    const file = 'dist/extension/manifest.json';
    const { version: v } = JSON.parse(readFileSync('package.json', 'utf8'));
    writeFileSync(file, `${JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version: v }, null, 2)}\n`);
  },
});

const pdfAssets = () => ({
  name: 'si-pdf-assets',
  closeBundle() {
    const output = 'dist/extension/pdfjs';
    mkdirSync(output, { recursive: true });
    for (const file of ['cmaps', 'standard_fonts', 'iccs', 'wasm', 'LICENSE']) {
      cpSync(`node_modules/pdfjs-dist/${file}`, `${output}/${file}`, { recursive: true });
    }
  },
});

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [react(), version(), pdfAssets()],
  build: {
    outDir: '../dist/extension', emptyOutDir: true, target: 'chrome120', modulePreload: { polyfill: false }, assetsInlineLimit: 0,
    rollupOptions: {
      input: { app: 'extension/app.html', sound: 'extension/sound.html', background: 'extension/src/background.ts' },
      output: { entryFileNames: (c) => (c.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js') },
    },
  },
});
