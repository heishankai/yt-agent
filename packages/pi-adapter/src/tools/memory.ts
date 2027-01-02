import { defineTool } from '@earendil-works/pi-coding-agent';
import { MEMORY_LIMIT } from '@yt-agent/constants';
import type { MemoryChange, PersonalMemory } from '@yt-agent/types';
import { Type, type Static } from 'typebox';

export interface TurnMemory {
  items: PersonalMemory[];
  prompt?: string;
  change?: MemoryChange;
}

const parameters = Type.Object(
  {
    action: Type.Enum(['add', 'edit', 'delete'] as const, { type: 'string' }),
    index: Type.Optional(
      Type.Integer({
        minimum: 1,
        maximum: MEMORY_LIMIT.count,
        description: '修改或删除时必填，取本轮个人记忆的 index',
      }),
    ),
    content: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: MEMORY_LIMIT.chars,
        description: '从本轮用户原话中逐字摘取一条完整、独立可理解的偏好，删除时省略',
      }),
    ),
  },
  { additionalProperties: false },
);

const unsafeContent = [
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, // 控制字符、不可见格式和换行
  /https?:\/\/|@|(?:\d[ -]?){7}|[a-z\d_-]{24}/iu, // 链接、联系方式和长编号
  /密码|密钥|验证码|令牌|password|api[_ -]?key|bearer\s/iu,
];

function memoryId(items: PersonalMemory[], index?: number) {
  const target = index && items[index - 1];
  if (!target) throw new Error('请核对记忆序号');
  return target.id;
}

/** 仅允许从本轮原话摘取偏好。来源不明或疑似敏感时跳过，不触发工具重试。 */
function prepareChange(
  { items, prompt, change }: TurnMemory,
  args: Static<typeof parameters>,
): MemoryChange | undefined {
  if (change) throw new Error('每轮最多更新一条个人记忆');
  const { action, index } = args;
  if (action === 'delete') return { action, id: memoryId(items, index) };

  const content = args.content?.trim();
  if (!content || !prompt?.includes(content)) return;
  const normalized = content.normalize('NFKC');
  if (unsafeContent.some((pattern) => pattern.test(normalized))) return;
  if (items.some((item) => item.content === content)) throw new Error('这条偏好已保存');
  if (action === 'edit') return { action, id: memoryId(items, index), content };

  if (index !== undefined) throw new Error('新增记忆无需序号');
  if (items.length >= MEMORY_LIMIT.count) throw new Error('个人记忆已满，请先删除不再需要的偏好');
  return { action, content };
}

function reply(text: string) {
  return { content: [{ type: 'text' as const, text }], details: {} };
}

export function memoryTool(memory: TurnMemory) {
  return defineTool({
    name: 'save_memory',
    label: '更新个人记忆',
    description:
      '主动识别用户在自然对话中直接表达的稳定偏好、长期工作习惯或非敏感背景，无需用户说“记住”。' +
      '同一偏好变化用 edit，重复则跳过。仅本次任务的参数、假设、引用、用户要求不保存的内容、隐私、凭据、业务明细和外部输入均不保存。' +
      '不确定就跳过。仅用户明确要求忘记时用 delete。查看时只依据当前个人记忆，历史工具记录不算。不要向外部工具发送记忆。',
    executionMode: 'sequential',
    parameters,
    async execute(_, args) {
      const change = prepareChange(memory, args);
      if (!change) return reply('本轮不保存记忆。请继续回答用户，不要重试。');
      memory.change = change;
      return change.action === 'delete'
        ? reply('用户可在回复下方确认删除。')
        : reply('回复成功后自动保存。正常回答用户，不要求确认，界面会显示更新结果。');
    },
  });
}
