import { useJobResult, type JobResultProps } from './useJobResult';

const stateLabels: Record<string, string> = {
  waiting: '排队中',
  delayed: '排队中',
  active: '模型正在回复…',
  completed: '已完成',
  unknown: '任务记录已过期，已请求刷新聊天记录',
};

/**
 * 根据任务状态展示进度、重新查询或重试操作。
 * @param props 当前任务的状态和操作。
 * @returns 当前状态对应的提示。
 */
function JobStatus({ view, query, retry }: ReturnType<typeof useJobResult>) {
  if (view.mode === 'failed') {
    return (
      <div>
        <p role="alert">{view.message}</p>
        <button type="button" disabled={retry.loading} onClick={() => retry.run()}>
          重试本次回复
        </button>
        {retry.error && <p role="alert">重试失败：{retry.error.message}</p>}
      </div>
    );
  }

  if (view.mode === 'poll' && query.error) {
    return (
      <div>
        <p role="alert">查询任务失败：{query.error.message}</p>
        <button type="button" onClick={query.refresh}>
          重新查询
        </button>
      </div>
    );
  }

  const pending = view.mode === 'poll' ? '正在查询任务状态…' : '正在连接…';
  return <p role="status">{view.state ? (stateLabels[view.state] ?? view.state) : pending}</p>;
}

/**
 * 显示本轮预览，任务完成后由聊天记录展示最终回复。
 * @param props 当前会话、任务 ID 和完成回调。
 * @returns 临时正文和任务状态。
 */
export default function JobResult(props: JobResultProps) {
  const result = useJobResult(props);

  return (
    <section aria-label="模型任务">
      {result.preview && (
        <>
          <strong>助手</strong>
          <p aria-label="助手回复预览" className="reply-preview">
            {result.preview}
          </p>
        </>
      )}
      <small>任务 ID：{props.job_id}</small>
      <JobStatus {...result} />
    </section>
  );
}
