export const SITE_GUIDE_LIMIT = 300;

export const siteGuideRule = `网站说明（guide）供 AI 根据用户需求匹配站点，最多 ${SITE_GUIDE_LIMIT} 字。写清业务对象和操作。自然融入业务关键词、常用别称和缩写，只使用与已确认功能相关的说法，避免堆砌。必要时注明环境或只读范围。只写有依据的能力，不照抄站名，不写登录认证、接口参数或操作步骤。`;
export const siteGuideWorkflow = "新站点分析后，确认用途时随首批工具通过 save_site_tools 提交 guide；依据不足时先省略，不猜测。分批保存时保留已有说明，收尾核对全部能力，确需补充时用最新 revision、tools:[] 和完整 guide 更新。";
export const siteGuideExample = "例如写“查询测试环境的构建日志、触发持续集成（CI）构建、下载制品”，避免只写“Jenkins 管理平台”。";
