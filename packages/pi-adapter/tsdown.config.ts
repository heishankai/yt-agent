import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: 'src/index.ts',
  format: ['esm'],
  fixedExtension: false,
  dts: true,
  clean: true,
  copy: ['skills'],
  loader: {
    '.md': 'text',
    '.py': 'text',
  },
});
