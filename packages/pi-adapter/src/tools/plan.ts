import { defineTool } from '@earendil-works/pi-coding-agent';
import { PLAN_LIMIT } from '@yt-agent/constants';
import { Type } from 'typebox';

const stepSchema = Type.Object(
  {
    step: Type.String({ minLength: 1, maxLength: PLAN_LIMIT.chars, pattern: '\\S' }),
    status: Type.Enum(['pending', 'in_progress', 'completed'] as const, { type: 'string' }),
  },
  { additionalProperties: false },
);

export const planTool = defineTool({
  name: 'update_plan',
  label: '更新任务计划',
  description:
    '仅在计划或进度变化时提交完整计划，尽量与下一项操作同轮调用。通常列 3 至 6 个简短、可验证的目标，最多一项进行中。确认结果后才标记完成，受阻时保留未完成项。不得包含推理、敏感信息或工具参数，正文无需重复。',
  executionMode: 'sequential',
  parameters: Type.Object(
    {
      plan: Type.Array(stepSchema, { minItems: 1, maxItems: PLAN_LIMIT.steps }),
    },
    { additionalProperties: false },
  ),

  async execute(_, args) {
    const plan = args.plan.map(({ step, status }) => ({ step: step.trim(), status }));
    if (plan.filter(({ status }) => status === 'in_progress').length > 1) {
      throw new Error('最多只能有一个进行中的步骤');
    }
    return { content: [{ type: 'text', text: '计划已更新' }], details: { plan } };
  },
});
