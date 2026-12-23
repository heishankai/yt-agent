import { Layout } from 'antd';
import styled from 'styled-components';

/**
 * 全屏工作台由内部区域独立滚动，离开工作台后恢复页面滚动。
 */
export const WorkspaceLayout = styled(Layout)`
  height: 100dvh;
  overflow: clip;

  html:has(&) {
    overflow: hidden;
    overscroll-behavior-y: none;
  }
`;
