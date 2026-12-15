import React, { useState } from 'react';
import { useRequest } from 'ahooks';
import { getJobStatus, retryPromptJob } from '@/services/jobs';

const stateLabels: Record<string, string> = {
  waiting: '排队中',
  delayed: '排队中',
  active: '模型正在回复…',
  completed: '已完成',
};

interface JobResultProps {
  session_id: string;
  job_id: string;
  onCompleted: () => void;
  onSettled: () => void;
}

/**
 * 查询任务状态，完成后通知上层重新加载聊天记录。
 * @param props 会话 ID、任务 ID 和任务完成回调。
 * @returns 任务编号和执行状态。
 */
const JobResult = ({ session_id, job_id, onCompleted, onSettled }: JobResultProps) => {
  const [polling, setPolling] = useState(true);
  const {
    data: job,
    error,
    refresh,
  } = useRequest(
    async () => {
      const res = await getJobStatus(session_id, job_id);
      if (!res.success || !res.data) {
        throw new Error(res.message || '查询任务失败');
      }
      return res.data;
    },
    {
      pollingInterval: polling ? 1000 : 0,
      pollingErrorRetryCount: 0,
      onError(error) {
        const status = (error as { response?: { status?: number } }).response?.status;
        if (status === 404) {
          setPolling(false);
          onSettled();
          onCompleted();
        }
      },
      onSuccess(job) {
        if (job.state === 'completed' || job.state === 'failed') {
          setPolling(false);
        }

        if (job.state === 'completed') {
          onSettled();
          onCompleted();
        }
      },
    },
  );
  const retry = useRequest(() => retryPromptJob(session_id, job_id), {
    manual: true,
    onSuccess() {
      setPolling(true);
      refresh();
    },
  });

  return (
    <section aria-label="模型任务">
      <p>任务 ID：{job_id}</p>

      {error ? (
        <div>
          <p role="alert">查询任务失败：{error.message}</p>
          {polling && (
            <button type="button" onClick={refresh}>
              重新查询
            </button>
          )}
        </div>
      ) : job?.state === 'failed' ? (
        <div>
          <p role="alert">{job.failure_message ?? '本次任务未能完成，请稍后再试。'}</p>
          <button type="button" disabled={retry.loading || polling} onClick={() => retry.run()}>
            重试本次回复
          </button>
          {retry.error && <p role="alert">重试失败：{retry.error.message}</p>}
        </div>
      ) : (
        <p role="status">{job ? (stateLabels[job.state] ?? job.state) : '正在查询任务状态…'}</p>
      )}
    </section>
  );
};

export default JobResult;
