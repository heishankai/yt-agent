import { createGlobalStyle } from 'styled-components';

/**
 * 页面和弹层共用的原生滚动条。仅在支持悬停的设备上隐藏空闲滑块，保留原有占位。
 */
export const GlobalStyle = createGlobalStyle`
  :root {
    --scroll-thumb: rgb(0 0 0 / 14%);
    --scroll-thumb-hover: rgb(0 0 0 / 24%);
  }

  @media (hover: hover) {
    *:not(:hover) {
      --scroll-thumb: transparent;
    }
  }

  @supports not selector(::-webkit-scrollbar) {
    * {
      scrollbar-width: thin;
      scrollbar-color: var(--scroll-thumb) transparent;
    }
  }

  @supports selector(::-webkit-scrollbar) {
    * {
      &::-webkit-scrollbar {
        width: 10px;
        height: 10px;
      }

      &::-webkit-scrollbar-track,
      &::-webkit-scrollbar-corner {
        background: transparent;
      }

      &::-webkit-scrollbar-thumb {
        border: 2px solid transparent;
        border-radius: 999px;
        background: var(--scroll-thumb) padding-box;
      }

      &::-webkit-scrollbar-thumb:hover {
        background-color: var(--scroll-thumb-hover);
      }
    }
  }
`;
