import { setTimeout as sleep } from 'node:timers/promises';
import { Template } from 'e2b';
import { sandboxConfig } from '@yt-agent/config';

const config = sandboxConfig();
if (!config) throw new Error('请先配置 FC_SANDBOX_API_KEY');
const { api_key, domain } = config;
const options = { apiKey: api_key, validateApiKey: false, domain, apiUrl: 'https://api.' + domain };
const headers = { 'X-API-Key': api_key, 'Content-Type': 'application/json' };
const templateUrl = (id) => `${options.apiUrl}/templates/${encodeURIComponent(id)}`;
const [name, imageOrId, buildId] = process.argv.slice(2);

try {
  if (name === '--watch') {
    if (![imageOrId, buildId].every((id) => id && /^[\w-]+$/.test(id))) {
      throw new Error('用法：--watch <模板 ID> <构建 ID>');
    }
    await watch({ templateId: imageOrId, buildId });
  } else {
    await watch(await create(name, imageOrId));
  }
} catch (error) {
  // eslint-disable-next-line preserve-caught-error -- 原始 SDK 异常可能含仓库凭据，不能随堆栈输出。
  throw new Error(redact(error.message));
}

// 仅首次提交需要仓库凭据。查询中断时不要重新提交或更新同名模板。
async function create(alias, image) {
  if (!/^yt-agent-office-v\d+$/.test(alias)) throw new Error('请指定版本名，例如 yt-agent-office-v3');
  if (!/^ghcr\.io\/[\w-]+\/[\w.-]+:(?!latest$)[\w.-]+$/.test(image)) {
    throw new Error('请指定私有 GHCR 镜像和固定版本标签');
  }
  const { GHCR_USERNAME: username, GHCR_TOKEN: password } = process.env;
  if (!username || !password) throw new Error('缺少本次构建的 GHCR 凭据');
  if (await Template.exists(alias, options)) throw new Error('模板已存在，请使用新版本名');

  const source = Template().fromImage(image, { username, password });
  const build = await Template.buildInBackground(source, alias, { ...options, cpuCount: 2, memoryMB: 4096 });
  console.log(`已提交 ${alias}，恢复查询参数：--watch ${build.templateId} ${build.buildId}`);
  // FC 默认公开模板，创建后立即限制到当前团队。GHCR 包可见性与模板独立。
  const update = await fetch(templateUrl(build.templateId), {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ public: false }),
  });
  if (!update.ok) throw new Error('无法设置私有模板，请检查 FC 模板权限');
  return build;
}

async function watch(build) {
  let logsOffset = 0;
  let retries = 0;
  for (;;) {
    let result;
    try {
      result = await Template.getBuildStatus(build, { ...options, logsOffset });
      retries = 0;
    } catch (error) {
      if ((error instanceof TypeError || error.name === 'TimeoutError') && retries < 3) {
        console.warn('FC 查询中断，正在重试');
        await sleep(1000 * 2 ** retries++);
        continue;
      }
      throw new Error(`FC 状态未知（${error.message}），请恢复查询：--watch ${build.templateId} ${build.buildId}`, {
        cause: error,
      });
    }
    const { status, reason, logEntries } = result;
    logsOffset += logEntries.length;
    for (const entry of logEntries) console.log(redact(entry));
    if (status === 'ready') break;
    if (status !== 'waiting' && status !== 'building') throw new Error('FC 构建失败：' + (reason?.message ?? status));
    await sleep(15000);
  }
  const detail = await fetch(templateUrl(build.templateId), { headers });
  if (!detail.ok || (await detail.json()).public !== false) throw new Error('无法确认 FC 模板为私有，请勿启用');
  console.log(`模板 ${build.templateId} 已就绪且为私有，请先测速验证`);
}

function redact(value) {
  const text = String(value);
  const token = process.env.GHCR_TOKEN;
  return (token ? text.replaceAll(token, '***') : text)
    .replaceAll(api_key, '***')
    .replace(/ghp_\w+/g, '***')
    .replace(/https?:\/\/\S+/g, '[URL]')
    .slice(0, 400);
}
