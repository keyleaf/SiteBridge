# SiteBridge

让 AI 通过 Chrome 访问你授权的网站，帮你查工单、看构建日志或下载附件。

适用于 macOS、Linux x64 和 Windows x64的 Google Chrome。AI 客户端需支持本地 MCP 服务。分发包自带 Node.js 24，无需单独安装。

[下载安装包](https://github.com/keyleaf/SiteBridge/releases) · [手动安装](DEVELOPMENT.md#手动安装)

## 1. 让 AI 安装

把下面这段话发给能在本机运行命令的 AI（例如 Codex）。如果 AI 无法操作本机，请按[手动安装](DEVELOPMENT.md#手动安装)操作。

> 请帮我安装 https://github.com/keyleaf/SiteBridge 并接入当前 AI 客户端。先读仓库的 DEVELOPMENT.md，检查本机环境和已有配置。有匹配的分发包就用分发包，否则从源码构建。保留已有配置，使用安装器输出的启动命令和参数。需要我操作时，请告诉我具体步骤和完整路径。

## 2. 在 Chrome 加载扩展

已安装过的用户在 `chrome://extensions` 点击「重新加载」即可。**不要移除扩展**，否则会丢失本地配置。首次安装按下面三步操作。

1. 打开 `chrome://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，Windows 在地址栏输入 **`%USERPROFILE%\.site-bridge\extension`**，macOS 和 Linux 选择 **`~/.site-bridge/extension/`**。macOS 按 `Command + Shift + G` 可粘贴路径，Linux 按 `Ctrl + H` 可显示隐藏目录。
3. 点击工具栏中的 SiteBridge 图标，进入「概览」，点击「检查连接」。

## 3. 交给 AI 使用

只授权可信站点。浏览器会自动跟随重定向，其他网站可能收到请求正文和自定义认证头。详见[重定向风险](DEVELOPMENT.md#接口重定向)。

保持 Chrome 运行，重连 MCP 或重启 AI 客户端。新开会话，把下面的网址和任务换成自己的：

> 请调用 SiteBridge 的 bridge_status 检查连接并报告扩展、MCP 和 Node.js 版本。连接成功后，帮我添加工单系统（https://example.com），配置查询个人工单的工具。已有站点和工具请直接复用。需要授权或登录时提醒我。

按提示核对网站地址，在 Chrome 中授权、登录，再向 AI 确认分析范围。密码和令牌不要发到对话里。配置完成后，直接说「帮我查一下我的工单」即可。

本地服务连接成功或 MCP 客户端接入时自动检查更新，5 分钟内不重复检查。随时可点击右上角的更新图标手动检查。出现绿点时，点击查看新版，确认后才会下载安装。Windows 更换内置 Node.js 时会直接强制结束 SiteBridge 本地服务和 MCP 进程，请等任务结束后再更新，完成后重连 MCP。

分享时可填写用途，选好范围后可自动生成并编辑更新说明。

订阅也会在连接时自动检查。左侧「分享」出现绿点时，进入「我的订阅」，点击「有更新」预览变更，确认后才会应用。点击「更新记录」可回看最近 10 条说明。

「分享」和「我的订阅」的橙点表示有订阅源不可用。两种提示同时存在时优先显示绿点。已订阅的站点和工具仍保留。可以重试「检查更新」，或选择「取消订阅」并保留内容，转为本地编辑。

[手动安装](DEVELOPMENT.md#手动安装) · [更新](DEVELOPMENT.md#更新) · [卸载](DEVELOPMENT.md#卸载) · [常见问题](DEVELOPMENT.md#常见问题) · [开发指南](DEVELOPMENT.md)
