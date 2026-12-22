const assert = require('node:assert/strict');
const { test } = require('node:test');
const { apiPort, redisConfig, postgresConfig, modelConfig } = require('../dist');

test('端口使用开发默认值并拒绝无效值，HTTP 允许动态分配', () => {
  assert.equal(apiPort({}), 3000);
  assert.equal(apiPort({ PORT: '0' }), 0);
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
  assert.deepEqual(modelConfig(valid), { baseUrl: valid.BASE_URL, modelId: 'local' });
  for (const key of Object.keys(valid)) {
    assert.throws(() => modelConfig({ ...valid, [key]: ' ' }), new RegExp(key));
  }
  for (const bad of ['relative/path', 'file:///tmp/local']) {
    assert.throws(() => modelConfig({ ...valid, BASE_URL: bad }), /BASE_URL/);
  }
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
