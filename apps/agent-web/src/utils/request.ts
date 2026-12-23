import type { AxiosError, RequestConfig } from '@umijs/max';
import type { ApiResponse } from '@yt-agent/types';
import { message } from 'antd';

const HTTP_ERRORS: Record<number, string> = {
  400: '请求参数有误',
  401: '登录状态已失效，请重新登录',
  403: '暂无操作权限',
  404: '请求的资源不存在',
  409: '数据已变更，请刷新后重试',
  429: '操作过于频繁，请稍后再试',
  500: '服务暂时不可用，请稍后再试',
  502: '服务连接失败，请稍后再试',
  503: '服务暂时不可用，请稍后再试',
  504: '请求超时，请稍后重试',
};

function failureMessage(text: unknown, status?: number) {
  if (typeof text === 'string' && text.trim()) return text;
  return HTTP_ERRORS[status ?? 0] ?? '请求失败，请稍后重试';
}

function isAxiosError(error: unknown): error is AxiosError<ApiResponse<unknown>> {
  return error instanceof Error && 'isAxiosError' in error && error.isAxiosError === true;
}

export function isNotFound(error: unknown) {
  return isAxiosError(error) && error.response?.status === 404;
}

function errorMessage(error: unknown) {
  if (!isAxiosError(error)) return failureMessage(error instanceof Error ? error.message : undefined);
  if (error.response?.status) return failureMessage(error.response.data?.message, error.response.status);
  if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') return '请求超时，请稍后重试';
  return '网络连接失败，请稍后重试';
}

// 同一个异常可能先经过请求拦截器，再被聊天流程捕获。
const reported = new WeakSet<Error>();

export function showError(error: unknown) {
  if (error instanceof Error) {
    if (reported.has(error) || error.name === 'AbortError' || error.name === 'CanceledError') return;
    reported.add(error);
  }
  message.error(errorMessage(error));
}

export const request: RequestConfig<ApiResponse<unknown>> = {
  timeout: 30_000,
  errorConfig: {
    // Umi 对成功响应中的 success: false 调用此方法，随后交给 errorHandler。
    errorThrower({ message, code }) {
      throw new Error(failureMessage(message, code));
    },
    errorHandler(error, { skipErrorHandler }) {
      if (!skipErrorHandler) showError(error);
    },
  },
};
