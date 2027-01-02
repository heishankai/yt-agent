import { loadSkills, stripFrontmatter, type ExtensionFactory } from '@earendil-works/pi-coding-agent';
import type { Sandbox } from 'e2b';
import { lstatSync, openAsBlob, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { sandboxCwd, writeFile } from './sandbox/inputs.js';

export const skillRoot = sandboxCwd + '/skills/';
const builtInDir = join(import.meta.dirname, 'skills');
const resourceDirs = new Set(['references', 'scripts', 'assets']);
const safeFile = /^[\p{L}\d_-][\p{L}\d_.-]*$/u;
const safeDir = /^[\p{L}\d_-]+$/u;

// 只登记普通文件。模型传入的虚拟路径只能查表，不能拼成本机路径。
function* skillFiles(root: string) {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !safeFile.test(entry.name)) continue;
    const dirs = relative(root, entry.parentPath).split(sep);
    const [name, dir, ...nested] = dirs;
    if (!name || !/^[a-z0-9-]+$/.test(name)) continue;
    if (dir) {
      if (!resourceDirs.has(dir) || !nested.every((part) => safeDir.test(part))) continue;
    } else if (entry.name !== 'SKILL.md') continue;

    const path = skillRoot + [...dirs, entry.name].join('/');
    yield { name, dir, path, source: join(entry.parentPath, entry.name) };
  }
}

function loadCatalog(root?: string) {
  const entries = [...skillFiles(builtInDir)];
  if (root) {
    // 整个技能只来自一个目录，避免同名外部脚本混入内置技能。
    const reserved = new Set(entries.map(({ name }) => name));
    for (const file of skillFiles(root)) {
      if (!reserved.has(file.name)) entries.push(file);
    }
  }
  const skillPaths = entries
    .filter((file) => !file.dir)
    .map((file) => file.source)
    .sort();
  const files = new Map(entries.map((file) => [file.path, file]));
  const uploads = entries.filter(({ dir }) => dir === 'scripts' || dir === 'assets');
  const resources = loadSkills({ cwd: builtInDir, agentDir: builtInDir, skillPaths, includeDefaults: false });
  for (const skill of resources.skills) {
    skill.baseDir = skillRoot + skill.name;
    const path = skill.baseDir + '/SKILL.md';
    if (files.get(path)?.source !== skill.filePath) throw new Error('技能名称须与目录名一致');
    skill.filePath = path;
  }
  const skills = new Map(resources.skills.map((skill) => [skill.name, skill]));
  return { root, files, skills, resources, uploads: Map.groupBy(uploads, (file) => file.name) };
}

let cached: ReturnType<typeof loadCatalog> | undefined;

/** Worker 共享只读清单，每轮独立记录激活和同步状态。 */
export function createTurnSkills(root?: string) {
  if (!cached || cached.root !== root) cached = loadCatalog(root);
  const { resources, files, skills, uploads } = cached;
  if (!skills.size) return;

  const active = new Map<string, Promise<void> | undefined>();

  async function read(path: string, explicit = false) {
    const file = files.get(path);
    const skill = file && skills.get(file.name);
    if (!skill || (skill.disableModelInvocation && !explicit && !active.has(skill.name))) {
      throw new Error('技能文件不可用');
    }
    if (file.dir === 'assets') throw new Error('请使用沙箱脚本读取技能模板');
    const data = await readFile(file.source).catch(() => {
      throw new Error('技能文件读取失败');
    });
    if (data.includes(0) || data.length > 1024 * 1024) throw new Error('技能文本文件无效或过大');
    if (path === skill.filePath && !active.has(skill.name)) active.set(skill.name, undefined);
    return data;
  }

  // Pi 默认从本机打开 /skill: 指向的文件。虚拟路径通过同一份只读索引展开。
  const extension: ExtensionFactory = (pi) => {
    pi.on('input', async ({ text }) => {
      const match = /^\/skill:(\S+)\s*/.exec(text);
      if (!match?.[1]) return;
      const skill = skills.get(match[1]);
      const file = skill && (await read(skill.filePath, true).catch(() => undefined));
      if (!file) return { action: 'transform', text: '指定的技能不可用，请告知用户。' };
      const body = stripFrontmatter(file.toString()).trim();
      const args = text.slice(match[0].length);
      const block = `<skill name="${skill.name}" location="${skill.filePath}">\n相对路径基于 ${skill.baseDir}。\n${body}\n</skill>`;
      return { action: 'transform', text: args ? block + '\n\n' + args : block };
    });
  };

  async function upload(box: Sandbox, name: string, signal?: AbortSignal) {
    try {
      for (const { path, source } of uploads.get(name) ?? []) {
        await writeFile(box, path, await openAsBlob(source), signal);
      }
    } catch {
      active.set(name, undefined);
      signal?.throwIfAborted();
      throw new Error('技能资源导入失败，本次命令未执行');
    }
  }

  // 并行命令共享上传任务，失败时允许下次重试。
  async function sync(box: Sandbox, signal?: AbortSignal) {
    for (const [name, pending] of active) {
      const task = pending ?? upload(box, name, signal);
      active.set(name, task);
      await task;
    }
  }

  return { resources, extension, read, sync };
}
