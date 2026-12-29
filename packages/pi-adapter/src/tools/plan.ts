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
  description: '替换本轮复杂任务的完整计划，按执行顺序列出步骤，最多一项进行中。',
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
