# DB Query 本机数据库 MCP 插件（WorkBuddy / Cursor / Codex 通用）

核心是标准 MCP over stdio 的 `db-query.exe --mcp-stdio`，因此同一个启动器可同时接入 WorkBuddy、Cursor 和 Codex（含 Codex CLI / IDE 扩展 / ChatGPT 桌面应用），无需审核或企业认证。

## 仓库结构

```
.
├── .codebuddy-plugin/marketplace.json    WorkBuddy 第三方市场清单
├── source/                              DB Query 界面版 + 独立版完整源码与增量补丁
└── db-query-workbench/                   插件包
    ├── .codebuddy-plugin/plugin.json
    ├── mcp.json                          WorkBuddy stdio 配置
    ├── runtime/db-query-windows-AMD64.zip  随包独立版二进制（50 MB，开箱即用）
    ├── scripts/start-db-query.cmd        查找/解压并启动 db-query.exe（任意 cwd 可用）
    ├── scripts/install-clients.ps1       预解压 runtime + 写入 Cursor / Codex 配置
    ├── skills/db-query/SKILL.md
    └── ai.workbuddy/assets/icon.png
```

## 运行环境（三端通用）

1. **开箱即用**：仓库已随包附带 Windows 独立版 `runtime/db-query-windows-AMD64.zip`（约 50 MB）。首次启动时自动解压到 `%LOCALAPPDATA%\db-query-workbench\runtime\`（131 MB），随后直接通过 stdio 运行；若 PATH 中已有 `db-query.exe` 或手动放了 `runtime\db-query.exe`，则优先使用。
2. **仍需配置数据库连接**：无界面 MCP 只暴露只读查询，不创建连接；请先在 DB Query 桌面版界面里配置好连接，配置保存在 `%APPDATA%/xtool/db-query/plugins-web/db-query-web/data/storage.json`，三端与桌面版共用。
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

脚本会先预解压随包 runtime 到 `%LOCALAPPDATA%\db-query-workbench\runtime\`（避免首次 MCP 调用超时），再把当前仓库的**绝对路径**写入全局配置（已存在 `db-query` 条目时自动跳过，不覆盖其它 server）：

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

1. 把本目录内容提交到 GitHub / Gitee 仓库（含 `runtime/db-query-windows-AMD64.zip`，不含任何账号密码）。
2. 发 Repository URL 给别人即可，例如 `https://gitee.com/ooooooooojj/db-query`。
3. 插件升级时递增 `db-query-workbench/.codebuddy-plugin/plugin.json` 与 `.codebuddy-plugin/marketplace.json` 的 `version`，更新 runtime zip，并推送到两个远端。

## 说明

- 启动器 `scripts/start-db-query.cmd` 只向 stderr 输出错误提示，stdout 保持纯净的 JSON-RPC。
- 首次连接若客户端报启动超时，多半是正在解压 131 MB runtime，重试一次即可；或先跑 `install-clients.ps1` 预解压。
- 该分发方式不走官方连接器市场，不会出现在市场搜索中，但功能与本地插件完全一致。
