import { siteGuideRule, siteGuideWorkflow, siteGuideExample } from "./site-guide.js";
import { managementTools } from "./management-tools.js";
import { explorationTools } from "./exploration.js";

// 仅为管理界面的固定系统来源，不写入网站配置或业务站点列表。
export const builtinSystem = {
  name: "内置工具",
  description: "插件提供的通用工具。连接管理、接口探索与 AI 配置入口。",
  guide: `## 连接与站点

create_site 只添加站点并提供授权入口。授权完成后，用 analyze_site 单独启动分析，由当前 AI 生成并调用 save_site_tools 保存工具。

update_site 按 siteId 和 changes 修改站点名称、地址、分组或启停，仅更新提供字段。地址变更会清理认证、停用工具并停止捕获；未获权限时不能直接启用，不通过删除重建实现修改。

delete_site 按 ID、名称和地址核对后删除插件内站点配置，同时停止捕获，不删除远端业务数据，也不撤销同源共用权限。仅在用户明确要求删除时使用。

search_bookmarks 搜索浏览器书签，可据此调用 create_site 创建站点；书签权限在设置中单独开启。
bridge_status 检查扩展连接及扩展、MCP 服务、Node.js 版本；list_authorized_sites 列出你已启用且获得访问授权的网站；get_site_guide 按 siteId 读取对应网站的说明。

open_site 按 siteId 打开或复用站点页面。仅返回打开／加载及访问授权状态，不代表业务已登录，不自动授权或启用站点。缺少标签页时可使用此入口，需要用户操作时清晰提示后结束，不循环等待。

## 分层发现与执行

site_overview 按工作空间展示已授权且启用的站点名称、地址和用途。调用后获取最新目录及工作空间和站点 ID。

list_authorized_sites 在指定或 AI 默认空间内返回站点摘要；search_authorized_sites 跨所有空间搜索候选，后续操作使用候选的 workspaceId；list_site_tools 按功能搜索本站点工具摘要；get_site_tool 读取单个完整定义；call_site_tool 执行目标工具。客户端只暴露固定内置入口，不发布各站点业务工具。get_site_context 默认返回概览，sections 按需获取 guide、auth、page、templates，不返回全量工具。

## 接口探索

site_request 调用目标网站的接口；start_network_capture、list_network_requests 和 stop_network_capture 用于观察、读取、停止捕获。

工具归属内置工具，执行目标仍是你明确指定的真实网站。涉及网站的工具需要目标 siteId。实际访问在执行层检查启用状态、访问权限、端口及路径范围；待授权站点的本地上下文和工具保存无需网站访问权限。连接、站点列表和创建站点工具不需要指定已有目标网站。

## AI 辅助配置

待授权站点也可用 get_site_context 读取本地配置和工具模板，但不会读取网页或捕获记录；save_site_tools 将 AI 生成的工具直接保存到本站点 MCP 工具列表，默认启用，无需手动导入。update_site_tool 用于修改已有工具：先读取当前配置，以原本地名、最新 revision 和完整工具定义保存，省略启停和备注时保留原值，不会重复新增或请求业务网站。${siteGuideWorkflow}${siteGuideRule}${siteGuideExample}单项工具注意事项维护在备注中。

AI 分析由当前客户端完成，内置工具不自行启动模型或授权业务写操作。

## 可用状态

没有已授权网站时，连接、创建站点、本地上下文与工具保存入口仍可用；网站实际访问需要授权并启用。内置工具始终提供调用入口，定义由插件维护；实际访问仍检查目标站点授权与启用状态。网站专用工具请进入对应网站维护。`,
};

export function builtinCatalog() {
  return [
    ...managementTools.map(tool => ({ tool, active: true, source: builtinSystem.name, builtin: true, notes: tool.name === "get_site_guide" ? "需授权并启用目标站点" : tool.name === "open_site" ? "仅打开已配置站点；不自动授权、启用或登录" : "", category: "连接与站点" })),
    ...explorationTools.map(tool => ({ tool, active: true, source: builtinSystem.name, builtin: true, notes: ["save_site_tools", "update_site_tool","delete_site_tool","delete_site_tools"].includes(tool.name) ? "保存本地配置无需站点访问授权" : ["list_site_tools","get_site_tool"].includes(tool.name) ? "读取本地工具目录无需站点授权" : tool.name === "get_site_context" ? "读取本地配置无需授权，读取页面信息需授权并启用目标站点" : "需授权并启用目标站点", category: "接口与 AI" })),
  ];
}
