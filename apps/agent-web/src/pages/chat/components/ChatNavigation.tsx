import { useLayoutEffect, useRef } from 'react';
import { useBoolean } from 'ahooks';
import { ArrowDownOutlined } from '@ant-design/icons';
import type { ChatMessage } from '@/services/chat';
import { BackToBottom, Outline } from './ChatMessages.styles';
import { useMessageScroll, type MessageListRef } from './useMessageScroll';

interface ChatNavigationProps {
  // 当前会话的消息滚动容器。
  listRef: MessageListRef;
  // 只为用户的提问生成导航项。
  messages: ChatMessage[];
}

/**
 * 用短横线标记各轮提问，悬停或键盘聚焦时展开目录。
 * @param props 消息列表及其引用。
 * @returns 提问导航和回到最新消息的按钮。
 */
export default function ChatNavigation({ listRef, messages }: ChatNavigationProps) {
  const outline = useRef<HTMLElement>(null);
  const [expanded, { setTrue: expand, setFalse: collapse }] = useBoolean(false);
  const { activeIndex, atBottom, jumpTo } = useMessageScroll(listRef, messages);
  const questions = messages.filter((item) => item.role === 'user');

  // 长对话展开目录时，让当前提问出现在目录中间，不移动正文。
  useLayoutEffect(() => {
    const nav = outline.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (nav && active) nav.scrollTop = active.offsetTop - (nav.clientHeight - active.offsetHeight) / 2;
  }, [activeIndex, expanded]);

  return (
    <>
      {activeIndex >= 0 && questions.length > 1 && (
        <Outline
          ref={outline}
          aria-label="提问导航"
          data-expanded={expanded}
          onMouseEnter={expand}
          onMouseLeave={collapse}
          onFocus={expand}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) collapse();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') collapse();
          }}
        >
          {questions.map(({ key, content }, index) => (
            <button
              type="button"
              key={key}
              aria-label={content}
              aria-current={activeIndex === index}
              onClick={() => {
                collapse();
                jumpTo(key);
              }}
            >
              {expanded && <span>{content}</span>}
            </button>
          ))}
        </Outline>
      )}
      {!atBottom && (
        <BackToBottom aria-label="回到最新消息" shape="circle" icon={<ArrowDownOutlined />} onClick={() => jumpTo()} />
      )}
    </>
  );
}
