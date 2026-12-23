import type { ThemeConfig } from 'antd';

const siderBg = '#f7f7f7';

export const theme: ThemeConfig = {
  components: {
    Layout: {
      // Sider 默认使用深色样式，和显式设置 light 的侧栏保持一致。
      siderBg,
      lightSiderBg: siderBg,
      triggerBg: siderBg,
      lightTriggerBg: siderBg,
      triggerColor: 'rgba(0, 0, 0, 0.88)',
    },
  },
};
