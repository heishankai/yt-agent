import { request } from '@umijs/max';
import { API_PREFIX } from '@yt-agent/constants';
import type { ApiResponse } from '@yt-agent/types';

export function getHealth() {
  return request<ApiResponse<{ status: 'ok' }>>(`${API_PREFIX}/health`);
}
