import { useLayoutEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import type { Bubble } from '@ant-design/x';
import type { ChatMessage } from '@/services/chat';

export type MessageListRef = RefObject<ComponentRef<typeof Bubble.List>>;

/**
 * 跟踪阅读位置。发送提问时跟到最新消息，向上翻阅后暂停跟随。
 * @param listRef Ant Design X 消息列表引用。
 * @param messages 当前会话的消息。
 * @returns 当前提问下标、是否位于底部和跳转方法。
 */
export function useMessageScroll(listRef: MessageListRef, messages: ChatMessage[]) {
  const [activeIndex, setActiveIndex] = useState(-1);
  const [atBottom, setAtBottom] = useState(true);
  const followLatest = useRef(true);
  const last = messages.at(-1);

  useLayoutEffect(() => {
    const list = listRef.current?.nativeElement;
    if (!list) return;
    if (last?.role === 'user') followLatest.current = true;

    let offsets: number[] = [];
    let maxScroll = 0;

    // 使用同一轮测量的高度和位置，避免输入框增高被误判为用户向上滚动。
    const syncPosition = () => {
      const bottom = maxScroll - list.scrollTop <= 1;
      followLatest.current = bottom;
      setAtBottom(bottom);
      if (maxScroll <= 0) return setActiveIndex(-1);
      if (bottom) return setActiveIndex(offsets.length - 1);

      const readingLine = list.scrollTop + Math.min(56, list.clientHeight / 4);
      const index = offsets.findLastIndex((top) => top <= readingLine);
      setActiveIndex(Math.max(0, index));
    };

    // 仅在布局变化时测量提问位置，滚动时直接使用缓存。
    const measure = () => {
      maxScroll = list.scrollHeight - list.clientHeight;
      offsets = Array.from(list.querySelectorAll<HTMLElement>('[data-question]'), (item) => item.offsetTop);
      if (followLatest.current) list.scrollTop = maxScroll;
      syncPosition();
    };

    const observer = new ResizeObserver(measure);
    observer.observe(list);
    for (const item of list.children) observer.observe(item);
    list.addEventListener('scroll', syncPosition);
    measure();

    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', syncPosition);
    };
  }, [listRef, messages.length, last?.key, last?.role]);

  /**
   * 跳到指定提问，省略消息 ID 时回到最新消息。
   * @param key 用户消息 ID。
   */
  function jumpTo(key?: string) {
    const list = listRef.current;
    if (!list) return;
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    if (key === undefined) {
      list.scrollTo({ offset: list.nativeElement.scrollHeight, behavior });
    } else {
      list.scrollTo({ key, block: 'start', behavior });
    }
  }

  return { activeIndex, atBottom, jumpTo };
}
