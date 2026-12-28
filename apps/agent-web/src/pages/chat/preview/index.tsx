import { memo, lazy, Suspense, useEffect, useState } from 'react';
import { Alert, Button, Flex, Image, Result, Spin, Typography } from 'antd';
import { CloseOutlined, DownloadOutlined, EditOutlined } from '@ant-design/icons';
import { ATTACHMENT_LIMIT, ATTACHMENT_TYPES } from '@yt-agent/constants';
import styled from 'styled-components';
import Sheet from './SheetView';
import Office from './OfficeView';

const Pdf = lazy(() => import('./PdfView'));
const Markdown = lazy(() => import('@ant-design/x-markdown').then(({ XMarkdown }) => ({ default: XMarkdown })));

export interface PreviewFile {
  id?: string;
  name: string;
  byte?: number;
  src: string;
}

const Body = styled.section`
  position: relative;
  flex: 1;
  min-height: 0;
  padding: 12px;
  background: #f6f7f9;
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
  pre {
    white-space: pre-wrap;
  }
  iframe {
    width: 100%;
    height: 100%;
    border: 0;
    display: block;
  }
  .ant-spin-spinning {
    display: block;
    margin: 32px auto;
  }
`;

function Picture({ data, mime }: { data: ArrayBuffer; mime: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([data], { type: mime }));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [data, mime]);
  return <Image src={src} width="100%" />;
}

const Content = memo(function Content({ file }: { file: PreviewFile }) {
  const [buffer, setBuffer] = useState<ArrayBuffer>();
  const [error, fail] = useState('');
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const mime = ATTACHMENT_TYPES['.' + ext];
  const sheet = ['csv', 'tsv', 'xlsx'].includes(ext);
  const limit = sheet ? 12 * 1024 * 1024 : mime === 'text/plain' ? ATTACHMENT_LIMIT.textBytes : ATTACHMENT_LIMIT.bytes;
  const unavailable = !mime ? '此格式暂不支持预览' : (file.byte ?? 0) > limit ? '文件较大，请下载查看' : '';

  useEffect(() => {
    if (unavailable) return;
    const controller = new AbortController();
    fetch(file.src + '/preview', { signal: controller.signal, redirect: 'error' })
      .then(async (res) => {
        if (!res.ok || Number(res.headers.get('content-length')) > limit) throw new Error();
        const data = await res.arrayBuffer();
        if (!data.byteLength || data.byteLength > limit) throw new Error();
        setBuffer(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail('文件读取失败，请检查访问权限或稍后重试');
      });
    return () => controller.abort();
  }, [file.src, limit, unavailable]);
  if (error || unavailable) return <Result status="warning" title={error || unavailable} />;
  if (!buffer) return <Spin />;
  const props = { buffer, ext, fail };
  if (sheet) return <Sheet {...props} />;
  if (ext === 'pdf') return <Pdf {...props} />;
  if (ext === 'docx' || ext === 'pptx') return <Office {...props} />;
  if (mime?.startsWith('image/')) return <Picture data={buffer} mime={mime} />;
  const text = new TextDecoder().decode(buffer);
  return ext === 'md' ? (
    <Markdown content={text} escapeRawHtml dompurifyConfig={{ FORBID_TAGS: ['img', 'a'] }} />
  ) : (
    <pre>{text}</pre>
  );
});

export interface ViewerProps {
  buffer: ArrayBuffer;
  ext: string;
  fail: (message: string) => void;
}

export default function FilePreview({
  file,
  onEdit,
  close,
}: {
  file: PreviewFile;
  onEdit: () => void;
  close: () => void;
}) {
  return (
    <Flex vertical style={{ height: '100%' }} role="region" aria-label="文件预览">
      <Flex gap="small" align="center" style={{ padding: 12 }}>
        <Typography.Text strong ellipsis={{ tooltip: file.name }} style={{ flex: 1 }}>
          {file.name}
        </Typography.Text>
        {file.id && (
          <Button icon={<EditOutlined />} onClick={onEdit}>
            继续修改
          </Button>
        )}
        <Button icon={<DownloadOutlined />} href={file.src} referrerPolicy="no-referrer" aria-label="下载原文件" />
        <Button type="text" icon={<CloseOutlined />} onClick={close} aria-label="关闭预览" />
      </Flex>
      <Body>
        <Alert.ErrorBoundary title="预览失败，请下载原文件查看">
          <Suspense fallback={<Spin />}>
            <Content file={file} />
          </Suspense>
        </Alert.ErrorBoundary>
      </Body>
    </Flex>
  );
}
