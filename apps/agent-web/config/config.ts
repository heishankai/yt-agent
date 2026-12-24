import { defineConfig } from '@umijs/max';
import { routes } from './routes';

export default defineConfig({
  antd: {},
  mfsu: false,
  // 隔离 Mermaid 等异步模块的 esbuild 辅助变量。
  esbuildMinifyIIFE: true,
  request: {},
  routes,
});
