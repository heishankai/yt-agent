import { expect, test, type Page } from './fixtures';
import { utils, write } from 'xlsx';
import { zipSync, strToU8 } from 'fflate';

const sessions = '**/yt-agent/api/sessions';
const path = sessions + '/s1';
const ok = (data: unknown) => ({ json: { success: true, data } });

async function open(page: Page, name: string, size = 100) {
  const attachment = { name, size, mime_type: 'application/octet-stream' };
  await page.route(sessions + '/chats', (r) => r.fulfill(ok([{ session_id: 's1', title: '文件测试' }])));
  await page.route(path + '/messages', (r) =>
    r.fulfill(
      ok([
        { id: 'm1', role: 'user', content: '汇总', attachments: [{ ...attachment, id: 'original' }] },
        { id: 'm2', role: 'assistant', content: '已生成', attachments: [{ ...attachment, id: 'result' }] },
      ]),
    ),
  );
  await page.goto('/');
  await page.getByText('文件测试', { exact: true }).click();
  const preview = page.getByRole('button', { name: '预览 ' + name });
  await expect(preview).toHaveCount(2);
  return preview;
}

test('按需预览工作簿，切换工作表，指定同名旧版本继续修改，失败后保留引用', async ({ page }) => {
  const book = utils.book_new();
  utils.book_append_sheet(
    book,
    utils.aoa_to_sheet(Array.from({ length: 410 }, (_, i) => ['订单' + (i + 1), i * 5])),
    '明细',
  );
  utils.book_append_sheet(book, utils.aoa_to_sheet([['合计', 200]]), '汇总页');
  const body = write(book, { bookType: 'xlsx', type: 'buffer' });
  const reads: string[] = [];
  await page.route(path + '/messages/*/attachments/0/preview', (route) => {
    reads.push(route.request().url());
    return route.fulfill({ body, contentType: 'application/octet-stream' });
  });
  const preview = await open(page, '成本.xlsx', body.length);
  expect(reads).toEqual([]);
  await preview.first().click();
  const panel = page.getByRole('region', { name: '文件预览' });
  await expect(panel.getByText('订单1', { exact: true })).toBeVisible();
  await panel.locator('.ant-pagination-next').click();
  await expect(panel.getByText('订单201', { exact: true })).toBeVisible();
  await panel.locator('.ant-select').click();
  await page.getByText('汇总页', { exact: true }).click();
  await expect(panel.getByText('合计')).toBeVisible();
  await panel.getByText('继续修改').click();
  await expect(page.getByText('基于 成本.xlsx 修改')).toBeVisible();
  await panel.getByLabel('关闭预览').click();
  await expect(panel).toHaveCount(0);
  expect(reads).toHaveLength(1);
  expect(reads[0]).toContain('/m1/');
  const prompt = page.getByPlaceholder('今天想帮你做些什么？');
  await prompt.fill('追加汇总');
  await page.route(path + '/runs', (r) => r.fulfill({ status: 400, json: { success: false, message: '引用失败' } }));
  const sent = page.waitForRequest(path + '/runs');
  await prompt.press('Enter');
  expect((await sent).postDataJSON()).toEqual({ provider: 'openai', prompt: '追加汇总', reference_id: 'original' });
  await expect(prompt).toHaveValue('追加汇总');
  await expect(page.getByText('基于 成本.xlsx 修改')).toBeVisible();
});

test('小窗口预览 Word，关闭后释放文档', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 740 });
  const body = Buffer.from(
    zipSync({
      '_rels/.rels': strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
      'word/document.xml': strToU8(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>运单信息</w:t></w:r></w:p></w:body></w:document>',
      ),
    }),
  );
  await page.route(path + '/messages/m2/attachments/0/preview', (r) => r.fulfill({ body }));
  const preview = await open(page, '报告.docx', body.length);
  await preview.last().click();
  const iframe = page.locator('iframe[title="Office 文档"]');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(iframe.contentFrame().getByText('运单信息')).toBeVisible();
  await page.getByText('继续修改').click();
  await expect(iframe).toHaveCount(0);
  await expect(page.getByText('基于 报告.docx 修改')).toBeVisible();
});

test('大表格不请求文件，保留直接下载入口', async ({ page }) => {
  let count = 0;
  await page.route('**/attachments/**', (r) => {
    count++;
    return r.abort();
  });
  const preview = await open(page, '明细.xlsx', 40 * 1024 * 1024);
  await preview.last().click();
  await expect(page.getByText('文件较大，请下载查看')).toBeVisible();
  await expect(page.getByLabel('下载原文件')).toHaveAttribute('href', /m2\/attachments\/0$/);
  expect(count).toBe(0);
});

test('预览 CSV 时保留前导零，关闭后结束工作线程，再次打开只读取所选版本', async ({ page }) => {
  const url = path + '/messages/*/attachments/0/preview';
  await page.route(url, (route) =>
    route.fulfill({ body: '订单号,城市\n000123,' + (route.request().url().includes('/m1/') ? '杭州' : '苏州') }),
  );
  const preview = await open(page, '订单.csv');
  const panel = page.getByRole('region', { name: '文件预览' });
  const worker = page.waitForEvent('worker');
  await preview.first().click();
  const reader = await worker;
  await expect(panel.getByText('000123')).toBeVisible();
  await expect(panel.getByText('杭州')).toBeVisible();
  const released = reader.waitForEvent('close');
  await panel.getByLabel('关闭预览').click();
  await released;
  await preview.last().click();
  await expect(panel.getByText('苏州')).toBeVisible();
});

test('Markdown 只读预览不请求文档中的外链图片', async ({ page }) => {
  let external = 0;
  await page.route('https://example.invalid/**', (route) => {
    external++;
    return route.abort();
  });
  await page.route(path + '/messages/*/attachments/0/preview', (route) =>
    route.fulfill({
      body: '# 测试文档\n![图](https://example.invalid/t.png)\n<img src="https://example.invalid/x.png">',
    }),
  );
  const preview = await open(page, '文档.md');
  await preview.last().click();
  const panel = page.getByRole('region', { name: '文件预览' });
  await expect(panel.getByRole('heading', { name: '测试文档' })).toBeVisible();
  await expect(panel.locator('img')).toHaveCount(0);
  expect(external).toBe(0);
});
