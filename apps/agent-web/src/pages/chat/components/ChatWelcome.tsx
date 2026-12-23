import { ReactNode } from 'react';
import { Welcome, Prompts } from '@ant-design/x';
import { Flex, Button } from 'antd';
import { ArrowUpOutlined } from '@ant-design/icons';

// styled
import { WelcomeStyled } from '../styled';

// type
import type { useChat } from '@/hooks';

interface ChatWelcomeProps {
  chat: ReturnType<typeof useChat>;
  children: ReactNode;
}

// 快捷操作。
const shortcuts = [
  { label: '创建文档', prompt: '帮我创建一份文档，内容是' },
  { label: '分析数据', prompt: '帮我分析以下数据' },
  { label: '代码开发', prompt: '帮我编写一段代码，实现' },
  { label: '知识问答', prompt: '请帮我解答以下问题' },
  { label: '制作 PPT', prompt: '帮我制作一份 PPT 大纲，主题是' },
  { label: '深度研究', prompt: '请帮我深入研究' },
];

// 推荐问题。
const suggestions = [
  '帮我分析本月运输成本',
  '帮我制定一份物流运输方案',
  '如何降低企业的物流成本？',
  '帮我整理一份工作周报',
];

const ChatWelcome = ({ chat, children }: ChatWelcomeProps) => (
  <WelcomeStyled vertical justify="center">
    {/* 欢迎标题 */}
    <Welcome variant="borderless" title="YT Agent，我帮你实现想法" />

    {/* 快捷操作 */}
    <Flex wrap gap={8} style={{ marginBottom: 16 }}>
      {shortcuts?.map(({ label, prompt }) => (
        <Button key={label} shape="round" style={{ background: '#f7f7f7' }} onClick={() => chat.setPrompt(prompt)}>
          {label}
        </Button>
      ))}
    </Flex>

    {/* 输入框 */}
    {children}

    {/* 推荐问题 */}
    <Prompts
      vertical
      style={{ marginTop: 40 }}
      items={suggestions.map((text) => ({
        key: text,
        label: (
          <Flex align="center" gap={12}>
            {text}
            <ArrowUpOutlined rotate={45} />
          </Flex>
        ),
      }))}
      onItemClick={({ data }) => chat.setPrompt(data?.key)}
      styles={{
        item: {
          borderRadius: 24,
          padding: '10px 16px',
          boxShadow: '0 2px 6px rgba(0, 0, 0, 0.04)',
        },
      }}
    />
  </WelcomeStyled>
);

export default ChatWelcome;
