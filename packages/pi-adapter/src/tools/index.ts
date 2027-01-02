import type { TurnSandbox } from '../sandbox/fc.js';
import { sandboxTools } from '../sandbox/tools.js';
import { memoryTool, type TurnMemory } from './memory.js';
import { planTool } from './plan.js';
import { currentTimeTool } from './current-time.js';

/** 显式白名单，沙箱未配置时不注册任何文件及命令工具。 */
export function sessionTools(sandbox?: TurnSandbox, memory?: TurnMemory) {
  const customTools = [
    currentTimeTool,
    planTool,
    ...(memory ? [memoryTool(memory)] : []),
    ...(sandbox ? sandboxTools(sandbox) : []),
  ];
  return { customTools, tools: customTools.map(({ name }) => name) };
}
