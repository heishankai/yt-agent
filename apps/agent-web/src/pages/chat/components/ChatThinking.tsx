import { ExclamationCircleOutlined, GlobalOutlined, LoadingOutlined } from '@ant-design/icons';
import { Think, ThoughtChain } from '@ant-design/x';
import { theme } from 'antd';
import type { ToolProgress } from '@yt-agent/types';
import { ThinkingStatus } from '../styled';

const toolStatus = {
  running: (label: string) => ({ status: 'loading', title: `正在${label}…`, blink: true }) as const,
  completed: (label: string) => ({ status: 'success', title: `已${label}` }) as const,
  failed: (label: string) => ({ status: 'error', title: `${label}失败` }) as const,
};

/**
 * 将本轮多次联网检索合并为一行，按实际调用状态区分进行中、完成和失败。
 * @param props 已按调用 ID 去重的搜索进度。
 * @returns 搜索状态提示。
 */
const SearchProgress = ({ searches }: { searches: ToolProgress[] }) => {
  const { token } = theme.useToken();
  const running = searches.some(({ status }) => status === 'running');
  const failed = searches.filter(({ status }) => status === 'failed').length;
  const total = searches.length;
  const allFailed = failed === total;
  let title = total === 1 ? '已联网搜索' : `已联网搜索 ${total} 次`;
  if (running) title = '正在联网搜索…';
  else if (allFailed) title = '联网搜索失败';
  else if (failed) title += `，其中 ${failed} 次失败`;

  return (
    <ThoughtChain.Item
      variant="text"
      style={{ color: allFailed ? token.colorErrorText : token.colorTextSecondary, gap: token.marginXS }}
      icon={running ? <LoadingOutlined /> : allFailed ? <ExclamationCircleOutlined /> : <GlobalOutlined />}
      title={title}
    />
  );
};

const ChatThinking = ({ tools = [] }: { tools?: ToolProgress[] }) => {
  const searches = tools.filter(({ label }) => label === '联网搜索');
  const others = tools.filter(({ label }) => label !== '联网搜索');
  const progress = (
    <ThinkingStatus role="status" vertical>
      {!tools.length && <ThoughtChain.Item variant="text" title="正在思考…" blink />}
      {others.map(({ tool_call_id, label, status }) => (
        <ThoughtChain.Item key={tool_call_id} variant="text" {...toolStatus[status](label)} />
      ))}
      {searches.length > 0 && <SearchProgress searches={searches} />}
    </ThinkingStatus>
  );

  if (others.length < 2) return progress;
  return <Think title={`工具调用（${tools.length}）`}>{progress}</Think>;
};

export default ChatThinking;
