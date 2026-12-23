import styled from 'styled-components';
import { Button, Flex, Layout, Spin } from 'antd';
import { Bubble } from '@ant-design/x';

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

  .ant-spin-nested-loading {
    flex: 1;
    min-height: 0;
  }
`;

/**
 * 消息列表
 */
export const ConversationsSpinStyled = styled(Spin)`
  .ant-conversations {
    flex: 1;
    min-height: 0;
    padding: 0 12px;
    overflow-y: auto;
    overscroll-behavior-y: none;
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
