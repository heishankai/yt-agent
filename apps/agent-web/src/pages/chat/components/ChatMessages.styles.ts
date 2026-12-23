import { Button } from 'antd';
import { Bubble } from '@ant-design/x';
import styled from 'styled-components';

export const MessageArea = styled.section`
  position: relative;
  flex: 1;
  min-height: 0;
`;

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

export const Outline = styled.nav`
  position: absolute;
  inset-inline-end: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  flex-direction: column;
  width: 28px;
  max-height: calc(100% - 16px);
  padding-block: 8px;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }

  &[data-expanded='true'] {
    width: min(260px, 100% - 8px);
    border-radius: 16px;
    background: #fff;
    box-shadow:
      0 0 0 1px #0000000d,
      0 6px 28px #0000000d;
  }

  button {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex: 0 1 28px;
    min-height: 9px;
    padding: 0 9px;
    border: 0;
    background: transparent;
    color: #888;
    cursor: pointer;
    font-size: 13px;
  }

  &[data-expanded='true'] button {
    flex-shrink: 0;
    padding-inline-start: 16px;
  }

  button::after {
    content: '';
    flex: none;
    width: 8px;
    height: 2px;
    border-radius: 2px;
    background: #dedede;
  }

  button:is(:hover, :focus-visible, [aria-current='true']) {
    color: #191919;

    &::after {
      width: 10px;
      height: 3px;
      background: #707070;
    }
  }

  span {
    flex: 1;
    margin-right: 10px;
    overflow: hidden;
    text-align: start;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
`;

export const BackToBottom = styled(Button)`
  position: absolute;
  bottom: 10px;
  left: 50%;
  transform: translateX(-50%);
  box-shadow: 0 2px 10px #0002;
`;
