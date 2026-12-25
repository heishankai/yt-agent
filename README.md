# YT Agent 聊天附件

选择、粘贴或拖入的文件只保留在浏览器草稿中。点击发送后，API 校验会话归属并签发 10 分钟有效的 PUT 地址。浏览器直接上传到私有 OSS，提交提问时只带附件 ID。每条消息最多 8 个文件，合计 50 MB，UTF-8 文本合计不超过 128 KB。

- API 核对对象大小、图片文件头或文本编码，并按发送顺序将附件绑定到消息。同一附件 ID 只能绑定一次。
- 历史消息返回附件元数据。图片预览经 API 验证归属后跳转到 5 分钟有效的签名地址。
- Worker 根据消息 ID 读取原件。Pi 快照使用 `attachment:序号` 引用用户图片，续聊时根据 Pi 当前上下文恢复。文本附件内容作为用户输入的一部分保留在 Pi 上下文。
- 删除聊天时，PostgreSQL 在同一事务中登记待删除对象。Worker 每 30 秒检查一次，失败后退避重试。对刚创建的对象还会在创建满一小时后复查，处理迟到的上传。未绑定的上传 24 小时后清理。积压和重试次数可查询 `agent.oss_deletions`。

## 本地配置和旧数据迁移

按 `.env.example` 配置根目录 `.env`。OSS 凭证只提供给 API 和 Worker。开发环境使用 `yt-agent/development`，每个环境使用独立前缀。建议将 RAM 权限限制到对应前缀，允许读写、指定私有 ACL 和删除对象。

当前直传依赖未开启过版本控制的桶，确保禁止覆盖同名对象的请求头有效。跨域规则只允许开发页 `http://localhost:8000` 发起 PUT，放行 `content-type`、`x-oss-object-acl` 和 `x-oss-forbid-overwrite`。修改共享桶前核对既有规则。

在仓库根目录运行以下命令。迁移前核对目标数据库、桶和前缀，选择会话空闲时段。

```sh
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter=@yt-agent/agent-api --filter=@yt-agent/agent-worker
(cd apps/agent-api && node --env-file=../../.env node_modules/typeorm/cli.js migration:run -d dist/database/data-source.js)
pnpm --filter @yt-agent/agent-worker migrate:attachments
```

脚本逐条消息上传旧附件，回读并逐字节核对后，在同一事务中替换原件记录和 Pi 图片引用。中断后可重复运行。未完成迁移的旧记录仍能读取。启动或重启 API 和 Worker 后再从本地页面发送附件。

## FC 云沙箱（可选）

在根目录新建仅本机可读的 `.env.worker`，按 `.env.example` 末尾的配置填写 `FC_SANDBOX_API_KEY`，重启 Worker。默认使用杭州的 `code-interpreter-v1` 模板，密钥须与地域匹配。移除密钥并重启即可停用。不要把密钥放入前端配置。

- 有归属的聊天可调用 Pi 的 `bash`、`read`、`write`、`edit`。首次调用才创建计费实例，普通聊天和查询时间不会创建。创建失败时不会在本机执行。
- 同一轮工具共享一个沙箱，禁用公网出入。单条命令默认 60 秒，最多 120 秒。正常结束、失败、取消均尝试销毁，实例最长存活 5 分钟。同一 Redis 下默认共用 2 个名额，每个租户内每位用户最多 1 个。
- Pi 通过 `publish_file` 交付 `/home/user` 下指定的成品，每轮最多 8 个、合计 50 MB。Worker 上传到私有 OSS，随回复绑定附件。点击回复下方的文件卡片时，API 校验会话归属后签发 5 分钟有效的下载地址。删除会话走已有的 OSS 清理队列，未绑定的临时文件 24 小时后自动清理。
- 可以试试「请用 Python 生成 1000 条模拟物流订单，按省份统计总运费、平均运费和订单数，展示表格并提供 CSV 下载」。表格默认使用带 UTF-8 BOM 的 CSV。其他格式取决于沙箱可用的生成工具。
- 用户上传的 OSS 附件尚未挂载到沙箱。未交付的文件随沙箱销毁。聊天记录中可能包含模型传入的命令和工具返回的文本。

本地 Redis 运行且模型配置有效时，可在根目录执行以下验证。它会创建一个真实计费实例，用模拟运费验证四个工具，不调用模型。常规测试使用模拟沙箱。

```sh
pnpm exec turbo run build --filter=@yt-agent/agent-worker
node --env-file=.env --env-file=.env.worker apps/agent-worker/scripts/verify-sandbox.mjs
```
