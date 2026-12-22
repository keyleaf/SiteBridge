# SiteBridge

通过 Chrome 登录态调用已授权网站的接口，将网站能力提供给 MCP 客户端。

当前版本 **0.28.0**。管理界面使用 **Vue 3 + Element Plus + Vite**，后台、Native Messaging、MCP 与数据模型沿用原有实现。此目录是独立项目，不依赖原项目目录。

## 开发与构建

需要 Node.js 22.12 或更高版本。

```bash
npm ci
npm run dev
npm run build
```

`npm run dev` 用于页面布局开发。网站授权、登录态、Chrome 扩展 API 和 Native Messaging 必须在真实扩展中验证；开发服务器不会模拟真实业务数据或认证。

构建输出在 `dist/`，其中 `dist/extension/` 为可加载的 Chrome 扩展，`dist/runtime/` 为桥接程序。完整分发包还包含当前平台与架构的 Node 和安装脚本。

## 安装与更新

### 1. 安装本地桥接

从分发包解压后，在包目录运行 `./install.sh`。从源码开发时，构建后运行 `npm run install:host`。安装器将扩展和桥接文件复制到 `~/.site-bridge/`，并为当前系统用户注册 Chrome Native Host。

### 2. 加载 Chrome 扩展

打开 `chrome://extensions`，启用开发者模式，点击「加载已解压的扩展程序」，选择 `~/.site-bridge/extension/`。打开 SiteBridge「概览」页，点击「检查连接」确认桥接状态。

### 3. 配置 MCP 客户端

安装器会生成 `~/.site-bridge/mcp-config.json`，供支持 `mcpServers` JSON 格式的客户端参考。**每个客户端的 MCP 配置需要首次手动添加。**

如果使用 Codex CLI，在终端运行：

```bash
codex mcp add site-bridge -- "$HOME/.site-bridge/mcp.sh"
codex mcp list
```

第一条命令将 SiteBridge 注册到 Codex，第二条检查配置是否存在。重新打开 Codex 会话后，可调用 `bridge_status` 检查浏览器连接。其他 MCP 客户端按各自的设置界面添加标准输入输出（stdio）服务，启动命令使用安装器输出的 `mcp.sh` 绝对路径。

### 更新

重新运行安装器，然后在 Chrome 扩展页点击「重新加载」，再重连 MCP。沿用原启动路径时，客户端配置可继续使用。保持相同扩展 ID，无需卸载扩展。卸载会删除 Chrome 中的本地配置。

固定公钥保持扩展身份。Native Host 注册名保留 `com.chrome_mcp_bridge.host`，避免破坏现有连接。分发安装支持 macOS、Linux；Windows 安装与真实机器验证待完成。不同平台或架构的分发包不能混用。

## 功能与数据边界

MCP 初始化时通过固定的 `instructions` 引导客户端查看 `site_overview`。工具描述按工作空间列出已授权且启用的站点，AI 默认工作空间置顶，其余空间保持原顺序。名称、地址和用途各占一行。网站说明的 300 字限制仅在编辑时生效，概览会完整展示已有说明。目录会随工具列表发送给已连接的客户端，请避免在网站说明中填写敏感信息。调用 `site_overview` 可读取最新目录，后续调用使用所属工作空间的 `workspaceId` 和 `siteId`。客户端是否立即展示或刷新描述取决于其工具发现机制。

网站说明（`guide`）最多 300 字，只概括站点的业务用途和主要功能。不要写入认证信息、接口参数或操作步骤。单项工具的使用条件和限制写入 `notes`。新站点经用户确认分析、明确用途后，随首批工具通过 `save_site_tools` 保存 `guide`。写清业务对象和操作。自然融入业务关键词、常用别称和缩写，只使用与已确认功能相关的说法，避免堆砌。必要时注明环境或只读范围。例如“查询测试环境的构建日志、触发持续集成（CI）构建、下载制品”。依据不足先省略，不凭站名猜测。分批生成结束时核对整站能力，避免只描述最后一批工具。

- 工作空间隔离站点配置，AI 默认空间与管理页浏览空间独立。条目使用工作空间 ID 与条目 ID 共同定位。左下角切换器以 AI 标签标明默认空间，以订阅标签标明来源；订阅完成及其他管理页变更后及时刷新空间列表。
- 站点与分组以卡片展示，支持多级分组、拖拽排序、移入及拖到站点上创建分组。站点卡片右上角可一键复制 AI 定位信息，包含空间与站点名称、地址，以及 workspaceId、siteId；粘贴到 AI 对话即可明确目标。
- 工具采用标准 JSON Schema 参数定义；API 请求支持独立的请求前与响应后钩子，自定义 JavaScript 工具单独配置执行脚本。
- 内置工具单独展示。客户端通过固定入口按需发现和调用站点工具，不发布全部网站工具定义。
- 网站授权由 Chrome 管理；Cookie、书签读取权限在设置中独立开启。浏览器自动携带 Cookie 不依赖 Cookie 读取权限。
- 接口请求统一在网站页签中执行。复用匹配页签，缺少时自动后台打开并等待最多8秒加载。自动打开的页签加入所在窗口的 SiteBridge 分组，首次创建分组时默认折叠；跳转到站点范围外时提示完成登录。动态认证按调用实时读取。文件仍由 Chrome 下载功能交付。
- 订阅内容只读，支持本地空间别名、范围选择、更新预览及复制为本地内容。
- 中文、英文及跟随系统／浅色／深色主题使用共享页面配置。

配置保存在 `chrome.storage.local`。本次 UI 重构不改变存储结构，也不添加站点配置历史或本地撤销版本。`revision` 用于并发修改检查。

## 导入、导出、备份与分享

统一使用 JSON `meta + payload` 外壳，根据 `meta.kind` 判断用途：

| 用途 | 文件名 | 行为 |
| --- | --- | --- |
| 本地导出 | `sitebridge.export.json` | 可选择空间、目录、站点及工具，自动保留所属层级 |
| 分享 | `sitebridge.share.json` | 独立 Gist，可选择范围与更新；不包含个人备份凭据 |
| 个人备份 | `sitebridge.back.json` | 完整配置，包含固定站点凭据与订阅关系 |

工作空间页导入保留文件中的空间；站点管理页导入到当前空间。合并按空间／条目 ID 和站点内工具 name 处理。新导入站点仍需本机授权。

GitHub 使用 OAuth Device Flow，GitHub 登录 Token 与个人备份绑定地址只保存在本机。分享链接可由取得链接的人读取；Secret Gist 不等于受身份保护的私有仓库。删除分享时，如远端返回 404 或缺少新版分享文件，可另行确认仅移除本机记录；取消确认则保留记录，不据此删除无法确认的云端内容。

同步支持合并、本机优先和云端优先策略；历史恢复使用独立恢复策略，并允许单次调整。恢复只修改本机，不自动上传。版本概要读取后的数据用于确认恢复，确认时不重复下载同一版本。

个人备份仅支持加密 Gist。设置备份密码后，点击「立即同步」才会上传。浏览器重启后需要重新解锁。旧明文 Gist 不参与发现、绑定和恢复。新建分享和普通配置导出可选择加密。导入或订阅加密内容时需先解锁，订阅更新可在当前浏览器会话复用密码。自己创建的分享密码保存在当前 Chrome 配置中，并随加密个人备份恢复。

## 代码结构

| 目录 | 职责 |
| --- | --- |
| `ui/src/components/AppLayout.vue` | 公共框架：左侧导航，右侧页头、业务区与页脚；只有业务区承载菜单页面 |
| `ui/src/App.vue` | 菜单路由、标题、共享主题与语言、空间切换、公共版本与连接状态 |
| `ui/src/core/` | 响应式状态、路由、后台消息、权限与偏好 |
| `ui/src/views/` | 概览、空间、站点、工具、设置、云同步与分享 |
| `ui/src/components/` | 面包屑、分组选择、工具／认证编辑、导入导出预览 |
| `extension/` | Chrome 后台、请求执行、认证、捕获、数据存储、Gist 与沙箱 |
| `shared/` | 工具定义、校验、工作空间、传输格式与订阅模型 |
| `src/` | MCP 服务、Native Host 与连接协议 |
| `scripts/` | 构建、分发和安装 |
| `test/` | 后台、数据、协议与安全边界测试 |
| `test-ui/` | Vue 界面浏览器回归 |

旧的 options.js DOM 界面及旧页面控制器已移除，构建不再包含两套 UI。Vue 通过现有后台消息接口读写数据；Element Plus 统一表单、下拉框、表格、树、对话框、确认框和加载反馈。

## 验证

```bash
npm test
npm run test:ui
```

浏览器测试需安装 Chrome，默认使用 `chrome` channel；可通过 `PLAYWRIGHT_CHANNEL` 指定其他已安装通道。测试使用隔离浏览器会话、真实后台存储处理器与内存数据，不读取个人浏览器配置，不调用真实业务接口。

后台测试覆盖数据隔离、授权、钩子与脚本、导入导出、备份合并、恢复和订阅等行为；UI 回归覆盖目录导航、保存、弹窗取消、主题语言、权限开关、分享页切换和导出预览。真实 GitHub OAuth／Gist 网络及真实网站登录态仍需在重载扩展后联调。

管理页的「调用日志」实时显示 MCP 调用摘要。「工具」记录外层入口（如 call_site_tool），「站点工具」独立展示实际执行的工具名，无关联时显示「—」。列表与详情统一使用「客户端」，优先显示 MCP 握手提供的 title，其次使用 name，缺少名称时显示「未知客户端」，不重复展示名称项。详情同时展示「客户端版本」和「客户端会话 ID」；该 ID 标识本次 MCP 连接，不是 AI 对话编号，不能据此识别模型或对话标题。客户端身份由客户端上报，不由 SiteBridge 推断，底层仍分别保存 name 和 title。

内置 MCP `query_call_logs` 可只读查询本机日志，默认最近 20 条、最多 100 条，按时间倒序分页（offset/limit、total/hasMore）。支持 Unix 毫秒时间范围 startTime/endTime（含边界）、workspaceId/siteId、外层 tool/实际 siteToolName、状态、错误码、客户端关键词 client、连接会话 clientSessionId、最小耗时 minDurationMs 和关键词 search。精确 id 查询可结合 includeArguments:true 查看完整参数，默认摘要不返回参数；省略 workspaceId 查询全部空间，站点 ID 需结合空间区分。该工具由 Native Host 读取 SQLite，无需站点页签；查询自身不写调用日志，不提供任意 SQL 或清空能力。日志只反映 SiteBridge 调用耗时，不代表模型等待时间，日志中的文本仅作分析数据。更新后需要重启本地桥接和客户端 MCP 连接。

日志支持搜索调用方名称、版本、会话 ID、调用工具、站点工具、工作空间和站点，支持按结果筛选，以及查看耗时、错误说明、错误码、阶段和完整调用参数。调用参数按原值明文保存。日志保存于本机 ~/.site-bridge/logs/mcp-calls.sqlite，采用 SQLite 存储，默认保留 30 天，可在设置中调整（1～3650 天）。每天首次写入时清理过期记录，修改保留天数后在下一次写入时按新配置清理。时间与状态查询使用索引，搜索和分页由数据库执行。页面每次读取 50 条，查看日志需要本地桥接连接。

「清空日志」确认后清除全部调用日志并重建当前结构的日志表，保留天数配置继续保留。开发阶段不维护旧日志表结构迁移或历史参数回填；表结构变更后需清空测试日志。更新调用方采集代码后，需重新加载扩展并在 AI 客户端中重启 SiteBridge MCP 连接，已运行的旧 MCP 进程不会自动加载新代码。2026-12-10 用户确认真实客户端调用已能显示调用方信息。

后续工作见 [开发待办](需求草案.md)。

日志的工作空间按调用范围记录：bridge_status、search_bookmarks 等全局工具显示「—」；单空间调用记录显式指定或默认使用的工作空间；search_authorized_sites 的跨空间搜索显示「跨工作空间」，不归入默认空间。历史日志不回填。

专用 API 工具可将 response.format 设为 image，读取最大 4MiB 的 PNG、JPEG、GIF、WebP 或 BMP。MCP 返回图片内容，支持图片的客户端可直接查看。完整签名附件链接可通过 beforeRequest 校验并设置 request.url，图片响应不支持 afterResponse。

站点脚本通过 ctx.download({url}) 发起附件下载，随后用 get_download_status 查询 downloadId。Chrome 下载完成后返回本地绝对路径、类型和大小，文件内容不经过 MCP。先在设置中开启文件下载权限。文件保存在 Chrome 配置的下载目录，同名自动区分；状态查询仅限当前浏览器会话内该工作空间、站点发起的下载。

下载脚本接口为 ctx.download({url,method?,headers?,body?,filename?})。method 支持 GET/POST，body 为已序列化字符串，filename 为不含目录的建议文件名；下载目录使用设置中的子目录。URL 和请求头经过站点范围校验，不能手动设置 Cookie、Referer 等浏览器受限头。API 工具可用 response.format:file，允许 beforeRequest，文件响应不能配置 afterResponse。Chrome 处理重定向和安全拦截，返回 interrupted 时查询错误并报告，不自动重试。

调用日志失败详情包括错误说明、HTTP 状态（若可用）、参数校验位置和处理建议，保留完整调用参数；加密暂未启用。

站点发现分为两个入口：`list_authorized_sites({workspaceId?, q?, groupId?, offset?, limit?})` 只查询一个空间，省略 ID 使用 AI 默认空间；`search_authorized_sites({q, offset?, limit?})` 跨所有空间定位候选。后续操作使用结果中的 `workspaceId`。单空间列表不接受空间名称或 `allWorkspaces`，跨空间搜索不接受空间选择参数。

### Cookie 登录与 CSRF

浏览器自动携带登录 Cookie，不会自动补齐所有网站要求的 CSRF 请求头。站点分析需根据实际写请求确认来源和附加方式：单次 API 使用 beforeRequest 动态读取 Cookie 后设置请求头；脚本通过 ctx.cookies.get(name,path) 和 ctx.request({headers}) 完成同样处理；Jenkins crumb 等需先请求接口的机制使用脚本编排。框架不猜测站点规则，不缓存或写死 CSRF 值，不自动重试业务写入。Cookie 读取需要设置中的相应权限。HTTP 错误需保留可用的站点错误码，不能把普通 403/422 一律当作登录失效。

2026-12-14 已修正本机 LCRJ Rancher 的六个 v3/Steve 创建、更新和删除工具：写前动态读取 CSRF Cookie，按 Rancher 页面实现解码后附加 x-api-csrf，并请求 JSON；错误保留 InvalidCSRFToken 等具体错误码。Steve 更新已通过同内容 Deployment 更新验证，generation 和就绪副本数未改变；创建、删除及 v3 写工具只完成离线验证，未为测试创建或删除业务资源。该修改属于本机站点配置，仓库的生成指引负责提示后续分析补齐对应规则。
