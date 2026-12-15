import { API_PREFIX } from './constants';

export function getApiProxy(target?: string) {
  if (!target) return {};

  return {
    [API_PREFIX]: {
      target,
      changeOrigin: true,
    },
  };
}
