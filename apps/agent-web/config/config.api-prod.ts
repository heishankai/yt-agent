import { defineConfig } from '@umijs/max';

// 生产网关将 /yt-agent/api 下的请求原样转发给 API 服务。
export default defineConfig({
  publicPath: '/',
});
