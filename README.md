# DB Query 本机数据库 MCP 插件（WorkBuddy / Cursor / Codex 通用）

核心是标准 MCP over stdio 的 `db-query.exe --mcp-stdio`，因此同一个启动器可同时接入 WorkBuddy、Cursor 和 Codex（含 Codex CLI / IDE 扩展 / ChatGPT 桌面应用），无需审核或企业认证。

## 仓库结构

```
.
├── .codebuddy-plugin/marketplace.json    WorkBuddy 第三方市场清单
└── db-query-workbench/                   插件包
    ├── .codebuddy-plugin/plugin.json
    ├── mcp.json                          WorkBuddy stdio 配置
    ├── scripts/start-db-query.cmd        自动查找 db-query.exe（任意 cwd 可用）
    ├── scripts/install-clients.ps1       一键写入 Cursor / Codex 全局配置
    ├── skills/db-query/SKILL.md
    └── ai.workbuddy/assets/icon.png
```

## 前置条件（三端通用）

1. 安装 **DB Query 独立版（Windows）**，把 `db-query.exe` 所在目录加入 PATH；也可把完整独立版 `runtime/` 目录放到 `db-query-workbench/runtime/`（不入库，约 110 MB）。
2. 在 DB Query 桌面版界面里配置数据库连接；连接配置保存在 `%APPDATA%/xtool/db-query/plugins-web/db-query-web/data/storage.json`，所有客户端与桌面版共用。
3. 通过 MCP 暴露的 3 个工具：`query_db`（强制只读静默）、`list_connections`、`get_website_config`。

## WorkBuddy 安装

GitHub 仓库可用简写：
```
/plugin marketplace add RuiHeHubGit/DB-query
/plugin install db-query-workbench@db-query-workbench-market
```

Gitee 仓库必须用**完整 Git URL 且以 `.git` 结尾**（不带 `.git` 会被当成 HTTP 市场，报 `marketplace.json not found`）：
```
/plugin marketplace add https://gitee.com/ooooooooojj/db-query.git
/plugin install db-query-workbench@db-query-workbench-market
```

若第二条提示找不到市场，先 `/plugin marketplace list` 看实际注册名。

## Cursor / Codex 安装

克隆或下载本仓库后，在 `db-query-workbench` 目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-clients.ps1
```

脚本会把当前仓库的**绝对路径**写入全局配置（已存在 `db-query` 条目时自动跳过，不覆盖其它 server）：

| 客户端 | 配置文件 | 加载方式 |
|---|---|---|
| Cursor | `%USERPROFILE%\.cursor\mcp.json` | 重启 Cursor，或在 Settings → Tools & MCP 中切换开关 |
| Codex | `%USERPROFILE%\.codex\config.toml` | 重启 Codex CLI / IDE 扩展；CLI 可用 `codex mcp list` 查看 |

只装其中一个可加 `-Clients cursor` 或 `-Clients codex`。手动配置时对应片段如下（把 `<ABS_PATH>` 换成 `scripts\start-db-query.cmd` 的绝对路径）：

Cursor `~/.cursor/mcp.json`：
```json
{
  "mcpServers": {
    "db-query": {
      "type": "stdio",
      "command": "cmd.exe",
      "args": ["/c", "<ABS_PATH>"]
    }
  }
}
```

Codex `~/.codex/config.toml`：
```toml
[mcp_servers.db-query]
command = "cmd.exe"
args = ['/c', '<ABS_PATH>']
```

> 注意：Cursor / Codex 启动子进程时的 cwd 是项目目录，所以必须用**绝对路径**指向 `start-db-query.cmd`；WorkBuddy 插件的 cwd 是插件目录，所以 `mcp.json` 里用相对路径即可。

## 发布者操作

1. 把本目录内容提交到自己的 GitHub 仓库（不要提交 `runtime/` 或任何账号密码）。
2. 发 Repository URL 给别人即可，例如 `https://github.com/<you>/<repo>`。
3. 插件升级时递增 `db-query-workbench/.codebuddy-plugin/plugin.json` 与 `.codebuddy-plugin/marketplace.json` 的 `version` 并推送。

## 说明

- 启动器 `scripts/start-db-query.cmd` 只向 stderr 输出错误提示，stdout 保持纯净的 JSON-RPC。
- 首次连接报「DB Query standalone not found」时，说明未安装独立版或未加入 PATH，按上面第 1 步处理。
- 该分发方式不走官方连接器市场，不会出现在市场搜索中，但功能与本地插件完全一致。
