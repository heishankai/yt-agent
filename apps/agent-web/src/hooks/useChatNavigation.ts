import { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { useEventListener, useMemoizedFn, useSize } from 'ahooks';
import type { Bubble } from '@ant-design/x';
import type { ChatMessage } from '@/services/chat';

export type MessageListRef = ComponentRef<typeof Bubble.List>;

const READING_OFFSET = 48;
const BOTTOM_TOLERANCE = 1;

export default function useChatNavigation(listRef: RefObject<MessageListRef>, messages: ChatMessage[]) {
  const getList = () => listRef.current?.nativeElement;
  const viewportSize = useSize(getList);
  const lastMessageSize = useSize(() => getList()?.lastElementChild);
  const lastKey = messages.at(-1)?.key;
  const questions = useRef<HTMLElement[]>([]);
  const [activeKey, setActiveKey] = useState<string>();
  const [atBottom, setAtBottom] = useState(true);

  const sync = useMemoizedFn(() => {
    const list = getList();
    if (!list) return;

    const { scrollTop, scrollHeight, clientHeight } = list;
    const bottom = scrollHeight - clientHeight - scrollTop <= BOTTOM_TOLERANCE;
    setAtBottom(bottom);

    const current = bottom
      ? questions.current.at(-1)
      : questions.current.findLast((item) => item.offsetTop <= scrollTop + READING_OFFSET);
    setActiveKey(scrollHeight > clientHeight ? current?.dataset.question : undefined);
  });

  useEffect(() => {
    const list = listRef.current?.nativeElement;
    if (!list) return;
    questions.current = Array.from(list.querySelectorAll<HTMLElement>('[data-question]'));
    sync();
  }, [listRef, messages.length, lastKey, sync]);

  useEffect(sync, [viewportSize, lastMessageSize, sync]);
  useEventListener('scroll', sync, { target: getList });
  // 历史消息里的图片加载后，后续提问的位置也会变化。
  useEventListener('load', sync, { target: getList, capture: true });

  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
  const scrollToQuestion = (key: string) => listRef.current?.scrollTo({ key, block: 'start', behavior });
  const scrollToBottom = () => listRef.current?.scrollTo({ key: lastKey, block: 'end', behavior });

  return { activeKey, atBottom, scrollToQuestion, scrollToBottom };
}
