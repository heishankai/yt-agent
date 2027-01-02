const assert = require('node:assert/strict');
const { test } = require('node:test');
const { apiPort, redisConfig, postgresConfig, modelConfig, chatModels } = require('../dist');

test('端口使用开发默认值并拒绝无效值，HTTP 允许动态分配', () => {
  assert.equal(apiPort({}), 3000);
  assert.equal(apiPort({ PORT: '0' }), 0);
  assert.equal(apiPort({ PORT: ' 65535 ' }), 65535);
  assert.throws(() => apiPort({ PORT: '65536' }), /PORT/);
  assert.deepEqual(redisConfig({}), { host: '127.0.0.1', port: 6379 });
  for (const raw of ['0', '65536', '', '1.5', '12x']) {
    assert.throws(() => redisConfig({ REDIS_PORT: raw }), /REDIS_PORT/);
  }
  assert.throws(() => postgresConfig({ POSTGRES_PORT: 'invalid' }), /POSTGRES_PORT/);
});

test('PostgreSQL 独立校验必填项并保留密码原值', () => {
  assert.throws(() => postgresConfig({ POSTGRES_PASSWORD: '  ' }), /POSTGRES_PASSWORD/);
  assert.equal(postgresConfig({ POSTGRES_PASSWORD: ' abc ' }).password, ' abc ');
});

test('模型配置独立校验地址、密钥和模型 ID', () => {
  const valid = { BASE_URL: 'http://127.0.0.1:8080/v1', API_KEY: 'test', MODAL: 'local' };
  assert.deepEqual(modelConfig(valid), {
    baseUrl: valid.BASE_URL,
    modelId: 'local',
    piProvider: 'dashscope',
    web_search: false,
  });
  for (const key of Object.keys(valid)) {
    assert.throws(() => modelConfig({ ...valid, [key]: ' ' }, 'qwen'), new RegExp(key));
  }
  for (const bad of ['relative/path', 'file:///tmp/local']) {
    assert.throws(() => modelConfig({ ...valid, BASE_URL: bad }, 'qwen'), /BASE_URL/);
  }
});

test('千问按百炼模型默认开启搜索，可独立关闭或为兼容代理显式开启', () => {
  const env = {
    BASE_URL: 'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    API_KEY: 'test',
    MODAL: 'qwen3.7-plus',
    OPENAI_WEB_SEARCH: 'false',
  };
  assert.equal(modelConfig(env, 'qwen').web_search, true);
  assert.equal(
    modelConfig({ ...env, BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', MODAL: 'qwen-plus' })
      .web_search,
    true,
  );
  assert.equal(modelConfig({ ...env, QWEN_WEB_SEARCH: 'false' }).web_search, false);
  assert.equal(modelConfig({ ...env, MODAL: 'qwen-max' }).web_search, false);
  assert.equal(modelConfig({ ...env, MODAL: 'qwen4-max-latest' }).web_search, true);
  assert.equal(modelConfig({ ...env, MODAL: 'qwen-plus-latest' }).web_search, false);
  const proxy = { ...env, BASE_URL: 'https://example.org/v1' };
  assert.equal(modelConfig(proxy).web_search, false);
  assert.equal(modelConfig({ ...proxy, QWEN_WEB_SEARCH: 'true' }).web_search, true);
});

test('默认优先 OpenAI，未配置时使用千问，显式选择时保持原模型', () => {
  const env = { OPENAI_API_KEY: 'test', BASE_URL: 'http://localhost/v1', API_KEY: 'test', MODAL: 'local-qwen' };
  assert.equal(modelConfig(env).piProvider, 'openai');
  assert.equal(modelConfig(env, 'qwen').piProvider, 'dashscope');
  assert.equal(modelConfig({ ...env, OPENAI_API_KEY: '' }).piProvider, 'dashscope');
  const invalid = { ...env, OPENAI_BASE_URL: 'invalid' };
  assert.equal(modelConfig(invalid).piProvider, 'dashscope');
  assert.throws(() => modelConfig(invalid, 'openai'), /OPENAI_BASE_URL/);
  assert.throws(() => modelConfig({}), /请配置/);
});

test('默认模型可用时只读取一次配置，跳过后续服务', () => {
  let reads = 0;
  const env = {
    get OPENAI_API_KEY() {
      reads++;
      return 'test';
    },
    get BASE_URL() {
      reads++;
      return 'https://example.org';
    },
  };
  assert.equal(modelConfig(env).piProvider, 'openai');
  assert.equal(reads, 1);
});

test('模型单独配置，选项不返回地址或密钥，缺少 OpenAI 密钥不借用千问凭据', () => {
  const env = { BASE_URL: 'http://localhost/v1', API_KEY: 'local-secret', MODAL: 'local-qwen' };
  assert.deepEqual(chatModels(env), [
    { provider: 'openai', name: 'OpenAI', model_id: '', available: false },
    { provider: 'qwen', name: '千问', model_id: 'local-qwen', available: true },
  ]);
  assert.throws(() => modelConfig(env, 'openai'), /OPENAI_API_KEY/);
  assert.deepEqual(modelConfig({ OPENAI_API_KEY: 'test' }, 'openai'), {
    piProvider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    modelId: 'gpt-6.3-astra',
    web_search: true,
  });
  assert.equal(modelConfig({ OPENAI_API_KEY: 'test', OPENAI_WEB_SEARCH: 'false' }).web_search, false);
});

test('Worker 区分单实例容量和用户限额，拒绝无效并发配置', () => {
  const { workerConfig } = require('../dist');
  assert.deepEqual(workerConfig({}), { db_pool_size: 10, concurrency: 100, max_active_chats_per_user: 5 });
  assert.deepEqual(
    workerConfig({ WORKER_DB_POOL_SIZE: '4', WORKER_CONCURRENCY: '16', MAX_ACTIVE_CHATS_PER_USER: '3' }),
    {
      db_pool_size: 4,
      concurrency: 16,
      max_active_chats_per_user: 3,
    },
  );
  for (const key of ['WORKER_DB_POOL_SIZE', 'WORKER_CONCURRENCY', 'MAX_ACTIVE_CHATS_PER_USER']) {
    for (const value of ['', '0', '-1', '1.2', '2e1', '9007199254740992']) {
      assert.throws(() => workerConfig({ [key]: value }), new RegExp(key));
    }
  }
});

test('FC 仅使用专用凭证，限制域名并校验并发上限', () => {
  const { sandboxConfig } = require('../dist');
  assert.equal(sandboxConfig({ E2B_API_KEY: 'other', FC_SANDBOX_API_KEY: '  ' }), undefined);
  const env = { FC_SANDBOX_API_KEY: 'test' };
  assert.deepEqual(sandboxConfig(env), {
    api_key: 'test',
    domain: 'cn-hangzhou.e2b.fc.aliyuncs.com',
    template: 'code-interpreter-v1',
  });
  assert.deepEqual(sandboxConfig({ ...env, PI_SKILLS_DIR: ' ' }), sandboxConfig(env));
  assert.equal(sandboxConfig({ ...env, PI_SKILLS_DIR: __dirname }).skills_dir, __dirname);
  assert.throws(() => sandboxConfig({ ...env, PI_SKILLS_DIR: '../skills' }), /PI_SKILLS_DIR/);
  assert.throws(() => sandboxConfig({ ...env, FC_SANDBOX_REGION: 'host.example/' }), /REGION/);
  assert.deepEqual(sandboxConfig({ ...env, FC_SANDBOX_CONCURRENCY: '2' }), sandboxConfig(env));
  assert.throws(() => sandboxConfig({ ...env, E2B_SANDBOX_URL: 'http://localhost' }), /SANDBOX_URL/);
});
