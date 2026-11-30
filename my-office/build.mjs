// بناء الواجهة: يجمع Univer وكود الواجهة في public/build مع تقسيم الكود
// (قواميس اللغات وغيرها تُحمَّل فقط عند الحاجة).
import { build } from 'esbuild';
import { rm } from 'node:fs/promises';

await rm('public/build', { recursive: true, force: true });
await build({
  entryPoints: { app: 'client/main.js' },
  bundle: true,
  minify: true,
  splitting: true,
  format: 'esm',
  target: 'es2020',
  outdir: 'public/build',
  chunkNames: 'chunks/[name]-[hash]',
  assetNames: 'assets/[name]-[hash]',
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file', '.svg': 'file' },
  logLevel: 'info',
});
