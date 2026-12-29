import type { TurnSandbox } from '../sandbox/fc.js';
import { sandboxTools } from '../sandbox/tools.js';
import { planTool } from './plan.js';
import { currentTimeTool } from './current-time.js';

/** 显式白名单，沙箱未配置时不注册任何文件及命令工具。 */
export function sessionTools(sandbox?: TurnSandbox) {
  const customTools = [currentTimeTool, planTool, ...(sandbox ? sandboxTools(sandbox) : [])];
  return { customTools, tools: customTools.map(({ name }) => name) };
}
