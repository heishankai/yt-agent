# YT Agent 聊天附件

选择、粘贴或拖入的文件只保留在浏览器草稿中。点击发送后，API 校验会话归属并签发 10 分钟有效的 PUT 地址。浏览器直接上传到私有 OSS，提交提问时只带附件 ID。每条消息最多 8 个文件，合计 50 MB。支持 XLSX、DOCX、PPTX、PDF、UTF-8 编码的 CSV 和 TSV、PNG、JPEG、WebP，以及合计不超过 128 KB 的 UTF-8 文本（TXT、Markdown、JSON、日志）。

- API 核对对象大小，按文件类型检查文件头、Office 中央目录或文本编码，并按发送顺序将附件绑定到消息。同一附件 ID 只能绑定一次。
- 历史消息只返回附件元数据。点击「下载」时 API 验证归属并签发 5 分钟有效的地址，点击「预览」时 API 鉴权后同源流式转发文件。
- Worker 根据消息 ID 读取附件元数据。Pi 快照使用 `attachment:序号` 引用用户图片，续聊时根据 Pi 当前上下文恢复。未启用沙箱时仅支持图片和小文本（含 CSV、TSV，文本合计 128 KB），文本会直接进入模型上下文。
- 删除聊天时，PostgreSQL 在同一事务中登记待删除对象。Worker 每 30 秒检查一次，失败后退避重试。对刚创建的对象还会在创建满一小时后复查，处理迟到的上传。未绑定的上传 24 小时后清理。积压和重试次数可查询 `agent.oss_deletions`。

## 文件预览与继续修改

- 文件卡片提供只读预览。浏览器按需加载对应格式的渲染器，关闭面板或切换会话即释放。预览无需启动 FC 或调用模型。PDF 按页绘制，Word、PPT 在受限 iframe 中显示，复杂排版以下载的原件为准。
- XLSX、CSV、TSV 在 Web Worker 中解析，每页返回 200 行，界面使用虚拟滚动。预览上限为 12 MB、每表前 10000 行和 64 列，单元格最多显示 1024 个字符。Office 包按 ZIP 目录限制为 3000 项、解压后合计 64 MB，Word 正文 XML 最多 4 MB。超限时仍可下载和引用原件。
- 点击「继续修改」后，在输入框填写要求再发送。升级前执行下方数据库迁移。新提问的 `agent.messages.reference_id` 引用当前会话的附件，不复制原件。启用 FC 后，Worker 再按当前 Pi 路径校验，`import_history_file` 本轮只提供选定版本。新文件独立交付，旧版本仍可下载。
- 开发及构建命令会生成 `apps/agent-web/public/preview/` 静态资源。修改独立渲染脚本后重新运行 `node scripts/build-preview.mjs`（在 `apps/agent-web` 下）。部署时保留 `dist/preview/` 目录。

## 聊天执行过程

- 工具调用、模型自动重试、沙箱启动和导入附件通过现有回复流展示。回复结束后可展开查看各步状态与耗时。整轮用时从 Worker 获取会话执行权开始计算，并行步骤的耗时会重叠。
- 多阶段任务由模型自主调用 Pi 工具 `update_plan`。计划显示在输入框上方，收起后显示当前步骤和完成数。每次更新替换整份清单，最多 12 项，每项最多 120 个字符，同时至多一项进行中。计划本身不会启动沙箱。
- 执行记录沿用 `agent.messages.execution`，保存工具状态、耗时、计划、记忆变更和自动压缩状态。没有执行记录时保留空值。没有正文的中断记录随提问保存，不增加 Pi 消息。已有该列的环境无需为计划再迁移。

## 上下文和 Token 用量

- 有用量记录的聊天在输入框附件按钮旁显示圆环，点击查看最近一轮的模型、上下文占用和自动压缩设置。生成期间沿用上一次记录，回复落库后随消息更新。Pi 未返回窗口用量时显示「暂未统计」。
- Pi 自动压缩时，聊天页通过现有回复流显示「正在压缩上下文…」。完成、失败或停止后，在本轮回复下方保留最后一次压缩的状态。刷新后随消息恢复，旧消息不补标。压缩摘要只保存在 Pi 会话中，不随进度发送，也不计入工具调用次数。
- 上下文占用取自 Pi 的上下文估算。最近一轮用量累计本轮模型调用的未缓存输入、输出、缓存读取和缓存写入，可能包含工具调用后的多次请求。两者口径不同，用量仅供参考。
- 升级前运行下方数据库迁移。新列 `agent.token_usage.auto_compaction` 记录 Pi 的实际开关，旧记录未采集时不显示该项。

## 个人记忆

- 直接说「以后运费报表按省份汇总，金额保留两位小数」。模型通过 Pi 工具 `save_memory` 判断是否有适合跨会话使用的偏好或非敏感背景，每轮最多一条。「这次按城市汇总」只应影响当次任务。无需口令或确认保存。
- 工具只接受本轮用户输入中的原文片段，拦截部分常见凭据和联系方式。请勿输入敏感资料。正常回复和记忆在同一事务中写入，下一轮起生效。失败、中断、重复投递不会额外写入记忆。
- 回复下方的「已更新记忆」支持查看和撤销。新增可移除，修改可恢复上一版。旧版本被替换后无法再撤销。删除仍需手动确认，可在侧栏「个人记忆」中操作。旧版待确认内容不会自动保存。
- 每个租户下每位用户最多 20 条，每条最多 120 个字符。Worker 随会话查询读取，Pi 的 `context` 钩子将当前偏好提供给所选模型，不另发总结请求。开发环境共用身份时也会共享记忆。
- 记忆保存在 `agent.memories`，每条最多保留上一版用于撤销。删除聊天会保留记忆。删除记忆会一并移除其上一版，不会清除聊天记录或工具调用。升级前先运行下方迁移。

## OpenAI 和千问联网搜索

OpenAI 和百炼千问（如 `qwen3.7-plus`、`qwen-plus`）可通过各自的 Responses 接口按需调用原生 `web_search`。例如在上一轮明确公司后，追问「最近还有物流招标可以报名吗？」即可。聊天中显示搜索进度，回复保留可点击来源。千问未给出引用或正文链接时，最多补充 5 条百炼返回的相关搜索结果。FC 沙箱网络权限不变。

实际检索会将查询词提交给搜索服务，并可能产生额外费用。不要在检索词中包含敏感资料。可在 Worker 环境中分别设置 `OPENAI_WEB_SEARCH=false` 或 `QWEN_WEB_SEARCH=false` 并重启 Worker。千问关闭搜索后使用原有 Chat Completions 接口。自定义千问代理默认关闭搜索，确认代理支持 Responses 和原生搜索后可设置 `QWEN_WEB_SEARCH=true`。

- 模型根据上下文、附件和可用工具说明自主决定是否调用工具，无需额外的意图分类请求。查询时间和处理内部文件通常无需搜索，混合任务可先核实公开资料再制表。服务端识别到「不要联网」「仅根据附件」等明确限制时，本轮不提供网页检索工具。需要始终禁用搜索时，请关闭对应模型的联网开关。
- 聊天保留模型正文中的链接，并补充供应商返回的引用。千问未提供引用或正文链接时，最多展示 5 条相关搜索结果。Worker 不再访问来源网页。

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
- 同一轮工具共享一个沙箱，禁用公网出入。单条命令默认 60 秒，最多 120 秒。正常结束、失败、取消均尝试销毁，实例最长存活 5 分钟。每个需要沙箱的对话轮次直接向 FC 申请独立实例。应用不再为沙箱单独设置全局或个人并发上限，旧配置 `FC_SANDBOX_CONCURRENCY` 不再生效。实际并发仍取决于聊天任务调度、Worker 容量和 FC 账户配额。并行实例增加时，使用费用也可能增加。
- Pi 通过 `publish_file` 交付 `/home/user` 下指定的成品，每轮最多 8 个、合计 50 MB。Worker 上传到私有 OSS，随回复绑定附件。点击回复下方的文件卡片时，API 校验会话归属后签发 5 分钟有效的下载地址。删除会话走已有的 OSS 清理队列，未绑定的临时文件 24 小时后自动清理。
- 联网制表后，聊天预览直接来自已交付的 XLSX、CSV 或 TSV，展示首张可见表的前 6 行和前 10 列。Worker 通过文件摘要确认预览与交付文件一致，表格中的网页链接无需出现在搜索结果中。
- 超过 500 KB 的 PDF 在沙箱内尝试精简嵌入字体。对 Noto Sans SC 先修正字形映射，再对照压缩前后的文字和页面渲染。签名、加密或超过 40 页的文件跳过。
- 可以试试「请用 Python 生成 1000 条模拟物流订单，按省份统计总运费、平均运费和订单数，展示表格并提供 CSV 下载」。表格默认使用带 UTF-8 BOM 的 CSV。其他格式取决于沙箱可用的生成工具。
- 启用沙箱时，Pi 收到本轮文件名和编号路径，图片仍交给视觉模型。第一次调用沙箱工具时，Worker 从私有 OSS 逐个导入到 `/home/user/inputs/1.xlsx` 等路径。同名文件不会覆盖，OSS 密钥和签名地址不会传入沙箱。命令和工具返回的文本可能进入模型上下文和快照。
- 跨轮修改时，历史附件清单通过 Pi 的 `context` 事件注入本轮用户消息副本，工具定义和会话快照都不保存清单。`import_history_file` 按编号将历史附件副本导入新实例的 `/home/user/history/`。未明确选定文件时，仅列出相同租户、用户和当前会话路径中最近的 24 份已绑定附件，含用户上传和 AI 交付的文件。每轮最多另取 8 份、合计 50 MB。修改后另存并交付，原文件保留。未交付的文件随沙箱销毁。
- 读写文件遇到暂时性网络错误时，对安全的操作最多重试两次。上传响应丢失时按原对象键核对内容。不会自动重放整轮生成或任意命令。模型可依据工具报错修正参数，连续三次失败后，下一次请求停止提供工具。
- 多人使用需要服务端提供独立身份。开发页面共用 `DEV_TENANT_ID` 与 `DEV_PRINCIPAL_ID`，不同浏览器会共享聊天和附件。生产模式不接受该开发身份。接入真实登录前请勿对多人开放。
  -扫描件的 OCR、加密文件和旧版 XLS、DOC、PPT 暂不支持。

### Pi Skills

启用 FC 后，Pi 自动列出 `excel`、`word`、`ppt` 和 `pdf` 四个办公技能。首次请求只提供名称、简介和虚拟路径，模型根据任务自主选择，用 `read` 读取相应的 `SKILL.md`。未启用 FC 时不注册这些技能。

- 内置技能位于 `packages/pi-adapter/src/skills/`，构建时复制到 `dist/skills/`。修改后重新构建并重启 Worker。
- `PI_SKILLS_DIR` 可指定额外的已审核技能目录绝对路径，变更后重启 Worker。与内置技能同名的目录整体忽略，避免混用脚本和模板。
- 每个技能使用 `<name>/SKILL.md`，其中 `name` 与目录名一致，`description` 说明适用场景。Pi 按需加载技能，也支持以 `/skill:<name>` 开头的消息。设置 `disable-model-invocation: true` 可限制为手动调用。
- `read` 从已登记的技能目录读取说明和 `references/` 资料，无需创建实例。一次需要多项技能时，`path` 可传入最多 4 个已登记的 `SKILL.md` 绝对路径并行读取，普通文件仍按单个路径读取。激活技能后，首次执行 `bash` 前将该技能的 `scripts/` 和 `assets/` 同步到 FC 的 `/home/user/skills/<name>/`。脚本在沙箱执行，成品由 `publish_file` 交付。
- 运费示例仅保存在 `packages/pi-adapter/test/fixtures/skills/`。常规测试使用模拟沙箱。手动执行 `node --env-file=.env --env-file=.env.worker apps/agent-worker/scripts/verify-sandbox.mjs --skills` 会单独加载示例并创建一个计费实例，验证结果只回读到内存。

### 沙箱模板与办公环境

`infrastructure/sandbox-template` 负责构建、发布和验证沙箱模板。`packages/pi-adapter/src/sandbox` 负责在对话中创建和销毁沙箱实例、执行工具及交付文件。

v3 使用多阶段构建。从杭州 `code-interpreter-v1:v0.0.52` 选取数据分析和绘图库，与离线办公包一起装入 Python 3.13 Slim。两个基础镜像都用摘要锁定。首次构建仍要下载完整的杭州解释器，推送到 GHCR 的只有精简后的运行环境。项目源码、用户文件和仓库凭据不进入镜像。

沙箱通过 Pi 的 Bash 工具调用 Python，适用于 Office、PDF、中文图表和常规数据分析。精简版不包含完整代码解释器的 Jupyter、Node.js、OpenCV、SciPy 等工具。请在项目根目录执行。

```sh
template_dir=infrastructure/sandbox-template
bash "$template_dir/build.sh"
docker buildx build --platform linux/amd64 --network none --provenance=false --load -t yt-agent-office-v3:local "$template_dir"
docker run --rm -i --platform linux/amd64 --network none --user user -e HOME=/home/user --entrypoint python3 yt-agent-office-v3:local - < "$template_dir/verify.py"
docker run --rm -i --platform linux/amd64 --network none --user user -e HOME=/home/user -v "$PWD/packages/pi-adapter/src/sandbox/output.py:/tmp/output.py:ro" --entrypoint python3 yt-agent-office-v3:local -P - < packages/pi-adapter/test/output.py
```

`build.sh` 需要 Python 3、pip、curl、shasum，会校验 CPython 3.13 Linux x86_64 的 wheel 和中文字体。离线验证实际读写 Excel、Word、PPT、PDF 并绘制中文图表。本地 Docker 的模拟运行时间不能代表杭州 FC 冷启动。

示例沿用已有的私有 GHCR 仓库，用不同标签区分镜像，FC 模板名独立版本化。确认 Docker 已登录目标私有仓库，给每次构建指定唯一标签。仅在发布进程中注入 `GHCR_USERNAME` 和短期 `GHCR_TOKEN`，不要写入项目文件或 Worker 配置。FC 模板和 GHCR 仓库分别管理可见性。脚本在 FC 返回模板 ID 后立即设为团队私有，构建完成后再检查一次。模板构建和实例运行会产生费用，以下命令不启用付费预热。

```sh
image="ghcr.io/$GHCR_USERNAME/yt-agent-office-v2:slim-$(date -u +%Y%m%d%H%M%S)"
docker tag yt-agent-office-v3:local "$image"
docker push "$image"
pnpm exec turbo run build --filter=@yt-agent/config
node --env-file=.env.worker "$template_dir/template.mjs" yt-agent-office-v3 "$image"
node --env-file=.env.worker "$template_dir/benchmark.mjs" yt-agent-office-v3 3
```

如果查询中断，用提交时打印的两个 ID 恢复跟踪。此操作只读，使用 FC 密钥即可，不会重复构建或创建实例。

```sh
node --env-file=.env.worker "$template_dir/template.mjs" --watch "$template_id" "$build_id"
```

构建期间请保留 GHCR 临时凭据，直到 FC 返回最终结果。镜像转换完成仅代表处理后的标签已生成。若失败，请保留模板 ID、构建 ID 和最后一条日志，区分仓库鉴权、转换和底层函数创建阶段。验证结束后撤销临时令牌并清理本地凭据。

测速依次创建并销毁三个独立实例，单位为毫秒。`create_ms` 是创建实例的耗时，`python_ready_ms` 从开始创建计到第一条 Python 命令成功，已包含创建耗时。其余字段分别记录表格库导入、Excel 读写、其他校验和全程耗时。首次结果单独保留，后续创建可能命中平台缓存。通过后在本机 `.env.worker` 设置 `FC_SANDBOX_TEMPLATE=yt-agent-office-v3`，移除 `FC_SANDBOX_OFFICE_BUNDLE` 并重启 Worker。回退到 v1 时恢复原模板名和离线包绝对路径。

模型和沙箱配置有效时，可在根目录执行以下验证。它会创建一个真实计费实例，用模拟运费验证四个工具，不调用模型。常规测试使用模拟沙箱。

```sh
pnpm exec turbo run build --filter=@yt-agent/agent-worker
node --env-file=.env --env-file=.env.worker apps/agent-worker/scripts/verify-sandbox.mjs --office
```
