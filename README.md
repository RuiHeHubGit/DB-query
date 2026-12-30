# DB Query WorkBuddy 第三方插件市场

用于个人开发者在 GitHub 上分享 `db-query-workbench` 插件，无需 WorkBuddy 开放平台企业认证与审核。

## 仓库结构

```
.
├── .codebuddy-plugin/marketplace.json    市场清单
└── db-query-workbench/                   插件包
    ├── .codebuddy-plugin/plugin.json
    ├── mcp.json                          stdio 启动 cmd.exe /c scripts\start-db-query.cmd
    ├── scripts/start-db-query.cmd        自动查找 db-query.exe
    ├── skills/db-query/SKILL.md
    └── ai.workbuddy/assets/icon.png
```

## 使用者安装

1. 先安装 **DB Query 独立版（Windows）**，并把 `db-query.exe` 所在目录加入 PATH；也可把完整独立版 `runtime/` 目录放到 `db-query-workbench/runtime/`（不入库，约 110 MB）。
2. 在 WorkBuddy 中添加市场：
   ```
   /plugin marketplace add <your-github-org>/<this-repo>
   ```
3. 安装插件：
   ```
   /plugin install db-query-workbench@<marketplace-name>
   ```
4. 在 DB Query 桌面版界面里配置数据库连接；连接配置保存在 `%APPDATA%/xtool/db-query/plugins-web/db-query-web/data/storage.json`，连接器与桌面版共用。

## 发布者操作

1. 把本目录内容提交到自己的 GitHub 仓库（不要提交 `runtime/` 或任何账号密码）。
2. 发 Repository URL 给别人即可，例如 `https://github.com/<you>/<repo>`。
3. 插件升级时递增 `db-query-workbench/.codebuddy-plugin/plugin.json` 与 `.codebuddy-plugin/marketplace.json` 的 `version` 并推送。

## 说明

- 启动器 `scripts/start-db-query.cmd` 只向 stderr 输出错误提示，stdout 保持纯净的 JSON-RPC。
- 首次连接报「DB Query standalone not found」时，说明未安装独立版或未加入 PATH，按上面第 1 步处理。
- 该分发方式不走官方连接器市场，不会出现在市场搜索中，但功能与本地插件完全一致。
