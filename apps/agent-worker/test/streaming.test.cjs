const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');

test('Pi 在模型发送第二段之前交出首段，所有片段拼起来等于完整回复', { timeout: 15000 }, async (t) => {
  const { runPromptWithSession } = await import('@yt-agent/pi-adapter');
  const firstReceived = Promise.withResolvers();
  let tailSent = false;
  let authenticated = false;

  // 模型先发首段，再等待调用方确认；超时后放行，让缺少流式回调的实现也能正常结束测试。
  const server = createServer(async (req, res) => {
    authenticated = req.headers.authorization === 'Bearer local-test';
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    function sendChunk(delta, finish_reason = null) {
      const chunk = { choices: [{ index: 0, delta, finish_reason }] };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }

    sendChunk({ role: 'assistant', content: '收到' });
    const timer = setTimeout(firstReceived.resolve, 5000);
    await firstReceived.promise;
    clearTimeout(timer);
    tailSent = true;
    sendChunk({ content: '，按周五到货安排。' }, 'stop');
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  // node --test 单独运行本文件的进程，所有模型请求都发到本地随机端口。
  process.env.BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.API_KEY = 'local-test';
  process.env.MODAL = 'local-test';

  let received = '';
  let receivedBeforeTail = '';
  const result = await runPromptWithSession('周五那天到货', {
    provider: 'qwen',
    onTextDelta(delta) {
      received += delta;
      if (!tailSent) {
        receivedBeforeTail = received;
        if (received === '收到') firstReceived.resolve();
      }
    },
  });

  assert.ok(authenticated, '百炼使用独立的 API_KEY');
  assert.equal(result.text, '收到，按周五到货安排。', '模型应能正常完成整轮回复');
  assert.equal(receivedBeforeTail, '收到', '模型发出第二段前，调用方应已收到第一段正文');
  assert.equal(received, result.text, '增量正文应按顺序组成完整回复');
});
