import { useEffect, useState } from 'react';
import { useMemoizedFn, useRequest } from 'ahooks';
import { getJobStatus, openReplyStream, retryPromptJob } from '@/services/jobs';
import { useTypewriter } from './useTypewriter';

export interface JobResultProps {
  // 本轮提问所属的会话。
  session_id: string;
  // API 提交到 BullMQ 的任务 ID。
  job_id: string;
  // 重新读取聊天记录。
  onCompleted: () => Promise<unknown>;
  // 从待确认列表移除任务。
  onSettled: () => void;
}

type JobView =
  | { mode: 'stream' | 'poll'; state: string }
  | { mode: 'finishing'; state: 'active' }
  | { mode: 'finished'; state: 'completed' | 'unknown' }
  | { mode: 'failed'; message: string };

const initial: JobView = { mode: 'stream', state: '' };
const active: JobView = { mode: 'stream', state: 'active' };

/**
 * 优先订阅实时回复，断线时只查询原任务。两条路径共用完成和重试逻辑。
 * @param props 当前任务及聊天记录刷新回调。
 * @returns 任务状态、临时正文及查询和重试操作。
 */
export function useJobResult({ session_id, job_id, onSettled, onCompleted }: JobResultProps) {
  const [view, setView] = useState<JobView>(initial);
  const { preview, append, reset, finishTyping } = useTypewriter();
  const polling = view.mode === 'poll';

  const finish = useMemoizedFn((state: 'completed' | 'unknown') => {
    // 停止网络查询，等最后一批文字显示完再交给历史记录。
    setView({ mode: 'finishing', state: 'active' });
    finishTyping(() => {
      setView({ mode: 'finished', state });
      onSettled();
      // 获取历史期间保留预览，加载失败由聊天记录区域提供重试。
      void onCompleted().then(reset, reset);
    });
  });

  useEffect(() => {
    if (view.mode !== 'stream') return;
    if (typeof EventSource === 'undefined') {
      setView({ mode: 'poll', state: '' });
      return;
    }

    const source = openReplyStream(session_id, job_id);
    const fallback = () => {
      source.close();
      setView({ mode: 'poll', state: '' });
    };
    source.addEventListener('delta', ({ data }) => {
      const { delta } = JSON.parse(data);
      append(delta);
      setView(active);
    });
    source.addEventListener('reset', reset);
    source.addEventListener('state', ({ data }) => {
      const { state } = JSON.parse(data);
      if (state === 'completed' || state === 'unknown') {
        source.close();
        return finish(state);
      }
      // 失败详情只由任务查询接口提供。
      if (state === 'failed') return fallback();
      setView({ mode: 'stream', state });
    });
    source.onerror = fallback;
    return () => source.close();
  }, [session_id, job_id, view.mode, append, reset, finish]);

  const query = useRequest(
    async () => {
      const res = await getJobStatus(session_id, job_id);
      if (!res.success || !res.data) throw new Error(res.message || '查询任务失败');
      return res.data;
    },
    {
      ready: polling,
      pollingInterval: polling ? 1000 : 0,
      pollingErrorRetryCount: 0,
      onError(error) {
        const status = (error as { response?: { status?: number } }).response?.status;
        if (status === 404) finish('unknown');
      },
      onSuccess({ state, failure_message }) {
        if (state === 'completed' || state === 'unknown') return finish(state);
        if (state === 'failed') {
          reset();
          setView({ mode: 'failed', message: failure_message ?? '本次任务未能完成，请稍后再试。' });
          return;
        }
        setView({ mode: 'poll', state });
      },
    },
  );

  const retry = useRequest(() => retryPromptJob(session_id, job_id), {
    manual: true,
    onSuccess: () => setView(initial),
  });

  return { view, preview, query, retry };
}
