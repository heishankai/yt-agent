import { readFile } from 'node:fs/promises';
import { sandboxConfig } from '@yt-agent/config';
import { Sandbox } from 'e2b';

// 手动验收独立模板，不加载 Worker 的离线包，不触发模板预热。
const config = sandboxConfig();
if (!config) throw new Error('请先配置 FC_SANDBOX_API_KEY');
const { api_key, domain } = config;
const [template, count = '1'] = process.argv.slice(2);
if (!/^yt-agent-office-v\d+$/.test(template) || !/^[1-3]$/.test(count)) {
  throw new Error('请指定办公模板名及测试次数（1 至 3）');
}

const script = await readFile(new URL('./verify.py', import.meta.url), 'utf8');
for (let i = 1; i <= Number(count); i++) {
  const start = performance.now();
  const box = await Sandbox.create(template, {
    apiKey: api_key,
    validateApiKey: false,
    domain,
    apiUrl: 'https://api.' + domain,
    debug: false,
    secure: true,
    allowInternetAccess: false,
    network: { allowPublicTraffic: false },
    timeoutMs: 120_000,
    requestTimeoutMs: 60_000,
  });
  try {
    const created = performance.now();
    await box.commands.run('python3 -V');
    const ready = performance.now();
    const { stdout } = await box.commands.run(`python3 - <<'PY'\n${script}\nPY`, { timeoutMs: 60_000 });
    console.log({
      run: i,
      create_ms: Math.round(created - start),
      python_ready_ms: Math.round(ready - start),
      ...JSON.parse(stdout),
      total_ms: Math.round(performance.now() - start),
    });
  } finally {
    await box.kill();
  }
}
