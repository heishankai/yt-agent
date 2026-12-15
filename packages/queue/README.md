# @yt-agent/queue

定义 yt-agent 的共享队列名称和任务数据类型，供 API 和 Worker 使用。

## 队列

| 常量              | 队列名      | 用途                      |
| ----------------- | ----------- | ------------------------- |
| `AGENT_RUN_QUEUE` | `agent.run` | 提交和消费 Agent 执行任务 |

发送端和 Worker 都从 `@yt-agent/queue` 导入 `AGENT_RUN_QUEUE`。
任务处理逻辑位于 `apps/agent-worker`。
