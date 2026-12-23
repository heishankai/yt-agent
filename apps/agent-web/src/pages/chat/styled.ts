import styled, { keyframes } from 'styled-components';
import { Button, Flex, Layout } from 'antd';
import { Bubble } from '@ant-design/x';
import { BorderBeam } from '@/components';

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

  .ant-spin-nested-loading,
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

export const SenderFrame = styled(BorderBeam)`
  flex-shrink: 0;
  background: #fff;
  box-shadow: 0 6px 20px #1717380d;
  transition: box-shadow 0.25s;

  .ant-sender {
    border-radius: 24px;
    border-color: #e6e6ef;
    box-shadow: none;
  }

  &:focus-within {
    box-shadow: 0 6px 24px #7862ff1a;

    .ant-sender {
      border-color: #b6a7ff;

      &::after {
        border-width: 1px;
      }
    }
  }
`;

/**
 * 聊天列表
 */
export const MessageList = styled(Bubble.List)`
  position: relative;
  height: 100%;
  padding: 16px max(32px, (100% - 800px) / 2);
  scroll-padding-block: 16px;
  overscroll-behavior-y: none;
  overflow-wrap: anywhere;

  && {
    scrollbar-width: none;
  }

  &::-webkit-scrollbar {
    display: none;
  }
`;

export const MessageArea = styled.section`
  position: relative;
  flex: 1;
  min-height: 0;
`;

const shimmer = keyframes`
  from { mask-position: 100% 0; }
  to { mask-position: 0 0; }
`;

export const ThinkingStatus = styled(Flex)`
  width: fit-content;
  color: #707783;

  @media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
    mask-image: linear-gradient(110deg, #000 35%, #0006 50%, #000 65%);
    mask-size: 240% 100%;
    animation: ${shimmer} 1.8s linear infinite;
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
