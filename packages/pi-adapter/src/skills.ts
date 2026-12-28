import { loadSkills, stripFrontmatter, type ExtensionFactory } from '@earendil-works/pi-coding-agent';
import type { Sandbox } from 'e2b';
import { lstatSync, openAsBlob, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { sandboxCwd, writeFile } from './sandbox/inputs.js';

export const skillRoot = sandboxCwd + '/skills/';

// 只索引 Worker 明确指定的目录，模型提供的路径只能查表。
function loadCatalog(root: string) {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
  const skillPaths: string[] = [];
  const files = new Map<string, string>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const source = join(entry.parentPath, entry.name);
    const path = relative(root, source).replaceAll('\\', '/');
    if (/^[a-z0-9-]+\/SKILL\.md$/.test(path)) skillPaths.push(source);
    else if (!/^[a-z0-9-]+\/(?:references|scripts|assets)\/(?:[\p{L}\d_-]+\/)*[\p{L}\d_-][\p{L}\d_.-]*$/u.test(path))
      continue;
    files.set(skillRoot + path, source);
  }
  const { skills, diagnostics } = loadSkills({ cwd: root, agentDir: root, skillPaths, includeDefaults: false });
  if (!skills.length) return;
  const entries = skills.map((skill) => {
    const baseDir = skillRoot + skill.name;
    const filePath = baseDir + '/SKILL.md';
    if (files.get(filePath) !== skill.filePath) throw new Error('技能名称须与目录名一致');
    return { ...skill, baseDir, filePath };
  });
  return { files, resources: { skills: entries, diagnostics } };
}

type SkillCatalog = ReturnType<typeof loadCatalog>;
let cached: { root: string; catalog: SkillCatalog } | undefined;

/** 技能清单进程内共享。激活记录与文件副本仅属于本轮对话。 */
export class TurnSkills {
  private readonly active = new Map<string, Promise<void> | undefined>();

  static create(root?: string) {
    if (!root) return;
    if (cached?.root !== root) cached = { root, catalog: loadCatalog(root) };
    return cached.catalog && new TurnSkills(cached.catalog);
  }

  private constructor(private readonly catalog: NonNullable<SkillCatalog>) {}

  get resources() {
    return this.catalog.resources;
  }

  // Pi 的默认 /skill: 展开会在本机直接打开 filePath，虚拟路径须在 input 阶段处理。
  readonly extension: ExtensionFactory = (pi) => {
    pi.on('input', async ({ text }) => {
      const match = /^\/skill:([^\s]+)\s*/.exec(text);
      if (!match) return;
      const skill = this.resources.skills.find(({ name }) => name === match[1]);
      const file = skill && (await this.read(skill.filePath, true).catch(() => undefined));
      if (!file) return { action: 'transform', text: '指定的技能不可用，请告知用户。' };
      const body = stripFrontmatter(file.toString()).trim();
      const args = text.slice(match[0].length);
      return {
        action: 'transform',
        text: `<skill name="${skill.name}" location="${skill.filePath}">\n相对路径基于 ${skill.baseDir}。\n${body}\n</skill>\n\n${args}`,
      };
    });
  };

  async read(path: string, explicit = false) {
    const source = this.catalog.files.get(path);
    const skill = this.resources.skills.find(({ baseDir }) => path.startsWith(baseDir + '/'));
    if (!source || !skill || (skill.disableModelInvocation && !explicit && !this.active.has(skill.baseDir))) {
      throw new Error('技能文件不可用');
    }
    if (path.startsWith(skill.baseDir + '/assets/')) throw new Error('请使用沙箱脚本读取技能模板');
    const data = await readFile(source).catch(() => {
      throw new Error('技能文件读取失败');
    });
    if (data.includes(0) || data.length > 1024 * 1024) throw new Error('技能文本文件无效或过大');
    if (path === skill.filePath && !this.active.has(skill.baseDir)) this.active.set(skill.baseDir, undefined);
    return data;
  }

  async sync(box: Sandbox, signal?: AbortSignal) {
    for (const [dir, pending] of this.active) {
      const upload = pending ?? this.upload(box, dir, signal);
      this.active.set(dir, upload);
      await upload;
    }
  }

  private async upload(box: Sandbox, dir: string, signal?: AbortSignal) {
    try {
      for (const [path, source] of this.catalog.files) {
        if (path.startsWith(dir + '/scripts/') || path.startsWith(dir + '/assets/')) {
          await writeFile(box, path, await openAsBlob(source), signal);
        }
      }
    } catch {
      this.active.set(dir, undefined);
      signal?.throwIfAborted();
      throw new Error('技能资源导入失败，本次命令未执行');
    }
  }
}
