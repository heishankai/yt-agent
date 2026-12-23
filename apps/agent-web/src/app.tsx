import type { ReactNode } from 'react';
import { ConfigProvider } from 'antd';
import { GlobalStyle } from './styles/GlobalStyle';
import { theme } from './styles/theme';
import zhCN from 'antd/locale/zh_CN';

export { request } from './utils/request';

/**
 * 在应用入口统一加载全局样式。
 * @param container Umi 创建的页面容器。
 * @returns 带全局样式的应用节点。
 */
export function rootContainer(container: ReactNode) {
  return (
    <ConfigProvider theme={theme} locale={zhCN}>
      <GlobalStyle />
      {container}
    </ConfigProvider>
  );
}
