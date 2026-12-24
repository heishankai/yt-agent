import { isValidElement, lazy, Suspense } from 'react';
import { XMarkdown, type ComponentProps } from '@ant-design/x-markdown';
import Latex from '@ant-design/x-markdown/plugins/Latex';
import '@ant-design/x-markdown/themes/light.css';

const CodeHighlighter = lazy(() => import('@ant-design/x/es/code-highlighter'));
const ChatDiagram = lazy(() => import('./ChatDiagram'));
const config = { extensions: Latex() };

const aliases = new Map([
  ['js', 'javascript'],
  ['ts', 'typescript'],
  ['py', 'python'],
  ['sh', 'bash'],
  ['shell', 'bash'],
  ['html', 'markup'],
]);

function Code({ block, children, lang, streamStatus }: ComponentProps) {
  if (!block) return <code>{children}</code>;

  // 围栏闭合后再绘图，避免对半截语法反复解析。
  const source = (
    <pre>
      <code>{children}</code>
    </pre>
  );
  const language = lang?.split(/\s+/)[0].toLowerCase();
  if (!language || typeof children !== 'string' || streamStatus === 'loading') return source;

  return (
    <Suspense fallback={source}>
      {language === 'mermaid' ? (
        <ChatDiagram>{children}</ChatDiagram>
      ) : (
        <CodeHighlighter lang={aliases.get(language) ?? language}>{children}</CodeHighlighter>
      )}
    </Suspense>
  );
}

const components = {
  code: Code,
  // 代码块由 Code 自己提供容器，保留普通 pre 的格式。
  pre: ({ children }: ComponentProps) =>
    isValidElement<ComponentProps>(children) && children.props.block ? children : <pre>{children}</pre>,
};

export default function ChatMarkdown({ content, streaming }: { content: string; streaming: boolean }) {
  const reducedMotion = streaming && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <XMarkdown
      className="x-markdown-light"
      config={config}
      components={components}
      content={content}
      streaming={reducedMotion ? { hasNextChunk: true, incremental: true, incompleteMarkdown: 'complete' } : streaming}
    />
  );
}
