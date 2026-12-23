import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { theme } from 'antd';
import styled, { keyframes } from 'styled-components';

type Length = number | string;
export type BorderBeamColor = string | readonly { color: string; percent: number }[];

export interface BorderBeamItem {
  color?: BorderBeamColor;
  size?: Length;
  lineWidth?: Length;
  outset?: Length;
}

export interface BorderBeamProps extends BorderBeamItem {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** 按内容宽度包裹按钮、标签等行内元素。 */
  inline?: boolean;
  /** 默认跟随第一个子元素的圆角，需要单独调整流光时再指定。 */
  radius?: Length;
  count?: number;
  /** 逐条配置时优先于 count，未指定的属性沿用外层配置。 */
  items?: readonly BorderBeamItem[];
  /** 单条流光绕行一圈的秒数。 */
  duration?: number;
}

const unit = (value: Length) => (typeof value === 'number' ? `${value}px` : value);

function outerRadius(radius: Length, gap: string) {
  const value = unit(radius);
  const expand = (length: string) => `calc(${length} + ${gap})`;
  // 不对称圆角需按各自的半径外扩，保留椭圆圆角的分隔符。
  return value.includes('(') ? expand(value) : value.replace(/[^\s/]+/g, expand);
}

function beamColors(color: BorderBeamColor) {
  const stops = typeof color === 'string' ? [{ color, percent: 80 }] : [...color].sort((a, b) => a.percent - b.percent);
  // 将色标映射到中间 60%，两端留给淡入淡出。
  const gradient = stops.map(({ color, percent }) => `${color} ${20 + Math.min(100, Math.max(0, percent)) * 0.6}%`);
  return {
    glow: stops[Math.floor(stops.length / 2)]?.color,
    background: `linear-gradient(90deg, transparent, ${gradient.join(', ')}, transparent)`,
  };
}

const orbit = keyframes`
  to { offset-distance: 100%; }
`;

const Frame = styled.div<{ $inline?: boolean }>`
  display: ${({ $inline }) => ($inline ? 'inline-flex' : 'block')};
  position: relative;
`;

// 柔光放在遮罩外层，避免被边框裁掉。
const Glow = styled.div`
  position: absolute;
  z-index: 1;
  border-radius: inherit;
  pointer-events: none;
  filter: drop-shadow(0 0 5px currentColor) drop-shadow(0 0 12px color-mix(in srgb, currentColor 60%, transparent));

  @media (prefers-reduced-motion: reduce), (forced-colors: active) {
    display: none;
  }
`;

const Track = styled.div`
  display: none;
  position: absolute;
  inset: 0;
  border-radius: inherit;
  overflow: hidden;

  @supports (offset-path: border-box) and (mask-composite: exclude) {
    display: block;
    mask:
      linear-gradient(#fff 0 0) content-box,
      linear-gradient(#fff 0 0);
    mask-composite: exclude;
  }
`;

const Beam = styled.span`
  position: absolute;
  top: 0;
  left: 0;
  aspect-ratio: 1;
  max-height: 100%;
  mask-image: linear-gradient(transparent, #000 40% 60%, transparent);
  offset-path: border-box;
  animation: ${orbit} linear infinite;
`;

function useBeamRadius(override?: Length) {
  const ref = useRef<HTMLDivElement>(null);
  const [radius, setRadius] = useState('0px');

  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame || override != null) return;

    // 只观察子组件根节点，输入内容和流光自身的变化无需重新计算。
    const sync = () => {
      observer.disconnect();
      observer.observe(frame, { childList: true });
      const child = frame.firstElementChild;
      if (!child || child.matches(String(Glow))) return setRadius('0px');

      setRadius(getComputedStyle(child).borderRadius);
      observer.observe(child, { attributeFilter: ['class', 'style'] });
    };

    const observer = new MutationObserver(sync);
    sync();
    return () => observer.disconnect();
  }, [override]);

  return { ref, corner: override ?? radius };
}

export default function BorderBeam({
  children,
  className,
  style,
  inline,
  radius,
  color,
  items,
  count = 1,
  duration = 6,
  size = 100,
  lineWidth = 1,
  outset = 0,
}: BorderBeamProps) {
  const { token } = theme.useToken();
  const { ref, corner } = useBeamRadius(radius ?? style?.borderRadius);
  const beams: readonly BorderBeamItem[] = items ?? Array.from({ length: count }, () => ({}));

  return (
    <Frame ref={ref} className={className} $inline={inline} style={{ ...style, borderRadius: corner }}>
      {children}
      {beams.map((item, index) => {
        const palette = item.color ?? color;
        const { glow, background } = beamColors(palette?.length ? palette : token.colorPrimary);
        const offset = item.outset ?? outset;
        const gap = unit(offset);
        const borderRadius = offset ? outerRadius(corner, gap) : undefined;
        return (
          <Glow key={index} aria-hidden style={{ color: glow, inset: `calc(-1 * ${gap})`, borderRadius }}>
            <Track style={{ padding: item.lineWidth ?? lineWidth }}>
              <Beam
                style={{
                  background,
                  width: item.size ?? size,
                  animationDuration: `${duration}s`,
                  animationDelay: `-${(index * duration) / beams.length}s`,
                }}
              />
            </Track>
          </Glow>
        );
      })}
    </Frame>
  );
}
