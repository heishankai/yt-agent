import type { RefObject } from 'react';
import { ArrowDownOutlined } from '@ant-design/icons';
import { useChatNavigation, type MessageListRef } from '@/hooks';
import type { ChatMessage } from '@/services/chat';
import { BackToBottom, QuestionNav } from '../styled';

interface ChatNavigationProps {
  listRef: RefObject<MessageListRef>;
  messages: ChatMessage[];
}

// 长目录只在选中项变化时滚动，保证当前提问可见。
function revealQuestion(button: HTMLButtonElement | null) {
  button?.scrollIntoView({ block: 'nearest' });
}

const ChatNavigation = ({ listRef, messages }: ChatNavigationProps) => {
  const questions = messages.filter(({ role }) => role === 'user');
  const { activeKey, atBottom, scrollToQuestion, scrollToBottom } = useChatNavigation(listRef, messages);

  return (
    <>
      {questions.length > 1 && activeKey !== undefined && (
        <QuestionNav aria-label="提问导航">
          {questions.map(({ key, content }) => (
            <button
              key={key}
              type="button"
              ref={key === activeKey ? revealQuestion : undefined}
              aria-label={content}
              aria-current={key === activeKey}
              onClick={() => scrollToQuestion(key)}
            >
              <span>{content}</span>
            </button>
          ))}
        </QuestionNav>
      )}
      {!atBottom && (
        <BackToBottom shape="circle" aria-label="回到最新消息" icon={<ArrowDownOutlined />} onClick={scrollToBottom} />
      )}
    </>
  );
};

export default ChatNavigation;
