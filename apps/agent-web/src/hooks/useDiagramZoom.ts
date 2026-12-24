import { useEffect, useMemo, useRef } from 'react';
import { select } from 'd3-selection';
import { zoom, zoomIdentity, zoomTransform, type D3ZoomEvent } from 'd3-zoom';

type DiagramMode = 'inline' | 'preview';

function createZoom(mode: DiagramMode) {
  return zoom<HTMLDivElement, unknown>()
    .scaleExtent([0.5, 12])
    .duration(window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250)
    .filter((event) => {
      if (event.type !== 'wheel') return !event.button;
      // 聊天中的普通滚动交给消息列表，弹窗里允许直接滚轮缩放。
      if (mode === 'inline' && !event.ctrlKey && !event.metaKey) return false;
      event.preventDefault();
      return true;
    })
    .on('zoom', function ({ transform }: D3ZoomEvent<HTMLDivElement, unknown>) {
      // 把 D3 的左上角坐标换算到居中 SVG 的变换原点。
      const { x, y, k } = transform;
      const dx = x + (this.clientWidth * (k - 1)) / 2;
      const dy = y + (this.clientHeight * (k - 1)) / 2;
      this.style.setProperty('--diagram-transform', `translate(${dx}px, ${dy}px) scale(${k})`);
    });
}

export default function useDiagramZoom(mode: DiagramMode) {
  const frame = useRef<HTMLDivElement>(null);
  const controller = useMemo(() => createZoom(mode), [mode]);
  const getViewport = () => select(frame.current).select<HTMLDivElement>('.diagram-graph');

  useEffect(() => {
    const viewport = getViewport();
    const graph = viewport.node();
    if (!graph) return;

    // Mermaid 关闭内置缩放后仍监听鼠标按下，避免右键触发它的拖动逻辑。
    viewport.call(controller).on('mousedown.diagram', (event) => event.stopPropagation());

    let previousWidth = graph.clientWidth;
    let previousHeight = graph.clientHeight;
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = graph;
      if (!width || !height) return;
      controller.translateExtent([
        [0, 0],
        [width, height],
      ]);
      // 等比例调整平移量，保留当前倍率和视口中心的相对位置。
      const { x, y, k } = zoomTransform(graph);
      if (k !== 1 && previousWidth && previousHeight) {
        const next = zoomIdentity.translate((x * width) / previousWidth, (y * height) / previousHeight).scale(k);
        viewport.call(controller.transform, next);
      }
      previousWidth = width;
      previousHeight = height;
    });
    observer.observe(graph);
    return () => {
      observer.disconnect();
      viewport.on('.zoom .diagram', null);
    };
  }, [controller]);

  return {
    frame,
    zoomIn: () => getViewport().call(controller.scaleBy, 1.25),
    zoomOut: () => getViewport().call(controller.scaleBy, 0.8),
    reset: () => getViewport().call(controller.transform, zoomIdentity),
  };
}
