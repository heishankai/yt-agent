# YT Agent 开发约定

## 目录职责

- `apps/agent-web` 是 Umi/React 工作台，负责会话列表、消息展示、任务提交和状态查询。
- `apps/agent-api` 是 NestJS HTTP 服务，负责校验会话归属、保存用户消息并提交 BullMQ 任务。
- `apps/agent-worker` 消费任务，协调会话并发，调用 Pi 并持久化回复。
- `packages/pi-adapter` 封装 Pi SDK 的调用和快照恢复。`packages/database` 维护 PostgreSQL 实体和迁移。`packages/queue` 维护队列名和任务数据结构。前后端共享的接口类型放在 `packages/types`。

## 修改约定

- 前端自定义样式优先使用 `styled-components`，非必要不新增独立 CSS 文件。全局样式集中在 `apps/agent-web/src/styles/GlobalStyle.ts`，全屏工作台复用 `WorkspaceLayout`。
- TypeScript 业务字段、HTTP 数据、队列载荷和数据库列统一使用 `snake_case`，例如 `session_id`、`tenant_id`。方法名沿用项目的 `camelCase`。
- 调整接口或任务字段时，同步修改生产方、消费方和对应测试；考虑队列中已存在的任务。
- 修改数据库结构时，在 `packages/database/src/migrations` 新增迁移并同步实体。已执行的迁移保留原始定义。
- 在工作区根目录使用 `package.json` 指定版本的 pnpm。依赖变动与 `pnpm-lock.yaml` 一起提交。首次本地启动前，将根目录的 `.env.example` 复制为 `.env`，填写数据库密码与模型密钥。后端连接参数在 `packages/config` 校验；模型 ID 沿用变量名 `MODAL`。

## 验证命令

在工作区根目录执行：

- `pnpm install --frozen-lockfile` 按锁文件安装依赖。
- `pnpm check` 运行 TypeScript 类型检查、ESLint 和 Prettier 格式检查。单独运行可用 `pnpm typecheck`、`pnpm lint` 或 `pnpm format:check`。
- `pnpm format` 将项目文件写成统一格式。
- `pnpm test` 运行各工作区的测试。涉及数据库或队列的测试需要本地开发环境变量和运行中的 PostgreSQL、Redis，可通过 `docker compose -f compose.dev.yml up -d --wait` 启动服务。
- 修改 Worker 并发、会话锁或队列调度时，另跑 `pnpm test:chat-concurrency`。
