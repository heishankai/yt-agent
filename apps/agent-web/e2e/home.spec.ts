import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './fixtures';

const base = '**/yt-agent/api/sessions';
const path = base + '/s1';
const job = path + '/runs/42';
const chat = { session_id: 's1', title: '配送进度' };
const user = { id: 'm1', role: 'user', content: '什么时候到？' };
const reply = { id: 'm2', role: 'assistant', content: '预计**周五**到货。' };
const ok = (data: unknown) => ({ json: { success: true, data } });
const failed = { json: { success: false, message: '请稍后重试' } };
const stream = (body: string) => ({ contentType: 'text/event-stream', body });
const completed = stream('event: state\ndata: {"state":"completed"}\n\n');

/**
 * 从侧栏打开已有会话，等历史消息加载完成。
 * @param page 当前浏览器页面。
 */
async function openChat(page: Page) {
  await page.goto('/');
  await page.getByText(chat.title, { exact: true }).click();
  await expect(page.getByLabel('聊天记录')).toHaveAttribute('aria-busy', 'false');
}

test.beforeEach(async ({ page }) => {
  await page.route(base + '/chats', (route) => route.fulfill(ok([chat])));
  await page.route(path + '/attachments', (route) =>
    route.fulfill(
      ok(
        route
          .request()
          .postDataJSON()
          .files.map((_: unknown, i: number) => ({ id: 'file-' + i, url: '/direct/' + i, headers: {} })),
      ),
    ),
  );
  await page.route('**/direct/*', (route) => route.fulfill({ status: 200 }));
  await page.route(path + '/messages', (route) => route.fulfill(ok([])));
  await page.route(path + '/runs', (route) => route.fulfill(ok({ job_id: '42' })));
  await page.route(job + '/stream', (route) => route.fulfill(completed));
});

test('富文本模块加载失败时保留原文和输入框', async ({ page }) => {
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, reply])));
  await page.goto('/');
  const conversation = page.getByLabel('最近聊天').getByText(chat.title);
  await expect(conversation).toBeVisible();
  await page.route('**/*.async.js', (route) => route.abort());
  await conversation.click();
  await expect(page.getByLabel('聊天记录').getByRole('alert')).toContainText(reply.content);
  await expect(page.getByRole('textbox')).toBeEditable();
});

test('公式按数学格式显示，普通金额仍保留原文', async ({ page }) => {
  const content = '运费 $C = a \\times b$。\n\n单价 $12，总价 $36。';
  await page.route(path + '/messages', (route) => route.fulfill(ok([{ ...reply, content }])));
  await openChat(page);
  const history = page.getByLabel('聊天记录');
  await expect(history.locator('.katex')).toHaveCount(1);
  await expect(history).toContainText('单价 $12，总价 $36。');
});

test('历史回复展示 Mermaid 图表和代码高亮，用户消息保留原文', async ({ page }) => {
  const graph = '```mermaid\nflowchart LR\n  A[揽收] --> B[签收]\n```';
  const content = '使用 `price` 计算费用。\n\n```ts\nconst price = 42;\n```\n\n' + graph;
  await page.route(path + '/messages', (route) =>
    route.fulfill(
      ok([
        { ...user, content: graph },
        { ...reply, content },
      ]),
    ),
  );
  await openChat(page);
  const history = page.getByLabel('聊天记录');
  await expect(history.locator('[data-question]')).toHaveText(graph);
  await expect(history.locator('p code')).toHaveText('price');
  await expect(history.locator('pre code span').getByText('const', { exact: true }).first()).toBeVisible();
  await expect(history.locator('.diagram-graph svg')).toContainText('签收');
  await history.getByText('代码', { exact: true }).click();
  await expect(history.locator('.diagram-code')).toContainText('flowchart LR');
});

test('Mermaid 语法错误时显示提示和源码，同一条回复里的其他图表照常渲染', async ({ page }) => {
  const invalid = 'flowchart LR\nA[未闭合 --> B';
  const content = ['```mermaid', invalid, '```', '', '```mermaid', 'flowchart LR', 'A --> B[签收]', '```'].join('\n');
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, { ...reply, content }])));
  await openChat(page);
  const history = page.getByLabel('聊天记录');
  await expect(history.getByRole('alert')).toContainText('图表解析失败');
  await expect(history.locator('pre code')).toContainText(invalid);
  await expect(history.locator('.diagram-graph svg')).toContainText('签收');
  await expect(history.getByRole('button', { name: '放大查看' })).toHaveCount(1);
});

test('右键不干扰图表缩放，窗口变化后保留倍率和相对位置', async ({ page }) => {
  const content = '```mermaid\nflowchart LR\nA --> B\n```';
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, { ...reply, content }])));
  await openChat(page);
  await page.getByRole('button', { name: '放大查看' }).click();
  const dialog = page.getByRole('dialog', { name: '图表预览' });
  const svg = dialog.locator('.diagram-graph svg');
  await expect(svg).toBeVisible();
  await expect(dialog).not.toHaveClass(/ant-zoom/);
  const scale = () => svg.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
  const offset = () =>
    svg.evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      const frame = el.parentElement!.getBoundingClientRect();
      return (bounds.left + bounds.width / 2 - frame.left) / frame.width - 0.5;
    });
  const zoomIn = dialog.getByRole('button', { name: '放大', exact: true });
  await zoomIn.click();
  await svg.click({ button: 'right' });
  await expect.poll(scale).toBeCloseTo(1.25);
  await zoomIn.click();
  await expect.poll(scale).toBeCloseTo(1.5625);
  await svg.hover();
  await page.mouse.down();
  await page.mouse.move(720, 360, { steps: 5 });
  await page.mouse.up();
  const before = await offset();
  expect(before).toBeGreaterThan(0);
  await page.setViewportSize({ width: 960, height: 640 });
  await expect.poll(offset).toBeCloseTo(before);
  await expect.poll(scale).toBeCloseTo(1.5625);
  await dialog.getByText('代码', { exact: true }).click();
  await expect(dialog.locator('.diagram-code')).toContainText('flowchart LR');
  await expect(zoomIn).toBeHidden();
  await dialog.getByText('图片', { exact: true }).click();
  await expect(svg).toBeVisible();
  await expect.poll(scale).toBeCloseTo(1.5625);
  await expect.poll(offset).toBeCloseTo(before);
  await dialog.getByRole('button', { name: '重置' }).click();
  await expect.poll(scale).toBe(1);
  await expect.poll(offset).toBeCloseTo(0);
});

test('长时序图可在页内弹窗缩放和重置，关闭后保留聊天阅读位置', async ({ page }) => {
  const steps = Array.from({ length: 32 }, (_, i) => `    API->>Worker: 传输第 ${i + 1} 段任务进度`);
  const content = ['```mermaid', 'sequenceDiagram', ...steps, '```'].join('\n');
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, { ...reply, content }])));
  await openChat(page);
  const history = page.locator('.ant-bubble-list-scroll-box');
  const graph = history.locator('.diagram-graph');
  const inlineHeight = () => graph.locator('svg').evaluate((el) => el.getBoundingClientRect().height);
  await expect(graph.locator('svg')).toBeVisible();
  await expect.poll(inlineHeight).toBeLessThan(await graph.evaluate((el) => el.clientHeight));
  const initial = await inlineHeight();
  await graph.hover();
  await page.mouse.wheel(0, -150);
  await expect.poll(() => history.evaluate((el) => el.scrollTop)).toBeLessThan(0);
  expect(await inlineHeight()).toBeCloseTo(initial);

  const preview = page.getByRole('button', { name: '放大查看' });
  await preview.click();
  const position = await history.evaluate((el) => el.scrollTop);
  const dialog = page.getByRole('dialog', { name: '图表预览' });
  const svg = dialog.locator('.diagram-graph svg');
  const height = () => svg.evaluate((el) => el.getBoundingClientRect().height);
  await expect(svg).toBeVisible();
  expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
  // 等弹窗入场动画结束，再记录图表的初始尺寸。
  await expect(dialog).not.toHaveClass(/ant-zoom/);
  await expect.poll(height).toBeGreaterThan(initial);
  const fit = await height();
  await dialog.getByRole('button', { name: '放大' }).click();
  await expect.poll(height).toBeGreaterThan(fit);
  await dialog.getByRole('button', { name: '缩小' }).click();
  await expect.poll(height).toBeCloseTo(fit);

  // 模拟 Chrome 触控板连续捏合，检查每一步均生效且指针下的内容不跳动。
  const result = await svg.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const clientX = Math.round(rect.left + rect.width / 2);
    const clientY = Math.round(rect.top + rect.height / 3);
    const anchor = (clientY - rect.top) / rect.height;
    const pinch = () => {
      el.dispatchEvent(
        new WheelEvent('wheel', { ctrlKey: true, deltaY: -1, clientX, clientY, bubbles: true, cancelable: true }),
      );
      return el.getBoundingClientRect();
    };
    const first = pinch();
    const second = pinch();
    return { first: first.height, second: second.height, drift: second.top + anchor * second.height - clientY };
  });
  expect(result.first).toBeGreaterThan(fit);
  expect(result.first).toBeLessThan(fit * 1.05);
  expect(result.second).toBeGreaterThan(result.first);
  expect(Math.abs(result.drift)).toBeLessThan(1);
  await dialog.getByRole('button', { name: '重置' }).click();
  await expect.poll(height).toBeCloseTo(fit);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(await inlineHeight()).toBeCloseTo(initial);
  expect(await history.evaluate((el) => el.scrollTop)).toBe(position);
});

test('输入框切换模型，只影响当前聊天，刷新后沿用选择', async ({ page }) => {
  const prompts: unknown[] = [];
  await page.route(path + '/runs', (route) => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill(ok({ job_id: '42' }));
  });
  await openChat(page);
  const qwen = page.getByRole('button', { name: /千问/ });
  const openai = page.getByRole('button', { name: /OpenAI/ });
  await openai.click();
  await page.getByRole('menuitem', { name: /千问/ }).click();
  await expect(qwen).toBeVisible();
  await page.getByRole('textbox').fill(user.content);
  await page.getByRole('textbox').press('Enter');
  await expect.poll(() => prompts).toEqual([{ prompt: user.content, provider: 'qwen' }]);
  await expect(qwen).toBeEnabled();
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(openai).toBeVisible();
  await page.reload();
  await page.getByLabel('最近聊天').getByText(chat.title).click();
  await qwen.click();
  await page.getByRole('menuitem', { name: /OpenAI/ }).click();
  await expect(openai).toBeVisible();
});

test('首条消息沿用草稿选中的模型，下一次新聊天恢复默认模型', async ({ page }) => {
  await page.route(base, (route) => route.fulfill(ok({ id: chat.session_id })));
  await page.goto('/');
  const openai = page.getByRole('button', { name: /OpenAI/ });
  await openai.click();
  await page.getByRole('menuitem', { name: /千问/ }).click();
  const submitted = page.waitForRequest(path + '/runs');
  await page.getByRole('textbox').fill(user.content);
  await page.getByRole('textbox').press('Enter');
  expect((await submitted).postDataJSON().provider).toBe('qwen');
  await expect(page.getByRole('button', { name: /千问/ })).toBeEnabled();
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(openai).toBeVisible();
});

test('缺少密钥的模型显示未配置，不能切换', async ({ page }) => {
  await page.route(base + '/models', (route) =>
    route.fulfill(
      ok([
        { provider: 'openai', name: 'OpenAI', model_id: '', available: false },
        { provider: 'qwen', name: '千问', model_id: 'qwen-plus', available: true },
      ]),
    ),
  );
  await page.goto('/');
  await page.getByRole('button', { name: /千问/ }).click();
  const item = page.getByRole('menuitem', { name: /OpenAI/ });
  await expect(item).toContainText('未配置');
  await expect(item).toBeDisabled();
});

test('首页可折叠侧栏，选择快捷操作只填写草稿', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText(chat.title)).toBeVisible();
  const sidebar = page.getByRole('complementary');
  await expect(page.locator('header')).toHaveCount(0);
  await sidebar.getByRole('button', { name: '收起侧边栏', expanded: true }).click();
  await expect(page.getByText(chat.title)).toBeHidden();
  const expand = sidebar.getByRole('button', { name: '展开侧边栏', expanded: false });
  await expect(expand).toBeInViewport({ ratio: 1 });
  await expand.press('Enter');
  await expect(page.getByText(chat.title)).toBeVisible();
  await page.getByRole('button', { name: '分析数据' }).click();
  await expect(page.getByRole('textbox')).toHaveValue('帮我分析以下数据');
});

test('新聊天创建期间立即显示思考提示，创建失败后恢复草稿', async ({ page }) => {
  const pending = Promise.withResolvers<void>();
  await page.route(base, async (route) => {
    await pending.promise;
    await route.fulfill(failed);
  });
  await page.goto('/');
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  const history = page.getByLabel('聊天记录');
  await expect(history.getByText(user.content)).toBeVisible();
  await expect(history.getByRole('status')).toHaveText('正在思考…');
  pending.resolve();
  await expect(history).toHaveCount(0);
  await expect(input).toHaveValue(user.content);
});

test('首条提问创建聊天，完成后展示 Markdown，刷新后可从侧栏继续聊天', async ({ page }) => {
  const calls: unknown[] = [];
  let finished = false;
  await page.route(base + '/chats', (route) => route.fulfill(ok(calls.length ? [chat] : [])));
  await page.route(base, (route) => {
    calls.push('create');
    return route.fulfill(ok({ id: chat.session_id }));
  });
  await page.route(path + '/runs', (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill(ok({ job_id: '42' }));
  });
  await page.route(job + '/stream', (route) => {
    finished = true;
    return route.fulfill(completed);
  });
  await page.route(path + '/messages', (route) => route.fulfill(ok(finished ? [user, reply] : [])));
  await page.goto('/');
  await expect(page.getByText('暂无聊天记录')).toBeVisible();
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByLabel('最近聊天').getByText(chat.title)).toBeVisible();
  await expect(page.locator('header h1')).toHaveText(chat.title);
  const answer = page.getByLabel('聊天记录').locator('strong');
  await expect(answer).toHaveText('周五');
  await page.reload();
  await page.getByText(chat.title).click();
  await expect(answer).toHaveText('周五');
  await expect(page.getByText(user.content)).toHaveCount(1);
  expect(calls).toEqual(['create', { prompt: user.content, provider: 'openai' }]);
});

test('顶栏随会话切换，收起侧栏保留标题，新聊天隐藏标题', async ({ page }) => {
  const other = { session_id: 's2', title: '各地区物流运输费用与配送时效对比报告' };
  await page.setViewportSize({ width: 600, height: 700 });
  await page.route(base + '/chats', (route) => route.fulfill(ok([chat, other])));
  await page.route(base + '/s2/messages', (route) => route.fulfill(ok([user, reply])));
  await page.goto('/');
  await expect(page.locator('header')).toHaveCount(0);
  await page.getByLabel('最近聊天').getByText(chat.title).click();
  const title = page.locator('header h1');
  await expect(title).toHaveText(chat.title);
  await page.getByLabel('最近聊天').getByText(other.title).click();
  await expect(title).toHaveText(other.title);
  await expect(title).toHaveAttribute('title', other.title);
  await expect(title).toHaveCSS('text-overflow', 'ellipsis');
  await page.getByRole('button', { name: '收起侧边栏' }).click();
  await expect(title).toBeVisible();
  await page.getByRole('button', { name: '展开侧边栏' }).click();
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(page.locator('header')).toHaveCount(0);
});

test('输入法确认和换行不提交，提交失败后保留草稿供再次发送', async ({ page }) => {
  const bodies: unknown[] = [];
  await page.route(path + '/runs', (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill(bodies.length === 1 ? failed : ok({ job_id: '42' }));
  });
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill('你好');
  await input.dispatchEvent('compositionstart');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await input.dispatchEvent('compositionend');
  await input.press('Shift+Enter');
  await input.pressSequentially('123');
  await expect(input).toHaveValue('你好\n123');
  expect(bodies).toHaveLength(0);
  await input.press('Enter');
  await expect(page.locator('.ant-message-error')).toHaveText(['请稍后重试']);
  await expect(input).toHaveValue('你好\n123');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(input).toHaveValue('');
  await expect
    .poll(() => bodies)
    .toEqual([
      { prompt: '你好\n123', provider: 'openai' },
      { prompt: '你好\n123', provider: 'openai' },
    ]);
});

test('切换已有聊天和新聊天时分别保留输入草稿', async ({ page }) => {
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill('采购数量是多少？');
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(input).toHaveValue('');
  await input.fill('预计几点送到？');
  await page.getByText(chat.title).click();
  await expect(input).toHaveValue('采购数量是多少？');
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(input).toHaveValue('预计几点送到？');
});

test('多选附件后切换会话保留草稿，移除单个文件后其余文件随文字一起发送', async ({ page }) => {
  const posts: unknown[] = [];
  const uploads: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST') posts.push(req.postDataJSON());
    if (req.method() === 'PUT') uploads.push(req.postDataBuffer()!.toString());
  });
  await openChat(page);
  const input = page.getByRole('textbox');
  const send = page.getByRole('button', { name: '发送', exact: true });
  await input.fill('分析运费');
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '添加附件' }).click();
  const chooser = await picker;
  await chooser.setFiles(
    ['运费.csv', '备注.txt'].map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('test') })),
  );
  const cards = page.locator('.ant-file-card-list-item');
  await expect(cards).toHaveCount(2);
  await expect(send).toBeEnabled();
  await expect(page.locator('.ant-attachment-list-upload-btn')).toBeHidden();
  await expect(page.locator('.ant-sender-header')).toHaveCSS('border-bottom-width', '0px');
  await page.getByText('新建聊天', { exact: true }).click();
  await expect(cards).toHaveCount(0);
  await page.getByText(chat.title).click();
  await expect(cards).toHaveCount(2);
  await expect(input).toHaveValue('分析运费');
  const card = cards.filter({ hasText: '备注' });
  await card.hover();
  await card.locator('.ant-file-card-list-remove').click();
  await expect(card).toBeHidden();
  expect(posts).toEqual([]);
  expect(uploads).toEqual([]);
  await page.route(path + '/messages', (route) =>
    route.fulfill(
      ok([
        { ...user, content: '分析运费', attachments: [{ name: '运费.csv', mime_type: 'text/csv', size: 4 }] },
        reply,
      ]),
    ),
  );
  await send.click();
  await expect
    .poll(() => posts)
    .toEqual([
      { files: [{ name: '运费.csv', size: 4 }] },
      { prompt: '分析运费', provider: 'openai', attachments: ['file-0'] },
    ]);
  expect(uploads).toEqual(['test']);
  await expect(page.getByLabel('聊天记录')).toContainText('运费');
  await expect(input).toHaveValue('');
  await expect(page.locator('.ant-sender-header')).toBeHidden();
});

for (const mode of ['失败', '取消']) {
  test(`直传${mode}保留草稿，不提交任务`, async ({ page }) => {
    await openChat(page);
    let submitted = false;
    await page.route(path + '/runs', (route) => {
      submitted = true;
      return route.fulfill(failed);
    });
    await page.route('**/direct/*', async (route) => {
      if (mode === '取消') await page.getByRole('button', { name: '停止回复' }).click();
      await route.fulfill({ status: 503 });
    });
    const input = page.getByRole('textbox');
    await input.fill('分析运费');
    const picker = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '添加附件' }).click();
    await (await picker).setFiles({ name: '运费.csv', mimeType: 'text/plain', buffer: Buffer.from('test') });
    await expect(page.locator('.ant-file-card-list-item')).toHaveCount(1);
    await input.press('Enter');
    if (mode === '失败') await expect(page.getByText('运费.csv 上传失败，请重试')).toBeVisible();
    await expect(input).toHaveValue('分析运费');
    await expect(page.locator('.ant-sender .ant-file-card-list-item')).toHaveCount(1);
    expect(submitted).toBe(false);
  });
}
test('允许超过 5 MB 的截图，追加超限文件只提示对应限制并保留原图', async ({ page }) => {
  await openChat(page);
  const input = page.getByRole('textbox');
  const paste = (name: string, size: number) =>
    input.evaluate(
      async (target, { name, size }) => {
        const clipboardData = new DataTransfer();
        const image = name.endsWith('.png');
        const parts: BlobPart[] = [new Uint8Array(size)];
        if (image) {
          const canvas = document.createElement('canvas');
          parts.unshift(await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!))));
        }
        clipboardData.items.add(new File(parts, name, { type: image ? 'image/png' : 'text/plain' }));
        target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
      },
      { name, size },
    );

  await paste('截图.png', 6 * 1024 * 1024);
  const preview = page.getByAltText('截图.png');
  await expect(preview).toBeVisible();
  await paste('清单.txt', 129 * 1024);
  await expect(page.getByText(/文本附件合计不能超过 128 KB/)).toBeVisible();
  await paste('照片.png', 45 * 1024 * 1024);
  await expect(page.getByText(/附件合计不能超过 50 MB/)).toBeVisible();
  await expect(preview).toBeVisible();
  await expect(page.locator('.ant-file-card-list-item')).toHaveCount(1);
});

test('欢迎页拖入文件、粘贴截图后按回车一起发送，失败时保留文字和附件', async ({ page }) => {
  await page.route(base, (route) => route.fulfill(ok({ id: 's1' })));
  await page.route(path + '/runs', (route) => route.fulfill(failed));
  await page.goto('/');
  const input = page.getByRole('textbox');
  await input.fill('请查看');
  await input.dispatchEvent('dragenter');
  await page
    .getByText('松开添加附件')
    .filter({ visible: true })
    .evaluate((target) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['hello'], '清单.txt', { type: 'text/plain' }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    });
  await expect(page.getByText('清单', { exact: true })).toBeVisible();
  await input.evaluate(async (target) => {
    const canvas = document.createElement('canvas');
    const png = await new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([png], '截图.png', { type: 'image/png' }));
    target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(page.getByAltText('截图.png')).toHaveAttribute('src', /^data:image/);
  const sent = page.waitForRequest(path + '/runs');
  await input.press('Enter');
  expect((await sent).postDataJSON()).toMatchObject({
    prompt: '请查看',
    attachments: ['file-0', 'file-1'],
  });
  await expect(page.getByText('请稍后重试')).toBeVisible();
  await expect(page.getByAltText('截图.png')).toBeVisible();
  await expect(page.getByText('清单', { exact: true })).toBeVisible();
  await expect(input).toHaveValue('请查看');
});

test('侧栏加载失败只提示一次，刷新后重新加载列表', async ({ page }) => {
  await page.route(base + '/chats', (route) => route.fulfill(failed), { times: 1 });
  await page.goto('/');
  await expect(page.locator('.ant-message-error')).toHaveText(['请稍后重试']);
  await page.reload();
  await expect(page.getByText(chat.title)).toBeVisible();
});

test('历史消息加载失败后刷新页面可重新打开会话', async ({ page }) => {
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, reply])));
  await page.route(path + '/messages', (route) => route.fulfill(failed), { times: 1 });
  await page.goto('/');
  await page.getByText(chat.title).click();
  await expect(page.locator('.ant-message-error')).toHaveText(['请稍后重试']);
  await expect(page.getByRole('main')).not.toContainText('聊天记录加载失败');
  await expect(page.getByRole('button', { name: '重新加载聊天记录' })).toHaveCount(0);
  await page.reload();
  await page.getByText(chat.title).click();
  await expect(page.getByText(user.content)).toBeVisible();
});

test('业务失败即使附带任务 ID 也拒绝提交，只提示一次并恢复草稿', async ({ page }) => {
  await page.route(path + '/runs', (route) =>
    route.fulfill({ json: { success: false, message: '当前会话暂不可用', data: { job_id: '42' } } }),
  );
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  await expect(page.locator('.ant-message-error')).toHaveText(['当前会话暂不可用']);
  await expect(input).toHaveValue(user.content);
  await expect(page.getByLabel('聊天记录')).not.toContainText(user.content);
});

test('网关未返回文案时按状态码提示，断网时提示检查网络', async ({ page }) => {
  await page.route(path + '/runs', (route) => route.abort('internetdisconnected'));
  await page.route(path + '/runs', (route) => route.fulfill({ status: 502, body: 'Bad Gateway' }), { times: 1 });
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  await expect(page.locator('.ant-message-error')).toHaveText(['服务连接失败，请稍后再试']);
  await expect(input).toHaveValue(user.content);
  await input.press('Enter');
  await expect(page.getByText('网络连接失败，请稍后重试')).toBeVisible();
  await expect(input).toHaveValue(user.content);
});

test('创建新聊天时停止，保留草稿且不提交模型任务', async ({ page }) => {
  const pending = Promise.withResolvers<void>();
  let submissions = 0;
  await page.route(base, async (route) => {
    await pending.promise;
    await route.fulfill(ok({ id: chat.session_id }));
  });
  await page.route(path + '/runs', (route) => {
    submissions++;
    return route.fulfill(failed);
  });
  await page.goto('/');
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  await page.getByRole('button', { name: '停止回复' }).click();
  pending.resolve();
  await expect(input).toHaveValue(user.content);
  await expect(page.getByText('正在停止')).toHaveCount(0);
  expect(submissions).toBe(0);
});

test('提交期间点击停止，收到任务编号后取消原任务，轮询确认后恢复部分回复', async ({ page }) => {
  const pending = Promise.withResolvers<void>();
  let stops = 0;
  await openChat(page);
  await page.route(path + '/runs', async (route) => {
    await pending.promise;
    await route.fulfill(ok({ job_id: '42' }));
  });
  await page.route(job + '/cancel', (route) => {
    stops++;
    return route.fulfill(ok({ state: 'active' }));
  });
  await page.route(job + '/stream', (route) => route.abort());
  await page.route(job, (route) => route.fulfill(ok({ state: stops ? 'cancelled' : 'active' })));
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, { ...reply, content: '预计周五' }])));
  await page.getByRole('textbox').fill(user.content);
  await page.getByRole('textbox').press('Enter');
  await page.getByRole('button', { name: '停止回复' }).click();
  await expect(page.getByText('正在停止')).toBeVisible();
  pending.resolve();
  await expect(page.getByLabel('聊天记录').locator('.x-markdown')).toHaveText('预计周五');
  expect(stops).toBe(1);
  await expect(page.locator('.ant-message-error')).toHaveCount(0);
});

test('刷新后接回同一轮生成，保留已生成正文并能停止，不重复提交', async ({ page }) => {
  let submissions = 0;
  let stopped = false;
  await openChat(page);
  await page.route(path + '/runs', (route) => {
    submissions++;
    return route.fulfill(ok({ job_id: '42' }));
  });
  const pending = { ...user, run: { job_id: '42', provider: 'qwen', stopping: false } };
  const partial = { ...reply, content: '预计周五' };
  await page.route(path + '/messages', (route) => route.fulfill(ok(stopped ? [user, partial] : [pending])));
  await page.route(job + '/stream', (route) => route.fulfill(stream('event: delta\ndata: {"delta":"预计周五"}\n\n')));
  await page.route(job, (route) => route.fulfill(ok({ state: stopped ? 'cancelled' : 'active' })));
  await page.route(job + '/cancel', (route) => {
    stopped = true;
    return route.fulfill(ok({ state: 'active' }));
  });
  const history = page.getByLabel('聊天记录');
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  await expect(history.locator('.x-markdown')).toHaveText(partial.content);
  await page.reload();
  await expect(history.locator('.x-markdown')).toHaveText(partial.content);
  await expect(history.getByText(user.content)).toHaveCount(1);
  await page.getByRole('button', { name: '停止回复' }).click();
  await expect(page.getByRole('button', { name: '发送', exact: true })).toBeVisible();
  await expect(history.locator('.x-markdown')).toHaveText(partial.content);
  expect(submissions).toBe(1);
  expect(stopped).toBe(true);
  await page.reload();
  await expect(page.getByText('YT Agent，我帮你')).toBeVisible();
});

test('从侧栏恢复排队任务，刷新时已经完成则直接显示最终回复', async ({ page }) => {
  const pending = { ...user, run: { job_id: '42', provider: 'qwen', stopping: false } };
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, reply])));
  await page.route(path + '/messages', (route) => route.fulfill(ok([pending])), { times: 1 });
  await page.route(job + '/stream', (route) => route.abort());
  await page.route(job, (route) => route.fulfill(ok({ state: 'waiting' })));
  await openChat(page);
  await expect(page.getByLabel('聊天记录').getByRole('status')).toHaveText('正在思考…');
  await page.reload();
  await expect(page.getByLabel('聊天记录').locator('strong')).toHaveText('周五');
  await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
});

test('任务已清理时静默读取历史，不提示 404', async ({ page }) => {
  await openChat(page);
  await page.route(job + '/stream', (route) => route.abort());
  await page.route(job, (route) => route.fulfill({ status: 404, json: { success: false, message: '任务不存在' } }));
  await page.route(path + '/messages', (route) => route.fulfill(ok([user, reply])));
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  await expect(page.getByLabel('聊天记录').locator('strong')).toHaveText('周五');
  await expect(page.locator('.ant-message-error')).toHaveCount(0);
});

test('实时预览中断后查询原任务，完整回复只展示一次', async ({ page }) => {
  let complete = false;
  let submissions = 0;
  await page.route(path + '/runs', (route) => {
    submissions++;
    return route.fulfill(ok({ job_id: '42' }));
  });
  await page.route(path + '/messages', (route) => route.fulfill(ok(complete ? [user, reply] : [])));
  await page.route(job, (route) => route.fulfill(ok({ state: complete ? 'completed' : 'active' })));
  // 浏览器解析真实 SSE 帧，响应结束模拟网络中断。
  await page.route(job + '/stream', (route) =>
    route.fulfill(stream('event: delta\ndata: {"delta":"预计"}\n\nevent: delta\ndata: {"delta":"周五"}\n\n')),
  );
  await openChat(page);
  const input = page.getByRole('textbox');
  await input.fill(user.content);
  await input.press('Enter');
  const answer = page.getByLabel('聊天记录').locator('.x-markdown');
  await expect(answer).toHaveText('预计周五');
  complete = true;
  await expect(answer).toHaveText('预计周五到货。');
  await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
  expect(submissions).toBe(1);
});

test('订阅前已完成时直接读取历史，不再轮询', async ({ page }) => {
  let queries = 0;
  let done = false;
  await page.route(path + '/messages', (route) => route.fulfill(ok(done ? [user, reply] : [])));
  await page.route(job, (route) => {
    queries++;
    return route.fulfill(ok({ state: 'completed' }));
  });
  await page.route(job + '/stream', (route) => {
    done = true;
    return route.fulfill(completed);
  });
  await openChat(page);
  await page.getByRole('textbox').fill(user.content);
  await page.getByRole('textbox').press('Enter');
  await expect(page.getByLabel('聊天记录').locator('.x-markdown')).toHaveText('预计周五到货。');
  expect(queries).toBe(0);
});

test('生成完成后按顺序展示下载卡片，刷新后仍通过消息接口按需下载', async ({ page }) => {
  const name = '省份运费.csv';
  const attachments = [name, '明细.xlsx'].map((name) => ({ name, size: 1234, mime_type: 'application/octet-stream' }));
  let finished = false;
  let downloads = 0;
  await page.route(job + '/stream', (route) => {
    finished = true;
    return route.fulfill(completed);
  });
  await page.route(path + '/messages', (route) => route.fulfill(ok(finished ? [user, { ...reply, attachments }] : [])));
  await page.route(path + '/messages/m2/attachments/0', (route) => {
    downloads++;
    return route.fulfill({
      contentType: 'application/octet-stream',
      headers: {
        'content-disposition': `attachment; filename="download"; filename*=UTF-8''${encodeURIComponent(name)}`,
      },
      body: '省份,运费\n浙江,100',
    });
  });
  await openChat(page);
  await page.getByRole('textbox').fill(user.content);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  const cards = page.getByLabel('聊天记录').getByRole('link', { name: /^下载 / });
  for (let i = 0; i < 2; i++) {
    if (i) await openChat(page);
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toHaveAccessibleName('下载 ' + name);
    await expect(cards.last()).toHaveAttribute('href', '/yt-agent/api/sessions/s1/messages/m2/attachments/1');
    expect(downloads).toBe(i);
    const download = page.waitForEvent('download');
    await cards.first().click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(name);
    expect(await readFile(await file.path(), 'utf8')).toBe('省份,运费\n浙江,100');
    expect(downloads).toBe(i + 1);
  }
});

test('选择 Office 和 PDF 后仅在发送时上传，支持超过 128 KB 的 CSV', async ({ page }) => {
  await openChat(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '添加附件' }).click();
  const picker = await chooser;
  const names = ['运费.xlsx', '合同.docx', '路演.pptx', '说明.pdf', '订单.csv'];
  const accept = await picker.element().getAttribute('accept');
  for (const name of names) expect(accept?.split(',')).toContain('.' + name.split('.')[1]);
  const uploads: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'PUT') uploads.push(req.url());
  });
  await picker.setFiles(
    names.map((name) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.alloc(150000, 65) })),
  );
  await expect(page.locator('.ant-file-card-list-item')).toHaveCount(names.length);
  expect(uploads).toHaveLength(0);
  await page.getByRole('textbox').fill('分析订单');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect.poll(() => uploads.length).toBe(names.length);
});
