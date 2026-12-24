import { currentTimeTool } from './current-time.js';

/** 新增业务工具时，在这里导入并加入注册列表。 */
export const customTools = [currentTimeTool];

/** 仅启用已注册的业务工具，避免默认开放 Pi 的文件和终端操作。 */
export const activeToolNames = customTools.map(({ name }) => name);
