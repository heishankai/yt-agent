import { Think, ThoughtChain } from '@ant-design/x';
import type { ToolProgress } from '@yt-agent/types';
import { ThinkingStatus } from '../styled';

const toolStatus = {
  running: (label: string) => ({ status: 'loading', title: `正在${label}…`, blink: true }) as const,
  completed: (label: string) => ({ status: 'success', title: `已${label}` }) as const,
  failed: (label: string) => ({ status: 'error', title: `${label}失败` }) as const,
};

const ChatThinking = ({ tools = [] }: { tools?: ToolProgress[] }) => {
  const progress = (
    <ThinkingStatus role="status" vertical>
      {!tools.length && <ThoughtChain.Item variant="text" title="正在思考…" blink />}
      {tools.map(({ tool_call_id, label, status }) => (
        <ThoughtChain.Item key={tool_call_id} variant="text" {...toolStatus[status](label)} />
      ))}
    </ThinkingStatus>
  );

  if (tools.length < 2) return progress;
  return <Think title={`工具调用（${tools.length}）`}>{progress}</Think>;
};

export default ChatThinking;
