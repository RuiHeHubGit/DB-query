(function () {
  'use strict';

  var SITE_GUIDE = [
    '网站配置 JSON 结构（configure_website 的 site 参数；可用可选 hooks 表达复杂接口和 SSO）：',
    '{',
    '  "id": "company-db", "name": "公司数据库管理后台", "baseUrl": "https://admin.example.com",',
    '  "timeoutMs": 30000,',
    '  "connectionFields": [{"key":"database","label":"数据库","type":"text","required":true,"default":"","placeholder":"","hint":""}],',
    '  "auth": {',
    '    "mode": "sso" | "none" | "cookie",',
    '    "loginUrl": "https://sso.example.com/login", "cookieUrl": "https://admin.example.com/", "cookieAll": true,',
    '    "cookieField": "cookie", "headers": {"X-Token":"{{connection.token}}"},',
    '    "sessionCheck": {"request":{"method":"GET","url":"{{baseUrl}}/api/me","headers":{"Cookie":"{{cookie}}"}},',
    '      "expectStatus":[200],"successPath":"data.user","successValue":true}',
    '  },',
    '  "operations": {',
    '    "query": {"request":{"method":"POST","url":"{{baseUrl}}/api/query",',
    '        "headers":{"Content-Type":"application/json"},"body":{"sql":"{{input.sql}}","database":"{{input.database}}"}},',
    '      "response":{"successPath":"success","errorPath":"message","columnsPath":"data.columns","rowsPath":"data.rows","messagePath":"data.message"}},',
    '    "listDatabases": {"request":{...},"response":{"listPath":"data.databases","namePath":"name"}},',
    '    "schema": {"request":{...},"response":{"tablesPath":"data.tables","namePath":"name","columnsPath":"columns",',
    '      "columnNamePath":"name","columnTypePath":"type","columnCommentPath":"comment"}},',
    '    "test": {"request":{...},"response":{}}',
    '  },',
    '  "hooks": {',
    '    "query": "async function(ctx,input){ const r=await ctx.http({method:\'POST\',url:ctx.baseUrl+\'/api/query\',',
    '      body:{sql:input.sql,database:input.database}}); const d=r.json.data||r.json;',
    '      return {resultSets:[{columns:d.columns||[],rows:d.rows||[]}],message:r.json.message||\'\'}; }",',
    '    "listDatabases": "async function(ctx){ ... return [\'db1\',\'db2\']; }",',
    '    "schema": "async function(ctx,input){ ... return {tables:[{name:\'t\',columns:[{name:\'id\',type:\'int\',comment:\'\'}]}]}; }",',
    '    "test": "async function(ctx){ ... return {ok:true,message:\'连接成功\'}; }",',
    '    "ensureAuth": "async function(ctx){ ... }"',
    '  }',
    '}',
    '操作没有 hooks 时才使用 operations；提供 hooks.<name> 时 hooks 优先。',
    '模板占位符：{{baseUrl}}、{{cookie}}、{{connection.字段名}}、{{input.sql}}、{{input.database}}、{{input.page}}；支持 {{path|默认值}}。',
    'ctx 提供：ctx.http(options)（自动 SSO/Cookie 鉴权，返回 {status,headers,text,json}；相对 URL 按 baseUrl 解析，对象 body 自动 JSON 序列化）、',
    'ctx.rawHttp(options)（不带自动鉴权）、ctx.ensureAuth()、ctx.ssoLogin(url)、ctx.ssoCookies(url,all)、ctx.setCookie(value)、ctx.pick(obj,path)、ctx.notify(text)。',
    'hooks.query(ctx,input) 返回 {resultSets:[{columns:[字段名],rows:[[值,...]]}],message?,warnings?} 或 {columns,rows}；',
    'hooks.listDatabases 返回 ["库名",...] 或 {databases:[...]}；',
    'hooks.schema(ctx,input) 返回 {tables:[{name,columns:[{name,type,comment}]}]}；',
    'hooks.test(ctx) 返回 {ok,message} 或 true；',
    'hooks.ensureAuth(ctx) 返回 cookie 字符串（或调用 ctx.setCookie）；SSO 登录探测可组合 ctx.ssoLogin / ctx.ssoCookies / ctx.rawHttp。',
    'configure_website 还可传 connection: {name, siteId?, fields:{...}, readOnly?, activate?}，它会创建/更新一个 website 连接，字段值会显示在连接管理 UI 中。',
    'connectionFields 定义每个 website 连接需要填写的输入字段（key/label/type/required/default/placeholder/hint/options）；',
    '已保存的网站配置和连接可通过 get_website_config 读取（连接中的密码/Token/Cookie 等字段会脱敏）。',
    'DB Query 连接管理 → 网站接口 → 右侧 ? 可查看指南：让用户在自己网站的浏览器开发者工具（Network → 右键 → 复制为 cURL）复制“获取数据库列表 / 执行查询 / SSO 登录”的真实 curl，粘贴到指南文本框后发给 AI 助手；AI 应按这些真实 curl 生成 configure_website 的 site 配置并创建 website 连接。',
    '配置格式示例在插件包内 site-configs.example.json；通过 configure_website 保存的 JSON 会写入本机插件数据。'
  ].join('\n');

  window.DB_WEBSITE_GUIDE = SITE_GUIDE;

  function requireApi(api) {
    if (!api) throw new Error('DBApp API is not ready');
  }

  async function registerAll(api) {
    requireApi(api);
    if (!window.xtool || !xtool.mcp || typeof xtool.mcp.registerTool !== 'function') {
      api.setStatus && api.setStatus('MCP: 不可用', 'err');
      return;
    }
    try {
      if (typeof xtool.invoke === 'function') {
        try { await xtool.invoke('mcp.clearMyTools', {}); } catch (e) { /* older runtimes */ }
      }
      await xtool.mcp.registerTool({
        name: 'query_db',
        description: '对已配置的数据库连接执行查询。query_db 支持两种展示方式，由你根据本场景自行选择：默认（silent=false）会在 DB Query 中新建 SQL 标签页、展示并聚焦 SQL 与结果，返回 tabId/tabTitle；silent=true 为静默模式，不新建/切换/聚焦标签页、不改当前编辑器和结果、不写入查询历史，只把结果返回给 AI。建议：内部结构探查（SHOW TABLES/DESCRIBE/EXPLAIN 等）、小查询或用户不需要查看界面时用 silent=true；需要用户查看查询/结果或继续讨论时用默认标签页展示。写操作无论是否静默仍需要人工确认。每次只执行一条 SQL；先调用 list_connections 确认连接和当前活动连接，用户指定 MySQL/PostgreSQL/SQLite/Elasticsearch/Redis 等类型时必须显式传对应的 connection，不要依赖当前活动连接。SQL 连接在写聚合或 TOP N 前先用 SHOW TABLES / DESCRIBE 确认表结构和字段，业务口径不明确时先确认；多个指标请拆成多次调用。优先使用本工具的已配置连接，不要用 local/mysqlQuery（MCP 名 local_mysqlQuery）替代，除非用户明确要求临时直连。SQL 连接支持 MySQL 直连连接和网站接口连接；Elasticsearch 连接执行一条 Dev Tools 风格请求（例如 GET /index/_search + JSON body），仅允许 GET/HEAD 和搜索类 POST 查询，写操作请在 DB Query 面板中执行。连接名称可通过 list_connections 或 get_website_config 查看。只读连接禁止写操作。SELECT/SHOW/DESCRIBE/EXPLAIN/WHERE 的 WITH 查询直接执行；INSERT/UPDATE/DELETE/REPLACE 需要在 DB Query 面板中人工确认（UPDATE/DELETE 还必须带非空且非恒真的 WHERE）。DDL 不允许通过 MCP 执行。`USE <db>` 会设置该连接的 MCP 默认数据库，后续查询不传 database 时使用。',
        inputSchema: {
          type: 'object',
          properties: {
            sql: { type: 'string', description: '一条 SQL 语句；Elasticsearch 连接时填一条 Dev Tools 风格请求（如 GET /index/_search + JSON body）' },
            connection: { type: 'string', description: '连接名称或 id；用户指定数据库类型时必须显式填写；省略时使用 DB Query 当前活动连接，可能不是用户想要的库' },
            database: { type: 'string', description: '本次查询使用的数据库（可覆盖连接默认库）' },
            database_name: { type: 'string', description: '兼容旧调用：若匹配连接名称/id则选择该连接，否则作为 database 覆盖值' },
            silent: { type: 'boolean', description: '静默模式。true：不新建/切换/聚焦标签页、不改当前编辑器和结果、不写查询历史，只返回结果给 AI；false/省略：新建标签页展示并聚焦结果。由 AI 根据场景自行选择。' },
            env: { type: 'string', description: '兼容旧调用，已忽略' }
          },
          required: ['sql']
        },
        handler: async function (args) {
          return api.runMcpQuery(args || {});
        }
      });

      await xtool.mcp.registerTool({
        name: 'list_connections',
        description: '列出 DB Query 中已配置的数据库连接（不返回密码等敏感字段），包括类型、主机/网站、默认数据库、只读状态和当前活动连接；支持 MySQL、PostgreSQL、SQLite、Elasticsearch、Redis 与 website 连接。通常在调用 query_db 前使用：据此选择用户指定的连接，并确认当前活动连接是否就是目标库。',
        inputSchema: { type: 'object', properties: {}, required: [] },
        handler: async function () {
          return api.listConnections();
        }
      });

      await xtool.mcp.registerTool({
        name: 'list_tabs',
        description: '列出 DB Query 指定连接（默认当前活动连接）下的 SQL 标签页，返回 tab id、标题、SQL 摘要及活动状态。修改或用 focus_tab 切换标签页前可先调用本工具；省略 connection 时只列出当前活动连接的标签页。',
        inputSchema: {
          type: 'object',
          properties: {
            connection: { type: 'string', description: '连接名称或 id；省略时使用当前活动连接' }
          },
          required: []
        },
        handler: async function (args) {
          return api.listTabs(args || {});
        }
      });

      await xtool.mcp.registerTool({
        name: 'focus_tab',
        description: '将 DB Query 窗口带到前台并切换到指定连接下的指定 SQL 标签页。connection 为连接名称或 id，tab 为标签页 id / 标题 / SQL 片段；query_db 返回的 tabId 可直接作为 tab 传入。省略 tab 时切到该连接上次活动的标签页；省略 connection 时可传全局唯一的 tabId，否则使用当前活动连接。',
        inputSchema: {
          type: 'object',
          properties: {
            connection: { type: 'string', description: '连接名称或 id；省略时使用当前活动连接' },
            tab: { type: 'string', description: 'SQL 标签页 id、标题或 SQL 片段；省略时使用该连接上次活动的标签页' }
          },
          required: []
        },
        handler: async function (args) {
          return api.focusTab(args || {});
        }
      });

      await xtool.mcp.registerTool({
        name: 'configure_website',
        description: '自动配置公司数据库管理网站的接口适配和 SSO 登录，并可选创建/更新对应的 website 连接。配合公司后台网站、接口地址、请求/响应格式使用。\n\n' + SITE_GUIDE,
        inputSchema: {
          type: 'object',
          properties: {
            site: {
              type: 'object',
              description: '网站配置对象（见工具说明中的完整结构）。至少需要 id、name，以及 hooks.query 或 operations.query。',
              additionalProperties: true
            },
            connection: {
              type: 'object',
              description: '可选：同时创建/更新一个 website 连接；需要 name、fields 等字段。',
              additionalProperties: true
            },
            activate: { type: 'boolean', description: '创建/更新连接后是否切换为当前活动连接' }
          },
          required: ['site']
        },
        handler: async function (args) {
          return api.configureWebsite(args || {});
        }
      });

      await xtool.mcp.registerTool({
        name: 'get_website_config',
        description: '读取当前网站配置、website 连接摘要以及网站配置指南（敏感连接字段会被脱敏）。用于先检查现配置再调用 configure_website。',
        inputSchema: {
          type: 'object',
          properties: {
            siteId: { type: 'string', description: '可选：只读取指定网站配置' }
          },
          required: []
        },
        handler: async function (args) {
          return api.getWebsiteConfig(args || {});
        }
      });

      api.setStatus && api.setStatus('MCP: 已连接', 'ok');
    } catch (e) {
      api.setStatus && api.setStatus('MCP: 注册失败', 'err');
      throw e;
    }
  }

  window.DBMcp = {
    registerAll: registerAll,
    guide: SITE_GUIDE
  };
})();
