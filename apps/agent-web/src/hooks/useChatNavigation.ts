import { useEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { useEventListener, useMemoizedFn, useSize } from 'ahooks';
import type { Bubble } from '@ant-design/x';
import type { ChatMessage } from '@/services/chat';

export type MessageListRef = ComponentRef<typeof Bubble.List>;

const READING_OFFSET = 48;
const BOTTOM_TOLERANCE = 1;

export default function useChatNavigation(listRef: RefObject<MessageListRef>, messages: ChatMessage[]) {
  // 已缓存的会话首次挂载时，Bubble.List 还未填充 scrollBoxNativeElement。
  const getList = useMemoizedFn(() => {
    const list = listRef.current;
    return (
      list?.scrollBoxNativeElement ?? list?.nativeElement.querySelector<HTMLDivElement>('.ant-bubble-list-scroll-box')
    );
  });
  const viewportSize = useSize(getList);
  const contentSize = useSize(() => getList()?.lastElementChild);
  const lastKey = messages.at(-1)?.key;
  const questions = useRef<HTMLElement[]>([]);
  const [activeKey, setActiveKey] = useState<string>();
  const [atBottom, setAtBottom] = useState(true);

  const sync = useMemoizedFn(() => {
    const list = getList();
    if (!list) return;

    const { scrollTop, scrollHeight, clientHeight } = list;
    // Bubble.List 开启 autoScroll 时使用倒序滚动，底部为 0，向上为负值。
    const top = scrollHeight - clientHeight + scrollTop;
    const bottom = scrollTop >= -BOTTOM_TOLERANCE;
    setAtBottom(bottom);

    const current = bottom
      ? questions.current.at(-1)
      : questions.current.findLast((item) => item.offsetTop <= top + READING_OFFSET);
    setActiveKey(scrollHeight > clientHeight ? current?.dataset.question : undefined);
  });

  useEffect(() => {
    const list = getList();
    if (!list) return;
    list.tabIndex = 0;
    questions.current = Array.from(list.querySelectorAll<HTMLElement>('[data-question]'));
    sync();
  }, [getList, messages.length, lastKey, sync]);

  useEffect(sync, [viewportSize, contentSize, sync]);
  useEventListener('scroll', sync, { target: getList });
  useEventListener(
    'keydown',
    (event) => {
      if (event.target !== getList() || (event.key !== 'Home' && event.key !== 'End')) return;
      event.preventDefault();
      listRef.current?.scrollTo({ top: event.key === 'Home' ? 'top' : 'bottom', behavior: 'instant' });
    },
    { target: getList },
  );
  // 历史消息里的图片加载后，后续提问的位置也会变化。
  useEventListener('load', sync, { target: getList, capture: true });

  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
  const scrollToQuestion = (key: string) => listRef.current?.scrollTo({ key, block: 'start', behavior });
  const scrollToBottom = () => listRef.current?.scrollTo({ top: 'bottom', behavior });

  return { activeKey, atBottom, scrollToQuestion, scrollToBottom };
}
