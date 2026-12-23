import type { ReactNode } from 'react';
import { GlobalStyle } from './styles/GlobalStyle';

/**
 * 在应用入口统一加载全局样式。
 * @param container Umi 创建的页面容器。
 * @returns 带全局样式的应用节点。
 */
export function rootContainer(container: ReactNode) {
  return (
    <>
      <GlobalStyle />
      {container}
    </>
  );
}
