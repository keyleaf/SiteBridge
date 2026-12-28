# SiteBridge 开发指南

[安装与使用](README.md) · [开发规则](AGENTS.md) · [开发待办](需求草案.md)

## 架构

AI 客户端通过标准输入输出启动 MCP 服务。MCP 服务通过本地 Unix 套接字（macOS、Linux）或命名管道（Windows）连接 Native Host。Chrome 启动 Native Host，通过 Native Messaging 将请求交给扩展后台。扩展核对站点权限，在匹配的浏览器页签中执行请求。

| 环节 | 代码入口 |
| --- | --- |
| MCP 握手、工具列表与调用 | [src/mcp.mjs](src/mcp.mjs) |
| 本地通信、Chrome 消息转发 | [src/native-host.mjs](src/native-host.mjs) |
| 工作空间选择、授权与请求分发 | [extension/handlers.js](extension/handlers.js) |
| 站点概览与用途说明 | [extension/site-overview.js](extension/site-overview.js)、[shared/site-guide.js](shared/site-guide.js) |
| 安装、Chrome 注册与失败回滚 | [scripts/install-host.mjs](scripts/install-host.mjs) |

站点工具、说明和认证规则按工作空间和站点 ID 独立保存。构建时不加载内置业务接口。工具定义由 [shared/tool-schema.js](shared/tool-schema.js) 校验，通过 `call_site_tool` 调用。已迁移配置中的来源字段只记录历史信息，不参与工具选择。

## 发布正式版本

1. 确认 `package.json`、`package-lock.json` 和 `extension/manifest.json` 的版本一致，提交并推送目标代码。
2. 在目标提交上执行以下命令。标签必须为 `v主版本.次版本.修订号`，例如 `v0.28.0`。

```bash
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "SiteBridge $tag"
git push origin "refs/tags/$tag"
```

3. 在 [Actions](https://github.com/keyleaf/SiteBridge/actions/workflows/release.yml) 查看构建。四个目标平台分别构建、运行安装测试并解压试装。全部通过后，工作流使用 GitHub 自带的令牌创建 Release，上传以下文件。

| 文件后缀 | 适用平台 |
| --- | --- |
| `macos-arm64.tar.gz` | Apple 芯片 Mac |
| `macos-x64.tar.gz` | Intel Mac |
| `linux-x64.tar.gz` | Linux x86-64 |
| `windows-x64.zip` | Windows x64 |
| `SHA256SUMS` | 四个安装包的 SHA-256 校验值 |

Windows x64 的在线更新和发布试装均调用 .NET 的双参数 `ZipFile.ExtractToDirectory`。修改解压逻辑后，先用 Windows x64 手动构建验证程序内更新和分发包试装。

在 Actions 中选择 Release SiteBridge → Run workflow 可试打包并下载构建产物，不创建 Release。普通分支推送不触发发布。如果构建失败，先查看失败步骤。若发布中断，重试前检查 Releases 是否已有同名草稿或已发布版本，工作流不会覆盖已有 Release。

## 从源码安装

源码构建需要 Node.js 24 或更高版本和 npm。GitHub Actions 使用 24.x，本机已验证 24.22.2。构建会将当前 Node 可执行文件复制到分发包中。Windows 请使用 x64 版 Node.js 和命令提示符。

使用 nvm 时，可先运行 `nvm use 24` 切换当前终端的版本。解压 [GitHub 源码](https://github.com/keyleaf/SiteBridge/archive/refs/heads/main.zip)，在包含 `package.json` 的项目根目录依次执行：

```bash
node --version
npm ci
npm run build
npm run install:host
```

安装成功后，回到[加载 Chrome 扩展](#加载-chrome-扩展)。更新时换用新版源码，重复上述命令，再按[更新说明](#更新)重载扩展并重连客户端。

## 手动安装

需要桌面版 Google Chrome 和支持本地 MCP 服务（stdio）的 AI 客户端。已在 Apple Silicon Mac 和 Windows x64 验证，Linux 待实机验证。用运行 Chrome 的账号安装，无需管理员权限。

### 安装桥接程序

在 [GitHub Releases](https://github.com/keyleaf/SiteBridge/releases) 查找与你的系统和处理器匹配的分发包。**没有对应版本，或只有 Source code？** 请按[从源码安装](#从源码安装)操作，完成后继续下一步。

分发包已内置 Node.js。请先完整解压。

- Windows x64 双击 `install.cmd`，成功后按任意键关闭。
- macOS 和 Linux 在解压目录打开终端，运行 `./install.sh`。

看到「Native Host 已注册」后，程序已安装到 `~/.site-bridge/`。记下终端显示的扩展目录和 MCP 启动命令。

### 加载 Chrome 扩展

1. 打开 `chrome://extensions`，启用「开发者模式」。
2. 点击「加载已解压的扩展程序」，Windows 在地址栏输入 `%USERPROFILE%\.site-bridge\extension`，macOS 和 Linux 选择 **`~/.site-bridge/extension/`**。在 macOS 选择窗口按 `Command + Shift + G` 可粘贴路径，Linux 按 `Ctrl + H` 可显示隐藏目录。
3. 点击 Chrome 工具栏中的 SiteBridge 图标，在「概览」点击「检查连接」。

### 配置 AI 客户端

Windows 安装目录为 `%USERPROFILE%\.site-bridge`。安装器生成的 `config\mcp-config.json` 已包含当前用户的绝对路径。

**Codex CLI（Windows PowerShell）**

```powershell
codex mcp add site-bridge -- "$env:USERPROFILE\.site-bridge\bin\node.exe" "$env:USERPROFILE\.site-bridge\runtime\mcp.mjs"
codex mcp list
```

**Codex CLI（macOS、Linux）**

```bash
codex mcp add site-bridge -- "$HOME/.site-bridge/bin/mcp.sh"
codex mcp list
```

**其他客户端** 在 MCP 设置中添加本地服务：

| 设置 | 填写内容 |
| --- | --- |
| 名称 | `site-bridge` |
| 传输方式 | `stdio` |
| 启动命令 | Windows 使用 `bin\node.exe` 的完整路径，其他系统使用 `bin/mcp.sh` 的完整路径 |
| 参数 | Windows 填一个参数，即 `runtime\mcp.mjs` 的完整路径，其他系统留空 |

使用 JSON 配置时，从 `~/.site-bridge/config/mcp-config.json` 复制 `site-bridge` 条目，合并到客户端的 `mcpServers` 中，保留其他服务。安装器只生成示例，每个客户端需单独配置。

连接完成后，调用 `bridge_status`，确认返回 `connected: true`，然后[添加站点](README.md#3-交给-ai-使用)。

`version` 是 Chrome 扩展版本，`mcpVersion` 是当前 MCP 服务版本，`nodeVersion` 是运行该 MCP 进程的 Node.js 版本（如 `v24.24.0`）。更新后若扩展与 MCP 版本不同，或旧会话缺少新增字段，请重连 MCP 后再检查。

## 更新

**不要先卸载扩展**，移除扩展会清除本地站点配置。

### 在管理页更新

Chrome 启动、扩展重载或本地服务重连后，以本地服务首次就绪为触发点。新增 MCP 会话也会触发检查，包括同一客户端新开的会话。断开连接、重复上报状态和普通业务调用不触发，不设置定时任务。

自动检查共用 5 分钟间隔，从上次检查发起时计算，失败也计入。时间戳保存在本机，跨日或重启不会重置。间隔结束后等下一次连接事件再检查。点击右上角「检查更新」可跳过间隔，同时刷新检查时间。并发检查共用一次请求，确认前不会下载安装包。

1. 保存编辑内容，等业务调用结束。点击任意页面右上角的「检查更新」图标，核对当前版本和最新版本，点击「立即更新」并确认。绿点表示有新版。
2. 本地服务重新核对版本和 GitHub 提供的 SHA-256，下载对应系统和架构的完整安装包，校验后只替换有变化的组件。应用内更新保留 Chrome 注册、配置、通信密钥和日志。
3. 安装成功后扩展自动重载。若右上角出现橙点，点击更新图标查看提示。若提示 MCP 服务已更新，请在 AI 客户端重连 MCP。
4. Windows 更换内置 Node.js 时，独立更新程序接管安装。桥接服务交接后退出。更新程序立即检查占用进程，仅强制结束可执行文件为安装目录下的 `bin/node.exe` 且入口为同目录树下 `runtime/native-host.mjs` 或 `runtime/mcp.mjs` 的进程。确认进程已退出后才替换文件。无法确认占用者时停止更新，请关闭占用程序再重试。替换失败时安装器尝试回滚。更新后重连 MCP，无需修改启动命令。

旧版更新器仍可能提示手动运行 `install.cmd`。首次迁移遇到该提示时，退出 Chrome 和使用 SiteBridge 的客户端后按提示安装一次。

### 手动更新

旧版没有检查入口、本地服务不可用或在线更新失败时，请按以下步骤操作。

1. 断开 MCP 连接。Windows 还需完全退出 Chrome 和占用桥接程序的 AI 客户端。使用新版分发包或源码重新执行[安装桥接程序](#安装桥接程序)的步骤。
2. macOS 和 Linux 旧版用户只需改一次启动路径，将客户端中的 `~/.site-bridge/mcp.sh` 改为 `~/.site-bridge/bin/mcp.sh` 对应的绝对路径。已使用新路径可跳过。
3. 在 `chrome://extensions` 重新加载 SiteBridge（Windows 先重新打开 Chrome），再重连 MCP，按[快速上手](README.md#3-交给-ai-使用)检查连接。

若使用上面的 Codex CLI 默认配置，可运行 `codex mcp remove site-bridge` 后重新[添加服务](#配置-ai-客户端)。有自定义参数或环境变量时，只修改原配置里的启动路径。

## 卸载

1. **先备份。** 只需部分站点和工具，可用本地导出。要保留固定凭据和订阅，请使用加密个人备份，点击「立即同步」，确认成功后另存备份链接及密码。[了解备份范围](#导入导出备份与分享)
2. 在各 AI 客户端移除服务。Codex CLI 执行 `codex mcp remove site-bridge`。
3. 在 `chrome://extensions` 移除 SiteBridge，然后退出 Chrome。若多个 Chrome 配置文件共用安装，请先分别备份和移除扩展。
4. Windows 使用下方 PowerShell 命令移除当前用户的注册项。macOS 和 Linux 在文件管理器中找到下表对应的注册文件。确认 `path` 指向本次安装的 `native-host.sh` 后，仅将该文件移至废纸篓。
5. 如需保留日志，先另存 `~/.site-bridge/logs/`。检查没有其他要保留的文件后，将 `~/.site-bridge/` 移至废纸篓。云端备份和分享仍会保留。

| 系统 | Chrome 注册文件 |
| --- | --- |
| macOS | `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.chrome_mcp_bridge.host.json` |
| Linux | `~/.config/google-chrome/NativeMessagingHosts/com.chrome_mcp_bridge.host.json` |

Windows 卸载时，仅当注册项指向本次安装的清单才删除该默认值。

```powershell
$key = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.chrome_mcp_bridge.host'
if ((Get-Item $key).GetValue('') -eq "$env:USERPROFILE\.site-bridge\config\com.chrome_mcp_bridge.host.json") {
  reg.exe delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.chrome_mcp_bridge.host" /ve /f /reg:64
}
```

## 常见问题

| 问题 | 处理方法 |
| --- | --- |
| Windows 提示文件占用 | 完全退出 Chrome 和 MCP 客户端后重试，保留原安装目录和扩展。 |
| 找不到 `install.sh` 或 `install.cmd` | 检查是否下载了源码包，参阅[从源码安装](#从源码安装)。 |
| 安装提示权限不足 | 确认分发包可信且缺少执行权限后，在解压目录运行 `chmod u+x install.sh node` 再安装。 |
| Chrome 显示桥接未连接 | 确认扩展已启用，注册文件中的路径指向 `bin/native-host.sh`（Windows 为 `bin\native-host.cmd`）。路径错误时重新安装并重载扩展。 |
| AI 找不到工具 | 检查启动命令是否为绝对路径。核对 `config/mcp-config.json` 的 command 和 args，修改后重连。 |
| 找不到站点 | 检查工作空间、站点启用状态和 Chrome 网站访问权限。 |

## 开发与构建

管理界面使用 Vue 3、Element Plus 和 Vite。`npm run dev` 仅用于页面布局开发，真实授权、登录态和 Native Messaging 需要在扩展中验证。`npm run build` 生成 `dist/`，包含当前平台与架构的 Node、安装脚本、`extension/` 和 `runtime/`。请在对应平台构建分发包。

分发时保留整个 `dist/` 及文件执行权限。安装器读取 `release.json`，检查平台、架构和 Node 版本，生成包含绝对路径的启动脚本、客户端配置示例和 Chrome 注册文件。安装时先暂存新文件，若替换或注册失败则恢复原文件。旧版根目录中的启动脚本、Node 和配置示例随升级迁移，客户端设置需单独更新。

## 本地文件

```text
~/.site-bridge/
├── bin/             node、mcp.sh、native-host.sh
├── runtime/         mcp.mjs、native-host.mjs
├── extension/       Chrome 实际加载的扩展
├── config/          mcp-config.json 配置示例
├── logs/            调用日志，运行后生成
└── bridge.sock      桥接通信文件，运行时创建
```

Windows 的 `bin` 包含 `node.exe` 和 `native-host.cmd`，使用命名管道，无 `bridge.sock`。Chrome 注册清单和本机管道密钥 `pipe.key` 位于 `config`，请勿分享密钥。

站点、工作空间和认证配置保存在 Chrome 的扩展存储中。**只复制安装目录无法备份这些配置。**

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

Vue 通过后台消息接口读写数据。Element Plus 提供表单、下拉框、表格、树、对话框和加载反馈。

## 验证

```bash
npm test
npm run test:ui
```

浏览器测试需安装 Chrome，默认使用 `chrome` channel；可通过 `PLAYWRIGHT_CHANNEL` 指定其他已安装通道。测试使用隔离浏览器会话、真实后台存储处理器与内存数据，不读取个人浏览器配置，不调用真实业务接口。

后台测试覆盖数据隔离、授权、钩子与脚本、导入导出、备份合并、恢复和订阅等行为；UI 回归覆盖目录导航、保存、弹窗取消、主题语言、权限开关、分享页切换和导出预览。真实 GitHub OAuth／Gist 网络及真实网站登录态仍需在重载扩展后联调。

## MCP 工具发现与调用

MCP 初始化时通过固定的 `instructions` 引导客户端查看 `site_overview`。工具描述按工作空间列出已授权且启用的站点，AI 默认工作空间置顶，其余空间保持原顺序。名称、地址和用途各占一行。网站说明的 300 字限制仅在编辑时生效，概览会完整展示已有说明。目录会随工具列表发送给已连接的客户端，请避免在网站说明中填写敏感信息。调用 `site_overview` 可读取最新目录，后续调用使用所属工作空间的 `workspaceId` 和 `siteId`。客户端是否立即展示或刷新描述取决于其工具发现机制。

站点发现分为两个入口：`list_authorized_sites({workspaceId?, q?, groupId?, offset?, limit?})` 只查询一个空间，省略 ID 使用 AI 默认空间；`search_authorized_sites({q, offset?, limit?})` 跨所有空间定位候选。后续操作使用结果中的 `workspaceId`。单空间列表不接受空间名称或 `allWorkspaces`，跨空间搜索不接受空间选择参数。

1. 用 `list_site_tools` 搜索站点工具摘要，再用 `get_site_tool` 读取目标工具的完整定义。
2. 调用 `call_site_tool` 时，在顶层传入 `workspaceId`、`siteId` 和工具本地名称 `name`。`arguments` 只放工具定义要求的业务参数。
3. 工具参数使用 JSON Schema。单次请求可定义为 API 工具，动态处理使用请求前或响应后钩子，多步请求使用 JavaScript 脚本。

### 网站说明

网站说明（`guide`）最多 300 字，只概括站点的业务用途和主要功能。不要写入认证信息、接口参数或操作步骤。单项工具的使用条件和限制写入 `notes`。新站点经用户确认分析、明确用途后，随首批工具通过 `save_site_tools` 保存 `guide`。写清业务对象和操作。自然融入业务关键词、常用别称和缩写，只使用与已确认功能相关的说法，避免堆砌。必要时注明环境或只读范围。例如“查询测试环境的构建日志、触发持续集成（CI）构建、下载制品”。依据不足先省略，不凭站名猜测。分批生成结束时核对整站能力，避免只描述最后一批工具。

## 工作空间与站点

- 在站点页「更多」中批量授权、启用、停用、移动或删除。订阅空间仅支持授权与本地启停。删除会清理选中站点的配置和本地凭据，保留分组。
- 导入或订阅后可立即授权，也可稍后处理。Chrome 按协议和主机名授权，同一主机的不同端口、路径及其他空间的匹配站点也会受影响，请核对 Chrome 的授权提示。授权不会登录网站或重新启用手动停用的站点。

- 工作空间隔离站点配置，AI 默认空间与管理页浏览空间独立。条目使用工作空间 ID 与条目 ID 共同定位。左下角切换器以 AI 标签标明默认空间，以订阅标签标明来源；订阅完成及其他管理页变更后及时刷新空间列表。
- 站点与分组以卡片展示，支持多级分组、拖拽排序、移入及拖到站点上创建分组。站点卡片右上角可一键复制 AI 定位信息，包含空间与站点名称、地址，以及 workspaceId、siteId；粘贴到 AI 对话即可明确目标。
- 订阅内容只读，支持本地空间别名、范围选择、更新预览及复制为本地内容。
- 本地服务连接成功或 MCP 客户端新连接时自动检查订阅，独立于软件更新共用一个 5 分钟间隔。仅在已有 GitHub API 访问权限时读取每个 Gist 的最新提交版本，同一来源只查一次，无需登录或解密。单个来源检查失败时保留已有提醒，不弹窗。
- 自动检查和手动读取订阅源共用计数。连续两次返回 HTTP 404 后，「我的订阅」显示「订阅源不可用」并撤下该订阅的更新提醒。源可能已删除或当前无权访问。超时、403 等错误不会触发提示，并会中断尚未达到两次的计数。已标记的订阅在成功读取来源版本后恢复。手动检查不改变自动检查间隔。
- 状态仅保存在本机，不改变已订阅的站点、工具和更新记录。可重试「检查更新」，也可通过原有「取消订阅」保留或删除内容。
- 「分享」菜单和「我的订阅」页签用绿点表示有更新，橙点表示订阅源不可用。两种状态并存时优先显示绿点，处理完更新后显示橙点。点击对应订阅的「有更新」或「检查更新」可随时读取最新内容、预览并确认，确认前不会修改配置。提醒按整个分享源的版本判断，仅订阅部分内容时，范围外变更也可能触发提醒。
- 中文、英文及跟随系统／浅色／深色主题使用共享页面配置。

配置保存在 `chrome.storage.local`，通过 `revision` 检查并发修改。站点配置没有本地历史或撤销版本。

## 请求与认证

- 网站授权由 Chrome 管理；Cookie、书签读取权限在设置中独立开启。浏览器自动携带 Cookie 不依赖 Cookie 读取权限。
- 接口请求统一在网站页签中执行。复用匹配页签，缺少时自动后台打开并等待最多8秒加载。自动打开的页签加入所在窗口的 SiteBridge 分组，首次创建分组时默认折叠；跳转到站点范围外时提示完成登录。动态认证按调用实时读取。文件仍由 Chrome 下载功能交付。

### 接口重定向

站点 API、临时请求和脚本请求都校验初始地址的协议、主机、端口和路径。所有方法统一使用 Fetch 的 `redirect: "follow"`，由浏览器处理后续跳转。SiteBridge 不逐跳检查站点范围，也不为跳转目标单独申请授权。文件下载仍由 Chrome 下载机制处理。

**跨站风险**：307、308 跳转可能把原请求方法和请求体发送到其他站点，包括表单数据或业务指令。浏览器跨源跳转时会移除标准 `Authorization` 头，但自定义头（如 `X-Token`）仍可能被转发。只向可信接口提交敏感数据，避免让不可信输入控制跳转目标。

页面的 CSP 和 CORS 仍可能阻止请求或读取响应。读取失败不代表写操作未执行，应先核对结果再决定是否重试。GitHub Actions 日志若受普通仓库页的 CSP 限制，可激活对应 Actions 任务页后重新查询。

### Cookie 登录与 CSRF

浏览器自动携带登录 Cookie，不会自动补齐所有网站要求的 CSRF 请求头。站点分析需根据实际写请求确认来源和附加方式：单次 API 使用 beforeRequest 动态读取 Cookie 后设置请求头；脚本通过 ctx.cookies.get(name,path) 和 ctx.request({headers}) 完成同样处理；Jenkins crumb 等需先请求接口的机制使用脚本编排。框架不猜测站点规则，不缓存或写死 CSRF 值，不自动重试业务写入。Cookie 读取需要设置中的相应权限。HTTP 错误需保留可用的站点错误码，不能把普通 403/422 一律当作登录失效。

2026-12-14 已修正本机 LCRJ Rancher 的六个 v3/Steve 创建、更新和删除工具：写前动态读取 CSRF Cookie，按 Rancher 页面实现解码后附加 x-api-csrf，并请求 JSON；错误保留 InvalidCSRFToken 等具体错误码。Steve 更新已通过同内容 Deployment 更新验证，generation 和就绪副本数未改变；创建、删除及 v3 写工具只完成离线验证，未为测试创建或删除业务资源。该修改属于本机站点配置，仓库的生成指引负责提示后续分析补齐对应规则。

## 图片与下载

专用 API 工具可将 response.format 设为 image，读取最大 4MiB 的 PNG、JPEG、GIF、WebP 或 BMP。MCP 返回图片内容，支持图片的客户端可直接查看。完整签名附件链接可通过 beforeRequest 校验并设置 request.url，图片响应不支持 afterResponse。

站点脚本通过 ctx.download({url}) 发起附件下载，随后用 get_download_status 查询 downloadId。Chrome 下载完成后返回本地绝对路径、类型和大小，文件内容不经过 MCP。先在设置中开启文件下载权限。文件保存在 Chrome 配置的下载目录，同名自动区分；状态查询仅限当前浏览器会话内该工作空间、站点发起的下载。

下载脚本接口为 ctx.download({url,method?,headers?,body?,filename?})。method 支持 GET/POST，body 为已序列化字符串，filename 为不含目录的建议文件名；下载目录使用设置中的子目录。URL 和请求头经过站点范围校验，不能手动设置 Cookie、Referer 等浏览器受限头。API 工具可用 response.format:file，允许 beforeRequest，文件响应不能配置 afterResponse。Chrome 处理重定向和安全拦截，返回 interrupted 时查询错误并报告，不自动重试。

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

#### 分享说明与更新记录

- 新建或编辑分享时可填写分享说明（最多 500 字），编辑时回填。选择发布范围后可填写本次更新说明（最多 1000 字），每次默认留空。保存站点工具后仍需手动发布分享。
- 「自动生成更新说明」在本地比较上次发布快照与当前勾选内容，按工作空间、站点和工具名列出新增、修改、移除。首次发布按全部新增处理。生成草稿可编辑，超长时会提示省略。不会复制脚本正文或参数值，也不调用 AI。发布前请核对名称及说明是否适合分享。
- 首次订阅时可阅读用途，更新预览先展示尚未应用的发布说明，再显示所选范围的实际变更统计。说明覆盖整个分享源。确认后可在「我的订阅」中查看「更新记录」，包括跳过版本的说明。未填更新说明不占条数。
- 分享文件在 `payload.shareInfo` 中可选保存 `description` 与最近 10 条非空 `history`（最新在前）。加密分享将它们与配置一起加密。自动检查仅读取提交版本。旧分享缺少这些字段仍可读取；使用严格校验旧格式的客户端需先升级才能读取带说明的分享。

个人备份仅支持加密 Gist。设置备份密码后，点击「立即同步」才会上传。浏览器重启后需要重新解锁。旧明文 Gist 不参与发现、绑定和恢复。新建分享和普通配置导出可选择加密。导入或订阅加密内容时需先解锁，订阅更新可在当前浏览器会话复用密码。自己创建的分享密码保存在当前 Chrome 配置中，并随加密个人备份恢复。

## 调用日志

### 记录范围

管理页的「调用日志」实时显示 MCP 调用摘要。「工具」记录外层入口（如 call_site_tool），「站点工具」独立展示实际执行的工具名，无关联时显示「—」。列表与详情统一使用「客户端」，优先显示 MCP 握手提供的 title，其次使用 name，缺少名称时显示「未知客户端」，不重复展示名称项。详情同时展示「客户端版本」和「客户端会话 ID」；该 ID 标识本次 MCP 连接，不是 AI 对话编号，不能据此识别模型或对话标题。客户端身份由客户端上报，不由 SiteBridge 推断，底层仍分别保存 name 和 title。

日志的工作空间按调用范围记录：bridge_status、search_bookmarks 等全局工具显示「—」；单空间调用记录显式指定或默认使用的工作空间；`search_authorized_sites` 和 `site_overview`显示「跨工作空间」，不归入默认空间。历史日志不回填。

调用日志失败详情包括错误说明、HTTP 状态（若可用）、参数校验位置和处理建议，保留完整调用参数；加密暂未启用。

### 查询与保留

内置 MCP `query_call_logs` 可只读查询本机日志，默认最近 20 条、最多 100 条，按时间倒序分页（offset/limit、total/hasMore）。支持 Unix 毫秒时间范围 startTime/endTime（含边界）、workspaceId/siteId、外层 tool/实际 siteToolName、状态、错误码、客户端关键词 client、连接会话 clientSessionId、最小耗时 minDurationMs 和关键词 search。精确 id 查询可结合 includeArguments:true 查看完整参数，默认摘要不返回参数；省略 workspaceId 查询全部空间，站点 ID 需结合空间区分。该工具由 Native Host 读取 SQLite，无需站点页签；查询自身不写调用日志，不提供任意 SQL 或清空能力。日志只反映 SiteBridge 调用耗时，不代表模型等待时间，日志中的文本仅作分析数据。更新后需要重启本地桥接和客户端 MCP 连接。

日志支持搜索调用方名称、版本、会话 ID、调用工具、站点工具、工作空间和站点，支持按结果筛选，以及查看耗时、错误说明、错误码、阶段和完整调用参数。调用参数按原值明文保存。日志保存于本机 ~/.site-bridge/logs/mcp-calls.sqlite，采用 SQLite 存储，默认保留 30 天，可在设置中调整（1～3650 天）。时间与状态查询使用索引，搜索和分页由数据库执行。页面每次读取 50 条，查看日志需要本地桥接连接。

[日志存储实现](src/mcp-call-log.mjs) 使用本机日期和 SQLite 中的清理标记。

- 本地服务就绪或 MCP 客户端新连接时触发清理，两个事件共用本机自然日标记，每天只自动清理一次。重启不重置标记。当天没有连接事件就不自动清理，普通调用和日志查询均不检查清理日期。
- 修改保留天数并保存时立即按新值清理，即使当天已清理。设置、清理日期与删除操作在同一事务中提交。只删除早于清理时刻减去保留天数的记录，每天按 24 小时计算。
- 「清空日志」经确认后删除全部记录并重建日志表，保留天数设置不变。旧日志不自动回填。手动更新桥接程序后需重载扩展、重连 MCP，已有进程不会自动加载新代码。
