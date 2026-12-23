import type { ReactNode } from 'react';
import { Button, Flex } from 'antd';
import { Prompts, Welcome } from '@ant-design/x';
import { ArrowUpOutlined } from '@ant-design/icons';

interface ChatWelcomeProps {
  // 消息输入框。
  children: ReactNode;

  // 选择快捷操作或推荐问题。
  onSelect: (prompt: string) => void;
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

/**
 * 新聊天欢迎页面，展示快捷操作和推荐问题。
 * @param props 输入框及问题选择回调。
 * @returns 聊天欢迎区域。
 */
export default function ChatWelcome({ children, onSelect }: ChatWelcomeProps) {
  return (
    <Flex
      vertical
      justify="center"
      style={{
        width: '100%',
        maxWidth: 848,
        minHeight: '100%',
        margin: '0 auto',
        padding: '48px 24px',
        boxSizing: 'border-box',
      }}
    >
      {/* 欢迎标题 */}
      <Welcome
        variant="borderless"
        title="YT Agent，我帮你"
        style={{
          alignSelf: 'center',
          marginBottom: 48,
        }}
        styles={{
          title: {
            fontSize: 32,
            fontWeight: 600,
            color: '#333',
          },
        }}
      />

      {/* 快捷操作 */}
      <Flex wrap gap={8} style={{ marginBottom: 16 }}>
        {shortcuts.map(({ label, prompt }) => (
          <Button key={label} shape="round" style={{ background: '#f7f7f7' }} onClick={() => onSelect(prompt)}>
            {label}
          </Button>
        ))}
      </Flex>

      {/* 消息输入框 */}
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
        styles={{
          item: {
            borderRadius: 24,
            padding: '10px 16px',
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.04)',
          },
        }}
        onItemClick={({ data }) => onSelect(data.key)}
      />
    </Flex>
  );
}
