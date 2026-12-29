import styled from 'styled-components';
import { Button, Flex, Layout } from 'antd';
import { Bubble, Sender } from '@ant-design/x';

export const HeaderStyled = styled(Layout.Header)`
  display: flex;
  align-items: center;
  height: 56px;
  padding-inline: 24px;
  background: inherit;
  border-bottom: 1px solid #eee;

  h1.ant-typography {
    min-width: 0;
    margin: 0;
    font-size: 18px;
  }
`;

/**
 * 侧边栏样式
 */
export const SiderStyled = styled(Layout.Sider)`
  .ant-layout-sider-children,
  .ant-spin-container {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .ant-menu:not(.ant-menu-inline-collapsed) .ant-menu-item {
    padding-inline: 8px;
  }

  .ant-menu .ant-menu-item-icon {
    font-size: 16px;
  }

  .ant-layout-sider-children > .ant-spin,
  .ant-conversations {
    flex: 1;
    min-height: 0;
  }

  .ant-conversations {
    gap: 2px;
    padding: 0 12px 8px;
    overflow-y: auto;
    overscroll-behavior-y: none;

    .ant-conversations-item {
      height: 36px;
      min-height: 36px;
    }

    .ant-conversations-label {
      color: #414650;
    }
  }

  .ant-menu-item-selected,
  .ant-conversations-item-active {
    background: #e8efff;
    font-weight: 500;
  }
`;

/**
 * 侧栏底部用户信息
 */
export const SiderFooterStyled = styled(Flex)<{ $borderColor: string }>`
  margin-top: auto;
  flex-shrink: 0;
  padding: 12px 16px;
  border-top: 1px solid ${({ $borderColor }) => $borderColor};
`;

/** 新聊天欢迎页 */
export const WelcomeStyled = styled(Flex)`
  width: min(100%, 848px);
  min-height: 100%;
  margin: 0 auto;
  padding: 48px 24px;
  box-sizing: border-box;

  .ant-welcome {
    align-self: center;
    margin-bottom: 48px;
  }

  .ant-welcome-title {
    font-size: 32px;
    font-weight: 600;
    color: #333;
  }
`;

export const ChatInput = styled(Sender)`
  flex-shrink: 0;
  background: #fff;
  transition: box-shadow 0.25s;

  .ant-file-card-list-item .ant-file-card-image {
    width: 112px;
    height: 112px;
    border-radius: 12px;
    overflow: hidden;
  }

  .ant-file-card-image img {
    height: 100%;
    object-fit: cover;
  }

  &.ant-sender.ant-sender-main {
    border-radius: 24px;
    border-color: #e6e6ef;
    box-shadow: 0 6px 20px #1717380d;

    &:focus-within {
      border-color: #b6a7ff;
      box-shadow: 0 6px 24px #7862ff1a;
    }
  }
`;

/**
 * 聊天列表
 */
export const MessageList = styled(Bubble.List)`
  position: relative;
  height: 100%;
  overflow-wrap: anywhere;

  .ant-bubble-list-scroll-box {
    scroll-padding-block: 16px;
    overscroll-behavior-y: none;
    scrollbar-width: none;

    &::-webkit-scrollbar {
      display: none;
    }
  }

  .ant-bubble-list-scroll-content {
    position: relative;
    padding-inline: max(32px, (100% - 800px) / 2);
  }

  .diagram-root,
  .ant-codeHighlighter {
    --light-bg: transparent;
  }

  .ant-codeHighlighter:not(:last-child) {
    margin-bottom: 16px;
  }
`;

export const DiagramFrame = styled.div`
  &:not(:last-child) {
    margin-bottom: 16px;
  }

  .diagram-header {
    flex-wrap: wrap;
  }

  .diagram-root .diagram-graph {
    height: auto;
    min-height: 160px;
    overflow: hidden;
    cursor: grab;
    touch-action: none;

    &:active {
      cursor: grabbing;
    }

    svg {
      max-height: 60dvh;
      transform-origin: center;
      transform: var(--diagram-transform);
    }
  }

  &[data-mode='preview'] {
    height: 88dvh;

    .diagram-header {
      padding-inline-end: 56px;
    }

    .diagram-root {
      height: 100%;
      display: flex;
      flex-direction: column;
    }

    .diagram-graph,
    .diagram-code {
      flex: 1;
      min-height: 0;
    }

    .diagram-graph svg {
      width: 100%;
      height: 100%;
      max-width: none !important;
      max-height: 100%;
    }
  }
`;

export const MessageArea = styled.section`
  position: relative;
  flex: 1;
  min-height: 0;
`;

export const ExecutionToggle = styled(Button)`
  height: auto;
  padding-inline: 0;
  color: inherit;
  white-space: normal;
  text-align: start;
  flex-wrap: wrap;
  row-gap: 0;
`;

export const ThinkingStatus = styled(Flex)`
  .ant-thought-chain-item {
    padding: 0;
  }

  @media (prefers-reduced-motion: reduce), (forced-colors: active) {
    .ant-thought-chain-motion-blink,
    .anticon-spin {
      animation: none;
      background-image: none;
    }
  }
`;

export const QuestionNav = styled.nav`
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  width: 28px;
  max-height: calc(100% - 16px);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }

  &:hover,
  &:has(:focus-visible) {
    width: min(260px, 100% - 8px);
    background: #fff;
    border-radius: 12px;
    box-shadow:
      0 4px 20px #0001,
      0 0 0 1px #0001;

    span {
      display: block;
    }
  }

  button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    height: 28px;
    padding: 0 9px;
    border: 0;
    color: #999;
    background: transparent;
    cursor: pointer;
    outline-offset: -2px;

    &::after {
      content: '';
      flex: 0 0 10px;
      height: 2px;
      border-radius: 2px;
      background: #ddd;
    }

    &:is(:hover, :focus-visible, [aria-current='true']) {
      color: #222;
      &::after {
        background: #666;
        height: 3px;
      }
    }
  }

  span {
    display: none;
    margin-right: 12px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
`;

export const BackToBottom = styled(Button)`
  position: absolute;
  bottom: 8px;
  left: 50%;
  transform: translateX(-50%);
  box-shadow: 0 2px 10px #0002;
`;

export const PlanPanel = styled.section`
  background: #f7f8fa;
  border: 1px solid #eef0f3;
  border-radius: 16px;
  padding: 10px 16px;
  margin-bottom: 8px;

  .ant-think-status-wrapper {
    width: 100%;
  }

  .ant-think-status-text {
    flex: 1;
    min-width: 0;
  }

  button {
    max-width: 100%;
    flex-wrap: nowrap;
    white-space: nowrap;
  }

  .ant-think-content {
    margin-top: 6px;
    padding: 0;
    border: 0;
  }

  [role='list'] {
    position: relative;
    max-height: min(24dvh, 200px);
    overflow: auto;
    overscroll-behavior: contain;
  }
`;
