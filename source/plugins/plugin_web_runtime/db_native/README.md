# DB Query 原生驱动运行时

DB Query 的系统客户端优先策略：

1. 本机存在 `mysql` / `psql` / `mongosh` 时继续用客户端（原行为不变）。
2. 没有 `mysql` 时，Web Runtime 通过 `RuntimeInstaller` 按需下载 `web_db_mysql`
   运行时，使用 libmariadb 原生 helper。
3. 没有 `psql` 时，按需下载 `web_db_postgres`，使用 libpq 原生 helper。
4. 没有 `mongosh` 时，按需下载 `web_db_mongosh`（官方 mongosh 2.14.4 便携包），
   继续用 mongosh 的 JavaScript 语法执行查询。

当前运行时包只构建 Windows x64 版本；其他平台仍只使用系统客户端。

## 文件

- `db_helper_common.h`：helper 共用 JSON/参数小工具。
- `db_helper_mysql.cpp`：libmariadb 查询 helper，导出 `xtool_db_query` /
  `xtool_db_free`。
- `db_helper_postgres.cpp`：libpq 查询 helper，导出同一组 C ABI。
- `build_windows_helpers.ps1`：用 MSYS2 工具链编译 helper。
- `package_runtimes.py`：收集 ldd 依赖、许可证并生成运行时 zip。

## 构建

需要 MSYS2 包：

```bash
pacman -S mingw-w64-x86_64-libmariadbclient mingw-w64-x86_64-postgresql
```

在 PowerShell 中执行：

```powershell
.\plugins\plugin_web_runtime\db_native\build_windows_helpers.ps1
python .\plugins\plugin_web_runtime\db_native\package_runtimes.py
```

`package_runtimes.py` 默认读取
`.tmp/mongosh-2.14.4-win32-x64.zip`，输出到 `.tmp/db_runtime_packages/`。
把生成的 zip 上传到 OSS `xtool/plugins/`，再更新
`data/runtimes-windows.xml`、`../ai_tool/plugins/runtimes-windows.xml`
中的 `size` 和 `sha256`。

运行时 id 与包名：

| engine | runtime id | package |
|---|---|---|
| mysql | `web_db_mysql` | `runtime_web_db_mysql-1.0.0-windows.zip` |
| postgres | `web_db_postgres` | `runtime_web_db_postgres-1.0.0-windows.zip` |
| mongo | `web_db_mongosh` | `runtime_web_db_mongosh-2.14.4-windows.zip` |

Web Runtime 的 `web_plugin_db_runtime.cpp` 负责下载、查找 helper/可执行文件、
加载 DLL 并在工作线程执行查询。helper 的加载路径会临时加入运行时目录，
以解析 libmariadb/libpq 的传递依赖。

调试时可设置 `XTOOL_DB_FORCE_NATIVE=1` 跳过本机客户端检测；正常使用的默认
行为仍然是系统客户端优先。
