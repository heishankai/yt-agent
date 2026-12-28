import { useEffect, useRef, useState } from 'react';
import { Flex, Pagination, Spin } from 'antd';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import type { ViewerProps } from './index';

GlobalWorkerOptions.workerSrc = '/preview/pdf.worker.min.mjs';

export default function Pdf({ buffer, fail }: ViewerProps) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [current, setCurrent] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const task = getDocument({
      data: buffer,
      maxImageSize: 16000000,
      cMapUrl: '/preview/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/preview/standard_fonts/',
      wasmUrl: '/preview/wasm/',
      iccUrl: '/preview/iccs/',
    });
    task.promise.then(setPdf).catch(() => {
      if (!task.destroyed) fail('无法打开 PDF，请下载查看');
    });
    return () => {
      void task.destroy();
    };
  }, [buffer, fail]);

  useEffect(() => {
    const el = canvas.current;
    if (!pdf || !el) return;
    let active = true;
    let task: RenderTask | undefined;
    pdf
      .getPage(current)
      .then((page) => {
        if (!active) return;
        const { width, height } = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(2, 2400 / Math.max(width, height)) });
        el.width = viewport.width;
        el.height = viewport.height;
        task = page.render({ canvas: el, viewport });
        return task.promise.finally(() => page.cleanup());
      })
      .catch(() => {
        if (active) fail('PDF 页面渲染失败，请下载查看');
      });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [pdf, current, fail]);

  if (!pdf) return <Spin />;
  return (
    <Flex vertical gap="small" align="center" style={{ height: '100%' }}>
      <Pagination
        simple
        current={current}
        total={pdf.numPages}
        pageSize={1}
        showSizeChanger={false}
        onChange={setCurrent}
      />
      <Flex vertical style={{ width: '100%', overflow: 'auto' }} key={current}>
        <canvas ref={canvas} style={{ width: '100%', flexShrink: 0 }} />
      </Flex>
    </Flex>
  );
}
