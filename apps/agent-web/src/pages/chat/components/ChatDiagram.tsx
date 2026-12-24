import { memo, useState } from 'react';
import { ArrowsAltOutlined, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
import { CodeHighlighter, Mermaid } from '@ant-design/x';
import { useRequest } from 'ahooks';
import { Alert, Button, Modal, Spin } from 'antd';
import mermaid from 'mermaid';
import useDiagramZoom from '@/hooks/useDiagramZoom';
import { DiagramFrame } from '../styled';

const classNames = {
  root: 'diagram-root',
  header: 'diagram-header',
  graph: 'diagram-graph',
  code: 'diagram-code',
};

type DiagramProps = { children: string } & (
  { mode: 'inline'; onPreview: () => void } | { mode: 'preview'; onPreview?: never }
);

function Diagram({ children, mode, onPreview }: DiagramProps) {
  const { frame, zoomIn, zoomOut, reset } = useDiagramZoom(mode);
  const [showCode, setShowCode] = useState(false);
  const controls = (
    <>
      <Button type="text" aria-label="放大" title="放大" icon={<ZoomInOutlined />} onClick={zoomIn} />
      <Button type="text" aria-label="缩小" title="缩小" icon={<ZoomOutOutlined />} onClick={zoomOut} />
      <Button type="text" onClick={reset}>
        重置
      </Button>
      {mode === 'inline' && (
        <Button type="text" aria-label="放大查看" title="放大查看" icon={<ArrowsAltOutlined />} onClick={onPreview} />
      )}
    </>
  );

  return (
    <DiagramFrame ref={frame} data-mode={mode}>
      <Mermaid
        classNames={classNames}
        onRenderTypeChange={(type) => setShowCode(type === 'code')}
        actions={{ enableZoom: false, customActions: showCode ? [] : [{ key: 'view', actionRender: controls }] }}
      >
        {children}
      </Mermaid>
    </DiagramFrame>
  );
}

const ChatDiagram = memo(function ChatDiagram({ children }: { children: string }) {
  const [open, setOpen] = useState(false);
  // Ant Design X 会在内部捕获语法错误。先校验一次，避免出错时只留下空白画布。
  const { data: parsed, loading } = useRequest(() => mermaid.parse(children, { suppressErrors: true }), {
    refreshDeps: [children],
  });

  if (loading) return <Spin size="small" />;
  if (!parsed) {
    return (
      <>
        <Alert type="warning" showIcon title="Mermaid 图表解析失败，已显示源码" />
        <CodeHighlighter lang="mermaid">{children}</CodeHighlighter>
      </>
    );
  }

  return (
    <>
      <Diagram mode="inline" onPreview={() => setOpen(true)}>
        {children}
      </Diagram>
      <Modal
        title="图表预览"
        open={open}
        centered
        destroyOnHidden
        footer={null}
        width="min(92vw, 1440px)"
        styles={{ header: { display: 'none' }, container: { padding: 0, overflow: 'hidden' } }}
        onCancel={() => setOpen(false)}
      >
        <Diagram mode="preview">{children}</Diagram>
      </Modal>
    </>
  );
});

export default ChatDiagram;
