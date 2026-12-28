# YT Agent 聊天附件

选择、粘贴或拖入的文件只保留在浏览器草稿中。点击发送后，API 校验会话归属并签发 10 分钟有效的 PUT 地址。浏览器直接上传到私有 OSS，提交提问时只带附件 ID。每条消息最多 8 个文件，合计 50 MB。支持 XLSX、DOCX、PPTX、PDF、UTF-8 编码的 CSV 和 TSV、PNG、JPEG、WebP，以及合计不超过 128 KB 的 UTF-8 文本（TXT、Markdown、JSON、日志）。

- API 核对对象大小，按文件类型检查文件头、Office 中央目录或文本编码，并按发送顺序将附件绑定到消息。同一附件 ID 只能绑定一次。
- 历史消息返回附件元数据。图片预览经 API 验证归属后跳转到 5 分钟有效的签名地址。
- Worker 根据消息 ID 读取附件元数据。Pi 快照使用 `attachment:序号` 引用用户图片，续聊时根据 Pi 当前上下文恢复。未启用沙箱时仅支持图片和小文本（含 CSV、TSV，文本合计 128 KB），文本会直接进入模型上下文。
- 删除聊天时，PostgreSQL 在同一事务中登记待删除对象。Worker 每 30 秒检查一次，失败后退避重试。对刚创建的对象还会在创建满一小时后复查，处理迟到的上传。未绑定的上传 24 小时后清理。积压和重试次数可查询 `agent.oss_deletions`。

## OpenAI 和千问联网搜索

OpenAI 和百炼千问（如 `qwen3.7-plus`、`qwen-plus`）可通过各自的 Responses 接口按需调用原生 `web_search`。例如在上一轮明确公司后，追问「最近还有物流招标可以报名吗？」即可。聊天中显示搜索进度，回复保留可点击来源。千问未给出引用或正文链接时，最多补充 5 条百炼返回的相关搜索结果。FC 沙箱网络权限不变。

实际检索会将查询词提交给搜索服务，并可能产生额外费用。不要在检索词中包含敏感资料。可在 Worker 环境中分别设置 `OPENAI_WEB_SEARCH=false` 或 `QWEN_WEB_SEARCH=false` 并重启 Worker。千问关闭搜索后使用原有 Chat Completions 接口。自定义千问代理默认关闭搜索，确认代理支持 Responses 和原生搜索后可设置 `QWEN_WEB_SEARCH=true`。

- 工具选择按当轮指令调整。单独询问时间时仅用时间工具，明确要求离线时禁用网页检索。文件任务默认离线，明确需要实时资料时可先搜索再制表。其余任务由模型按需选择。
- 来源核对会区分检索返回的网址和回答中未匹配的网址。Worker 的 `WEB_VERIFY_HOSTS` 设为逗号分隔的完整域名后，可读取本轮检索命中的指定 HTTPS 网页。默认不读取网页正文。每轮最多 3 页，每页最多 1 MB、4.5 秒，不跟随重定向，不向模型转发网页正文。
- 核对范围限于回答中的日期、书名号内的标题，以及表格预览中的标题、版本和日期等字段。正文匹配只表示找到了相应文字，无法证明全部信息真实、属于同一条公告或仍在有效期内。未读到原文或字段不匹配时标注未核实。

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
- 联网制表后，聊天预览直接来自已交付的 XLSX、CSV 或 TSV，展示首张可见表的前 6 行和前 10 列。Worker 对照文件摘要，检索服务提供来源时，拒绝预览内不在来源中的超链接。链接匹配不能证明网页中的每个字段已核实。
- 超过 500 KB 的 PDF 在沙箱内尝试精简嵌入字体。对 Noto Sans SC 先修正字形映射，再对照压缩前后的文字和页面渲染。签名、加密或超过 40 页的文件跳过。
- 可以试试「请用 Python 生成 1000 条模拟物流订单，按省份统计总运费、平均运费和订单数，展示表格并提供 CSV 下载」。表格默认使用带 UTF-8 BOM 的 CSV。其他格式取决于沙箱可用的生成工具。
- 启用沙箱时，Pi 收到本轮文件名和编号路径，图片仍交给视觉模型。第一次调用沙箱工具时，Worker 从私有 OSS 逐个导入到 `/home/user/inputs/1.xlsx` 等路径。同名文件不会覆盖，OSS 密钥和签名地址不会传入沙箱。命令和工具返回的文本可能进入模型上下文和快照。
- 跨轮修改时，`import_history_file` 按编号将历史附件副本导入新实例的 `/home/user/history/`。仅列出相同租户、用户和当前会话路径中最近的 24 份已绑定附件，含用户上传和 AI 交付的文件。每轮最多另取 8 份、合计 50 MB。修改后另存并交付，原文件保留。未交付的文件随沙箱销毁。
- 读写文件遇到暂时性网络错误时，对安全的操作最多重试两次。上传响应丢失时按原对象键核对内容。不会自动重放整轮生成或任意命令。模型可依据工具报错修正参数，连续三次失败后，下一次请求停止提供工具。
- 多人使用需要服务端提供独立身份。开发页面共用 `DEV_TENANT_ID` 与 `DEV_PRINCIPAL_ID`，不同浏览器会共享聊天和附件。生产模式不接受该开发身份。接入真实登录前请勿对多人开放。
  -扫描件的 OCR、加密文件和旧版 XLS、DOC、PPT 暂不支持。

### Pi Skills

配置 FC 后可随消息上传订单 CSV（UTF-8，含「省份」「运费」两列），询问「按省份统计订单数、总运费和平均运费，提供 CSV 下载」。Pi 会向模型列出可用技能，由模型按需读取。也可在消息开头指定技能，示例为 `/skill:freight-summary 按省份汇总并提供下载`。

- 内置技能位于 `packages/pi-adapter/skills/<name>/SKILL.md`，使用 Pi 的 `name`、`description` 和可选的 `disable-model-invocation: true`（仅手动调用）。名称与目录一致，例如 `freight-summary`。只发布已审查的技能，工具权限由服务端白名单决定。
- Pi 的 `read` 通过 `/home/user/skills/<name>/` 读取说明与 `references/` 参考资料，不创建沙箱。显式命令通过 Pi 输入扩展从同一份清单加载。新一轮需重新读取或指定技能。
- 读取技能说明后，下一次 `bash` 执行前按需同步该技能的 `scripts/` 与 `assets/` 到同名沙箱目录。仅使用普通文件，文件名使用字母、汉字、数字、连字符、下划线和扩展名。脚本只在 FC 执行，成品仍由 `publish_file` 交付。
- 新增技能后重新构建并重启 Worker。普通测试使用模拟模型和沙箱。手动执行 `node --env-file=.env --env-file=.env.worker apps/agent-worker/scripts/verify-sandbox.mjs --skills` 会创建一个计费实例，使用模拟 CSV 验证真实工具链，结果只回读到内存。

### 沙箱模板与办公环境

`packages/pi-adapter/sandbox-template` 负责构建、发布和验证沙箱模板。`packages/pi-adapter/src/sandbox` 负责在对话中创建和销毁沙箱实例、执行工具及交付文件。

v3 使用多阶段构建。从杭州 `code-interpreter-v1:v0.0.52` 选取数据分析和绘图库，与离线办公包一起装入 Python 3.13 Slim。两个基础镜像都用摘要锁定。首次构建仍要下载完整的杭州解释器，推送到 GHCR 的只有精简后的运行环境。项目源码、用户文件和仓库凭据不进入镜像。

沙箱通过 Pi 的 Bash 工具调用 Python，适用于 Office、PDF、中文图表和常规数据分析。精简版不包含完整代码解释器的 Jupyter、Node.js、OpenCV、SciPy 等工具。请在项目根目录执行。

```sh
template_dir=packages/pi-adapter/sandbox-template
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
