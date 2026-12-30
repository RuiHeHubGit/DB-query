---
name: db-query
description: 查询本机已配置的数据库时使用。典型说法：「查一下 demo_shop 里有多少订单」「看看 mysql 连接的表结构」「列出我配置的数据库连接」「帮我查 Redis 里的某个 key」「用 SQL 统计一下」。依赖 db-query-workbench.db-query 连接器。
---

# DB Query 本机数据库

依赖连接器：`db-query-workbench.db-query`（DB Query 独立版原生 C++ MCP 服务）。

## 使用步骤

1. 先调用 `list_connections` 获取已配置的连接与当前活动连接。用户指定 MySQL / PostgreSQL / SQLite / Redis / MongoDB 类型时，必须显式传对应连接的 `connection`，不要依赖活动连接。
2. 需要确认表结构时，用 `query_db` 执行 `SHOW TABLES`、`DESCRIBE <table>` 等只读语句；业务口径模糊时先向用户确认再聚合。
3. 每次 `query_db` 只执行一条语句；多个指标拆成多次调用。需要切换库时先 `USE <db>`（仅影响后续查询的默认库）或通过 `database` 参数覆盖。
4. 返回结果中的 `rows` 是对象数组，`columns` 是字段名列表，`totalCount` 是行数。

## 能力边界

- 仅支持只读查询（SELECT / SHOW / DESCRIBE / DESC / EXPLAIN / WITH / VALUES / TABLE / USE），以及 Redis / MongoDB 只读命令。写操作、DDL 会被拒绝，请引导用户在 DB Query 桌面界面中执行。
- Elasticsearch 与「网站接口」类型连接暂不支持无界面 MCP 查询，请在 DB Query 桌面界面中执行。
- 连接配置由 DB Query 独立版桌面界面管理，保存在 `%APPDATA%/xtool/db-query/plugins-web/db-query-web/data/storage.json`；连接器与桌面版共用同一份配置。
- `get_website_config` 只返回脱敏后的网站接口配置摘要；`configure_website` 与 SSO 登录需在桌面界面完成。

## 授权与错误

该连接器为本地进程，无需 API Key 授权。若收到「需要授权」「连接失败」或工具不可用提示，停止重试并告知用户检查 DB Query 独立版是否已安装、连接配置是否已在桌面界面中保存。
