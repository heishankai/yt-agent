import { build } from 'esbuild';
import { cp } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Worker 与受限 iframe 各自独立运行，不依赖 Umi 运行时，也不进入聊天首屏。
const outdir = 'public/preview';
await build({
  entryPoints: ['sheet', 'word', 'slides'].map((name) => 'src/pages/chat/preview/' + name + '.ts'),
  outdir,
  bundle: true,
  minify: true,
  target: 'es2022',
  format: 'iife',
});
const pdf = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
await cp(pdf + '/build/pdf.worker.min.mjs', outdir + '/pdf.worker.min.mjs');
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  await cp(pdf + '/' + folder, outdir + '/' + folder, { recursive: true });
}
