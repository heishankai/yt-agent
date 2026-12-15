import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: 'src/index.ts',
  format: ['cjs'],
  dts: true,
  fixedExtension: true,
  clean: true,
});
