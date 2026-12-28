/**
 * 只根据用户指令和附件标记选择工具。联网与本地任务混合时先检索再处理文件。
 * @param prompt 用户原始问题，不包含附件正文。
 * @param attachments 是否包含新附件。
 * @param history 是否有历史文件可用。
 * @returns 本轮的工具约束与执行提示。
 */
export function routeTools(prompt: string, attachments: boolean, history: boolean) {
  const offline =
    /(?:不需要|不用|不要|禁止|无需|不可|不允许|别|不)\s*(?:联网|上网|搜索|查网)|仅根据附件|do not (?:browse|search)|offline/i.test(
      prompt,
    );
  const live = /联网|上网|官网|实时|近期|最新|查一下|查询|招标公告|web.search|browse|search online/i.test(prompt);
  const time =
    /^(?:请问|请告诉我)?(?:北京|中国)?(?:现在|今天|当前)?(?:几点(?:钟)?了?|几月几[日号]|星期几|什么时间|时间|日期|几号)[呢吗？?。!！\s]*$/.test(
      prompt.trim(),
    );
  const follow =
    history &&
    /上(?:次|一|面)|之前|刚才|原件|原表|刚刚|前面|继续|再按|那[个份张]|这[个份张]|添加.{0,5}列|增加.{0,5}列|改成|改为|重做|追加|previous|last file/i.test(
      prompt,
    );
  const file =
    attachments ||
    follow ||
    /附件|文件|表格|出报表|下载|导出|绘图|生成图|\b(?:csv|xlsx?|tsv|pptx?|pdf|docx?|excel|word|python)\b/i.test(prompt);
  const web = !offline && !time && (live || !file);
  const hints = [];
  if (time) hints.push('使用 get_current_time 查询当前北京时间。');
  if (!web) hints.push('本轮只用本地工具，不调用网页检索。');
  if (web && live) hints.push('先用 web_search 查公开资料，核对出处。没有实际检索时不得声称已查证。');
  if (follow) hints.push('优先按用户指代调用 import_history_file 读取之前的文件，在副本上处理。');
  if (file) hints.push('需要数据计算或交付时使用沙箱实际处理。只有文件交付工具成功才可报告已生成。');
  return { web, time, hint: hints.join('\n') };
}
