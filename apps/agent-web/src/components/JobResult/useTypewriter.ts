import { useEffect, useState } from 'react';

const STEP_MS = 30;
const FINISH_MS = 360;
const SMOOTH_STEPS = 16;
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : undefined;

/**
 * 按用户看到的字符拆分，避免把组合表情或带重音的字母分开显示。
 * @param text 本次收到的正文。
 * @returns 可依次显示的字符。
 */
function characters(text: string): string[] {
  return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);
}

/**
 * 每个任务维护一份未显示的文字。新片段只追加到队尾，不重启已有计时器。
 * @param render 更新页面上的预览正文。
 * @returns 追加、收尾、重置和清理操作。
 */
function createTypewriter(render: (text: string) => void) {
  const pending: string[] = [];
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let visible = '';
  let timer: number | undefined;
  let deadline = 0;
  let onDone: (() => void) | undefined;

  /**
   * 每次至少显示一个字符。积压时增大批量，完成后在剩余时间内匀速收尾。
   */
  function advance() {
    window.clearTimeout(timer);
    timer = undefined;
    const steps = onDone ? Math.max(1, Math.ceil((deadline - performance.now()) / STEP_MS)) : SMOOTH_STEPS;
    const instant = document.hidden || reducedMotion.matches;
    const count = instant ? pending.length : Math.ceil(pending.length / steps);
    if (count) {
      visible += pending.splice(0, count).join('');
      render(visible);
    }
    if (pending.length) {
      timer = window.setTimeout(advance, STEP_MS);
    } else {
      const done = onDone;
      onDone = undefined;
      done?.();
    }
  }

  /**
   * 首段立即显示。跨片段的组合字符与队尾一起重新分段。
   * @param delta 服务端推送的新增正文。
   */
  function append(delta: string) {
    if (!delta) return;
    const tail = pending.pop() ?? '';
    for (const char of characters(tail + delta)) pending.push(char);
    if (timer === undefined) advance();
  }

  /**
   * 只等尚未显示的片段，历史消息或没有预览的任务立即完成。
   * @param done 最后一批显示完毕后刷新聊天记录。
   */
  function finish(done: () => void) {
    if (!pending.length) return done();
    deadline = performance.now() + FINISH_MS;
    onDone = done;
  }

  /**
   * 切换会话或重试时取消旧任务的计时器和完成回调。
   */
  function cancel() {
    window.clearTimeout(timer);
    timer = undefined;
    pending.length = 0;
    visible = '';
    onDone = undefined;
  }

  /**
   * 清除本轮预览，下一轮从空文本开始。
   */
  function reset() {
    cancel();
    render('');
  }

  return { append, finish, reset, cancel, advance, reducedMotion };
}

/**
 * 仅播放当前任务的实时预览，后台标签页和减少动态效果模式直接显示全文。
 * @returns 当前可见正文和控制本轮播放的方法。
 */
export function useTypewriter() {
  const [preview, setPreview] = useState('');
  const [writer] = useState(() => createTypewriter(setPreview));

  useEffect(() => {
    document.addEventListener('visibilitychange', writer.advance);
    writer.reducedMotion.addEventListener('change', writer.advance);
    return () => {
      document.removeEventListener('visibilitychange', writer.advance);
      writer.reducedMotion.removeEventListener('change', writer.advance);
      writer.cancel();
    };
  }, [writer]);

  return { preview, append: writer.append, reset: writer.reset, finishTyping: writer.finish };
}
