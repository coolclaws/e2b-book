import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'E2B 源码解析',
  description: '面向企业级 AI Agent 的开源安全沙盒——真实工具执行环境的深度剖析',
  lang: 'zh-CN',
  head: [
    ['link', { rel: 'icon', href: '/logo.png' }],
  ],
  themeConfig: {
    logo: '/logo.png',
    nav: [
      { text: '首页', link: '/' },
      { text: '开始阅读', link: '/chapters/01-overview' },
      { text: 'E2B GitHub', link: 'https://github.com/e2b-dev/E2B' },
    ],
    sidebar: [
      {
        text: '第一部分：基础架构',
        items: [
          { text: '第1章 项目概览', link: '/chapters/01-overview' },
          { text: '第2章 Repo 结构与架构全景', link: '/chapters/02-repo-structure' },
          { text: '第3章 Sandbox 核心抽象', link: '/chapters/03-sandbox-core' },
          { text: '第4章 微 VM 实现', link: '/chapters/04-micro-vm' },
        ],
      },
      {
        text: '第二部分：SDK 与接口',
        items: [
          { text: '第5章 Python SDK 设计', link: '/chapters/05-python-sdk' },
          { text: '第6章 JS/TS SDK 设计', link: '/chapters/06-js-sdk' },
        ],
      },
      {
        text: '第三部分：核心功能',
        items: [
          { text: '第7章 沙盒生命周期管理', link: '/chapters/07-lifecycle' },
          { text: '第8章 文件系统操作 API', link: '/chapters/08-filesystem' },
          { text: '第9章 进程执行与管理', link: '/chapters/09-process' },
          { text: '第10章 网络访问与出口控制', link: '/chapters/10-networking' },
          { text: '第11章 代码执行引擎', link: '/chapters/11-code-interpreter' },
          { text: '第12章 数据流与流式输出', link: '/chapters/12-streaming' },
          { text: '第13章 快照与持久化', link: '/chapters/13-snapshot' },
          { text: '第14章 超时与资源限制', link: '/chapters/14-timeout' },
        ],
      },
      {
        text: '第四部分：平台与安全',
        items: [
          { text: '第15章 认证与 API 密钥管理', link: '/chapters/15-auth' },
          { text: '第16章 多租户架构', link: '/chapters/16-multi-tenant' },
          { text: '第17章 可观测性与调试', link: '/chapters/17-observability' },
          { text: '第18章 安全模型与威胁分析', link: '/chapters/18-security' },
        ],
      },
      {
        text: '第五部分：进阶与集成',
        items: [
          { text: '第19章 性能优化', link: '/chapters/19-performance' },
          { text: '第20章 与主流 AI 框架集成', link: '/chapters/20-integration' },
        ],
      },
      {
        text: '附录',
        items: [
          { text: '附录A 推荐阅读路径', link: '/appendix/a-reading-path' },
          { text: '附录B SDK API 速查', link: '/appendix/b-api-reference' },
          { text: '附录C 名词解释', link: '/appendix/c-glossary' },
        ],
      },
    ],
    outline: {
      level: [2, 3],
      label: '本页目录',
    },
    docFooter: {
      prev: '上一章',
      next: '下一章',
    },
    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索', buttonAriaLabel: '搜索' },
          modal: {
            noResultsText: '没有找到结果',
            resetButtonTitle: '清除查询',
            footer: { selectText: '选择', navigateText: '导航', closeText: '关闭' },
          },
        },
      },
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/e2b-dev/E2B' },
    ],
  },
})
