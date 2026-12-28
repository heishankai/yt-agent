import assert from 'node:assert/strict';
import { test } from 'node:test';
import { referenceImages, restoreImages } from '../dist/index.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image = { mime_type: 'image/png', data: Buffer.from(png, 'base64') };

function userEntry(id, ...images) {
  const content = images.map((data) => ({ type: 'image', mimeType: 'image/png', data }));
  return { type: 'message', id, parentId: null, message: { role: 'user', content } };
}

test('混合附件按原位置引用，已有引用不占用下一张图的位置，也不回读文件', async () => {
  const entry = userEntry('user', 'attachment:0', png);
  const file = { mime_type: 'image/png', data: assert.fail };
  const files = [file, { mime_type: 'text/plain', data: assert.fail }, file];
  await referenceImages(entry, files);
  await referenceImages(entry, files);
  assert.deepEqual(
    entry.message.content.map((part) => part.data),
    ['attachment:0', 'attachment:2'],
  );
});

test('Pi 跳过坏图时按内容找回原位置，关联失败时不改写节点', async () => {
  const broken = { mime_type: 'image/png', data: Buffer.from('invalid') };
  const entry = userEntry('user', png);
  await referenceImages(entry, [broken, image]);
  assert.equal(entry.message.content[0].data, 'attachment:1');

  const incomplete = userEntry('user', png, png);
  await assert.rejects(referenceImages(incomplete, [image]), /无法关联/);
  assert.equal(incomplete.message.content[0].data, png);
});

test('只恢复 Pi 当前分支压缩后保留的图片，忽略其他分支及已还原图片', async () => {
  const old = userEntry('old', 'attachment:0');
  const kept = { ...userEntry('kept', 'attachment:2', png), parentId: old.id };
  const other = { ...userEntry('other', 'attachment:1'), parentId: old.id };
  const summary = { type: 'compaction', id: 'summary', parentId: kept.id, firstKeptEntryId: kept.id };
  const snapshot = { entries: [old, kept, other, summary], leaf_entry_id: summary.id };
  const loaded = [];
  await restoreImages(snapshot, async (id, position) => {
    loaded.push([id, position]);
    return image;
  });
  assert.deepEqual(loaded, [['kept', 2]]);
  assert.equal(kept.message.content[0].data, png);
});

test('无效的图片引用不会误读第一个附件', async () => {
  const entry = userEntry('user', 'attachment:');
  const snapshot = { entries: [entry], leaf_entry_id: entry.id };
  await assert.rejects(restoreImages(snapshot, assert.fail), /图片引用无效/);
});
