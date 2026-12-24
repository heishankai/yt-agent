import { Type } from 'typebox';
import { defineTool } from '@earendil-works/pi-coding-agent';

export const currentTimeTool = defineTool({
  name: 'get_current_time',
  label: '查询当前时间',
  description: '获取当前北京时间，适用于询问当前日期或时间的场景。',
  parameters: Type.Object({}),

  async execute() {
    const time = new Date().toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
    });

    return {
      content: [{ type: 'text', text: `北京时间 ${time}` }],
      details: { time },
    };
  },
});
