import { defineConfig } from '@umijs/max';
import { getApiProxy } from './utils';

export default defineConfig({
  proxy: getApiProxy(process.env.AGENT_API_TARGET || 'http://127.0.0.1:3000'),
});
