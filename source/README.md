# DB Query 独立版 `--mcp-stdio` 涉及源码

本目录只包含实现 `db-query.exe --mcp-stdio` 所涉及的源码与补丁，**不含整个 tool 仓库**。核心数据库操作（MySQL / PostgreSQL / SQLite / Redis / MongoDB 原生桥接）、MCP 协议和连接配置读取全部在 C++ 层完成，不依赖 WebView / JS。

## 文件清单

### 新增文件（直接复制到 tool 仓库对应路径）

| 文件 | 作用 |
|---|---|
| `qt/common/app/standalone_mcp_stdio.h/.cpp` | JSON-RPC 2.0 over stdio；stdin 独立读线程 + 主线程执行；stdout 纯净 |
| `qt/common/app/dbq_mcp/dbq_mcp_sql.h/.cpp` | SQL 安全策略（单条语句、只读分类、禁 DDL/写操作） |
| `qt/common/app/dbq_mcp/dbq_mcp_store.h/.cpp` | 读取 `%APPDATA%/xtool/db-query/plugins-web/db-query-web/data/storage.json`（与 GUI 共用） |
| `qt/common/app/dbq_mcp/dbq_mcp_tools.h/.cpp` | 3 个 MCP 工具：`query_db` / `list_connections` / `get_website_config` |
| `plugins/plugin_web_runtime/src/web_plugin_dbq_capi.h/.cpp` | C ABI `xtool_dbq_invoke`，跨 DLL 复用既有原生数据库 handler |

### 修改文件（本目录为完整文件，可整体替换）

| 文件 | 改动 |
|---|---|
| `qt/main.cpp` | 检测 `--mcp-stdio`，stdout 保持 binary，诊断只走 stderr |
| `qt/common/app/standalone_app.cpp` | db-query profile 的 `--mcp-stdio` 早退分支：绕过单实例锁、不弹 QMessageBox、不创建窗口/WebView/JS |
| `plugins/plugin_web_runtime/src/web_plugin_bridge.h/.cpp` | 新增 `invokeLocal()`，无 WebView 时直接调用已注册 handler |
| `plugins/plugin_web_runtime/CMakeLists.txt` | 加入 `web_plugin_dbq_capi.cpp` |

### 增量补丁

`changes.patch` 包含上述 4 个修改文件以及 `cmake/XtoolQt.cmake` 中 db-query standalone profile 的源文件接线 hunk（仅 MCP 相关，剔除了 tool 仓库里其它未提交改动）。

## 应用方式

在 `tool` 仓库根目录：

```bash
# 1) 复制新增文件（按本目录相对路径）
cp -r source/qt/common/app/dbq_mcp <tool>/qt/common/app/
cp source/qt/common/app/standalone_mcp_stdio.* <tool>/qt/common/app/
cp source/plugins/plugin_web_runtime/src/web_plugin_dbq_capi.* <tool>/plugins/plugin_web_runtime/src/

# 2) 应用对既有文件的改动
git apply source/changes.patch
```

> `cmake/XtoolQt.cmake` 只提供了 db-query 分支的 hunk，因为该文件其余部分与本功能无关。

## 构建 db-query 独立版

```bash
cmake -S . -B build/standalone-dbquery -DXTOOL_BUILD_QT=ON -DXTOOL_STANDALONE_APP=db-query
cmake --build build/standalone-dbquery --target package_standalone --parallel 8
```

产物在 `dist/standalone/db-query/`，可用 `db-query.exe --mcp-stdio` 直接启动（stdin/stdout 走 JSON-RPC）。

## 依赖说明

- 复用 `plugin_web_runtime` 既有模块：`web_plugin_mysql.cpp`、`web_plugin_postgres.cpp`、`web_plugin_sqlite.cpp`、`web_plugin_db_clients.cpp`、`web_plugin_db_runtime.cpp`。
- 前端 `plugins/plugin_web_db-query/` 的 JS **无需改动**，仍只负责 GUI。
- 所有新增/修改源码单文件均 ≤482 行，符合仓库 1000 行上限约定。
