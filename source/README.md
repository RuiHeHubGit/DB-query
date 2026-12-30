# DB Query 界面版 + 独立版源码

本目录发布 DB Query **有界面版（GUI）** 与 **独立版（`--mcp-stdio`）** 的全部自有源码，按 `tool` 仓库原目录结构组织；**不含整个 tool 仓库**（Qt 主程序公共框架、其它插件、miruimi 等均不在内）。

## 目录结构

| 路径 | 版本 | 说明 |
|---|---|---|
| `plugins/plugin_web_db-query/` | 界面版 | 20 个前端文件：`index.html`、`app.js`、`mcp.js`、`db-drivers.js`、`style.css`、ER 图 / Schema / SQL 提示 / 网站接口适配、`plugin.json`、`icon.png` |
| `plugins/plugin_web_runtime/` | 界面版 + 独立版共用 | Web 插件宿主、原生数据库桥接（MySQL / PostgreSQL / SQLite / Redis / MongoDB / Elasticsearch）、SSO、SDK、MCP 注册表、db_native helper 源码与 `sqlite3`  amalgamation |
| `qt/main.cpp` | 独立版 | `--mcp-stdio` 入口与 stdout 二进制模式 |
| `qt/common/app/standalone_app.*` | 独立版 | 独立版启动、单实例锁、种子解包、stdio 早退分支 |
| `qt/common/app/standalone_mcp_stdio.*` | 独立版 | JSON-RPC 2.0 over stdio（stdin 独立读线程 + 主线程执行，stdout 仅 JSON-RPC） |
| `qt/common/app/dbq_mcp/` | 独立版 | SQL 安全策略、连接配置读取（与 GUI 共用 `storage.json`）、3 个 MCP 工具 |
| `cmake/StandalonePackage.cmake` | 独立版 | 独立版打包脚本（原样，未改动） |
| `changes.patch` | 独立版 | 对 `tool` 仓既有文件的增量改动 |

`plugins/plugin_web_runtime/db_native/out/`（编译产物）与 `__pycache__/` 已排除；不含任何账号密码或密钥。

## 架构边界

- **界面版**：`plugin_web_db-query` 前端 JS 只负责 UI 与交互；数据库连接、查询执行、文件与网络访问由 `plugin_web_runtime` 的 C++ 模块提供，通过 `xtool.invoke(...)` 桥接。
- **独立版 `--mcp-stdio`**：纯 C++ 实现，不创建窗口/WebView、不执行 JS。`dbq_mcp/` 直接读 GUI 版写入的 `storage.json`，经 `web_plugin_dbq_capi` 的 C ABI 调用 `web_plugin_bridge::invokeLocal()` 复用同一套原生数据库 handler。
- MCP 暴露 3 个只读工具：`query_db`（强制只读静默）、`list_connections`、`get_website_config`。GUI 版由 `mcp.js` 注册 6 个工具（含 `list_tabs` / `focus_tab` / `configure_website`）。

## 应用方式

在 `tool` 仓库根目录：

```bash
# 1) 复制完整模块（GUI 前端 + Web Runtime + 独立版 MCP 源码）
cp -r source/plugins/plugin_web_db-query plugins/
cp -r source/plugins/plugin_web_runtime plugins/
cp -r source/qt/common/app/dbq_mcp qt/common/app/
cp source/qt/common/app/standalone_app.* source/qt/common/app/standalone_mcp_stdio.* qt/common/app/

# 2) 应用对既有文件的改动
git apply source/changes.patch
```

> `changes.patch` 只含 DB Query 相关改动：`qt/main.cpp`、`qt/common/app/standalone_app.cpp`、`plugins/plugin_web_runtime/CMakeLists.txt`、`src/web_plugin_bridge.h/.cpp`，以及 `cmake/XtoolQt.cmake` 中 db-query standalone profile 的接线 hunk（已剔除 tool 仓库其它未提交改动）。

## 构建

```bash
# 独立版（输出 dist/standalone/db-query/）
cmake -S . -B build/standalone-dbquery -DXTOOL_BUILD_QT=ON -DXTOOL_STANDALONE_APP=db-query
cmake --build build/standalone-dbquery --target package_standalone --parallel 8

# 独立版 MCP 调用
dist/standalone/db-query/db-query.exe --mcp-stdio
```

构建仍需 `tool` 仓库的 Qt 公共框架（`qt/core`、`cmake/XtoolQt.cmake` 等），本目录只提供 DB Query 自身源码与增量补丁。

## 连接配置

界面版与独立版共用 `%APPDATA%/xtool/db-query/plugins-web/db-query-web/data/storage.json`。新增/修改数据库连接需在 DB Query 桌面界面中完成，无界面 MCP 仅做只读查询。

## 代码规模说明

本次新增的 MCP 相关源码单文件均 ≤482 行；`app.js`（6358 行）、`er-diagram.js`（1943 行）、`style.css`（1197 行）、`web_plugin_api.cpp`（1144 行）为上游历史文件，本次原样发布、未做拆分。
