import type { ReactNode } from 'react';
import { XProvider } from '@ant-design/x';
import xZhCN from '@ant-design/x/locale/zh_CN';
import 'antd/dist/reset.css';
import { GlobalStyle } from './styles/GlobalStyle';
import { theme } from './styles/theme';
import zhCN from 'antd/locale/zh_CN';

export { request } from './utils/request';

const locale = { ...zhCN, ...xZhCN };

/**
 * 在应用入口统一加载全局样式。
 * @param container Umi 创建的页面容器。
 * @returns 带全局样式的应用节点。
 */
export function rootContainer(container: ReactNode) {
  return (
    <XProvider theme={theme} locale={locale}>
      <GlobalStyle />
      {container}
    </XProvider>
  );
}
