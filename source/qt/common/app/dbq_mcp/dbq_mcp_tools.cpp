#include "dbq_mcp_tools.h"

#include "dbq_mcp_sql.h"
#include "dbq_mcp_store.h"

#include <QCoreApplication>
#include <QDir>
#include <QElapsedTimer>
#include <QJsonDocument>
#include <QLibrary>
#include <QRegularExpression>

namespace dbq {
namespace {

using InvokeFn = int (*)(const char *, const char *, char *, int, int);

InvokeFn resolveInvoke()
{
    static InvokeFn fn = nullptr;
    static QLibrary lib(QDir(QCoreApplication::applicationDirPath())
                            .filePath(QStringLiteral("plugins/plugin_web_runtime")),
                        nullptr);
    if (!fn) {
        if (!lib.isLoaded() && !lib.load()) {
            return nullptr;
        }
        fn = reinterpret_cast<InvokeFn>(lib.resolve("xtool_dbq_invoke"));
    }
    return fn;
}

QJsonObject errorResult(const QString &message)
{
    QJsonObject item;
    item.insert(QStringLiteral("type"), QStringLiteral("text"));
    item.insert(QStringLiteral("text"), message);
    QJsonObject result;
    result.insert(QStringLiteral("isError"), true);
    result.insert(QStringLiteral("content"), QJsonArray{item});
    return result;
}

QJsonObject successResult(const QJsonObject &data)
{
    const QString text =
        QString::fromUtf8(QJsonDocument(data).toJson(QJsonDocument::Compact));
    QJsonObject item;
    item.insert(QStringLiteral("type"), QStringLiteral("text"));
    item.insert(QStringLiteral("text"), text);
    QJsonObject result;
    result.insert(QStringLiteral("content"), QJsonArray{item});
    result.insert(QStringLiteral("structuredContent"), data);
    return result;
}

QJsonArray resultSetToObjects(const QJsonObject &set)
{
    QJsonArray columns = set.value(QStringLiteral("columns")).toArray();
    const QJsonArray rows = set.value(QStringLiteral("rows")).toArray();
    QJsonArray out;
    for (const QJsonValue &rv : rows) {
        const QJsonArray row = rv.toArray();
        QJsonObject obj;
        for (int i = 0; i < columns.size() && i < row.size(); ++i) {
            obj.insert(columns.at(i).toString(), row.at(i));
        }
        out.append(obj);
    }
    return out;
}

QString engineForType(const QString &type)
{
    if (type == QLatin1String("postgres")) {
        return QStringLiteral("postgres.query");
    }
    if (type == QLatin1String("redis")) {
        return QStringLiteral("redis.command");
    }
    if (type == QLatin1String("mongo")) {
        return QStringLiteral("mongo.command");
    }
    if (type == QLatin1String("sqlite")) {
        return QStringLiteral("sqlite.query");
    }
    return QStringLiteral("mysql.query");
}

QJsonObject engineParams(const QJsonObject &conn, const QString &database,
                         const QString &sql)
{
    const QString type = conn.value(QStringLiteral("type")).toString();
    QJsonObject p;
    p.insert(QStringLiteral("timeoutMs"), type == QLatin1String("redis") ? 30000 : 120000);
    if (type == QLatin1String("sqlite")) {
        p.insert(QStringLiteral("path"),
                 conn.value(QStringLiteral("file")).toString().isEmpty()
                     ? conn.value(QStringLiteral("database")).toString()
                     : conn.value(QStringLiteral("file")).toString());
        p.insert(QStringLiteral("sql"), sql);
        p.insert(QStringLiteral("readOnly"), conn.value(QStringLiteral("readOnly")).toBool(false));
        return p;
    }
    p.insert(QStringLiteral("host"), conn.value(QStringLiteral("host")));
    p.insert(QStringLiteral("port"), conn.value(QStringLiteral("port")));
    p.insert(QStringLiteral("username"),
             conn.value(QStringLiteral("username")).toString().isEmpty()
                 ? conn.value(QStringLiteral("user")).toString()
                 : conn.value(QStringLiteral("username")).toString());
    p.insert(QStringLiteral("password"), conn.value(QStringLiteral("password")));
    p.insert(QStringLiteral("database"), database);
    if (type == QLatin1String("redis")) {
        p.insert(QStringLiteral("command"), sql);
    } else if (type == QLatin1String("mongo")) {
        p.insert(QStringLiteral("command"), sql);
        p.insert(QStringLiteral("authSource"), conn.value(QStringLiteral("authSource")));
    } else {
        p.insert(QStringLiteral("sql"), sql);
    }
    return p;
}

QJsonObject toolDef(const QString &name, const QString &description,
                    const QJsonObject &schema)
{
    QJsonObject t;
    t.insert(QStringLiteral("name"), name);
    t.insert(QStringLiteral("description"), description);
    t.insert(QStringLiteral("inputSchema"), schema);
    return t;
}

} // namespace

QJsonObject McpTools::executeEngine(const QString &method, const QJsonObject &params) const
{
    InvokeFn fn = resolveInvoke();
    if (!fn) {
        return errorResult(QStringLiteral("无法加载本机数据库内核 plugin_web_runtime"));
    }
    const QByteArray m = method.toUtf8();
    const QByteArray p = QJsonDocument(params).toJson(QJsonDocument::Compact);
    const int need = fn(m.constData(), p.constData(), nullptr, 0, 150000);
    if (need >= 0) {
        return errorResult(QStringLiteral("数据库内核返回空结果"));
    }
    QByteArray buf(-need, '\0');
    const int written = fn(m.constData(), p.constData(), buf.data(), buf.size(), 150000);
    if (written < 0) {
        return errorResult(QStringLiteral("数据库内核缓冲区不足"));
    }
    buf.resize(written);
    const QJsonDocument doc = QJsonDocument::fromJson(buf);
    if (!doc.isObject()) {
        return errorResult(QStringLiteral("数据库内核返回无效 JSON"));
    }
    const QJsonObject reply = doc.object();
    if (!reply.value(QStringLiteral("ok")).toBool(false)) {
        const QJsonObject payload = reply.value(QStringLiteral("payload")).toObject();
        QString message = payload.value(QStringLiteral("message")).toString();
        if (message.isEmpty()) {
            message = payload.value(QStringLiteral("error")).toString();
        }
        if (message.isEmpty()) {
            message = QStringLiteral("数据库查询失败");
        }
        return errorResult(message);
    }
    return reply.value(QStringLiteral("payload")).toObject();
}

QJsonObject McpTools::queryDb(const QJsonObject &args) const
{
    const QJsonObject store = loadStorage();
    const QString ref = args.value(QStringLiteral("connection")).toString().trimmed();
    QJsonObject conn = ref.isEmpty() ? activeConnection(store, nullptr) : findConnection(store, ref);
    if (conn.isEmpty()) {
        return errorResult(QStringLiteral("找不到连接：%1。请先调用 list_connections 确认连接，"
                                          "或在 DB Query 界面中配置连接。")
                               .arg(ref));
    }
    const QString type = conn.value(QStringLiteral("type")).toString();
    if (type == QLatin1String("elasticsearch") || type == QLatin1String("website")) {
        return errorResult(QStringLiteral("无界面 MCP 模式暂不支持 %1 连接；"
                                          "请在 DB Query 界面中执行。").arg(type));
    }
    const QString sql = args.value(QStringLiteral("sql")).toString().trimmed();
    if (sql.isEmpty()) {
        return errorResult(QStringLiteral("sql is required"));
    }
    const QStringList statements = splitSqlStatements(sql);
    if (statements.size() != 1) {
        return errorResult(QStringLiteral("query_db 每次只接受一条语句；请拆成多次调用。"));
    }
    const QString statement = statements.first();
    const QString cls = classifyStatement(statement);
    if (cls != QLatin1String("read")) {
        return errorResult(QStringLiteral("无界面 MCP 模式默认只读：仅允许 "
                                          "SELECT/SHOW/DESCRIBE/EXPLAIN/WITH 等读语句；"
                                          "写操作与 DDL 请在 DB Query 界面中执行。"));
    }
    if (conn.value(QStringLiteral("readOnly")).toBool(false) && !isReadOnlySql(statement)) {
        return errorResult(QStringLiteral("连接“%1”是只读的，禁止写操作。")
                               .arg(conn.value(QStringLiteral("name")).toString()));
    }
    const QString database = args.value(QStringLiteral("database")).toString().trimmed().isEmpty()
                                 ? conn.value(QStringLiteral("database")).toString()
                                 : args.value(QStringLiteral("database")).toString().trimmed();

    QElapsedTimer clock;
    clock.start();
    const QJsonObject payload = executeEngine(
        engineForType(type), engineParams(conn, database, statement));
    if (payload.value(QStringLiteral("isError")).toBool(false)
        || payload.contains(QStringLiteral("error"))) {
        return errorResult(payload.value(QStringLiteral("message")).toString().isEmpty()
                               ? payload.value(QStringLiteral("error")).toString()
                               : payload.value(QStringLiteral("message")).toString());
    }
    const QJsonObject first = payload.value(QStringLiteral("resultSets")).toArray().isEmpty()
                                  ? QJsonObject()
                                  : payload.value(QStringLiteral("resultSets")).toArray().first().toObject();
    const QJsonArray columns = first.value(QStringLiteral("columns")).toArray();
    const QJsonArray rows = resultSetToObjects(first);
    QJsonObject out;
    out.insert(QStringLiteral("success"), true);
    out.insert(QStringLiteral("silent"), true);
    out.insert(QStringLiteral("connectionName"), conn.value(QStringLiteral("name")));
    out.insert(QStringLiteral("connectionId"), conn.value(QStringLiteral("id")));
    out.insert(QStringLiteral("databaseName"), database);
    out.insert(QStringLiteral("sql"), statement);
    out.insert(QStringLiteral("columns"), columns);
    out.insert(QStringLiteral("rows"), rows);
    out.insert(QStringLiteral("totalCount"), rows.size());
    out.insert(QStringLiteral("elapsedMs"),
               payload.value(QStringLiteral("elapsedMs")).toDouble(clock.elapsed()));
    out.insert(QStringLiteral("message"), payload.value(QStringLiteral("message")));
    out.insert(QStringLiteral("warnings"), payload.value(QStringLiteral("warnings")));
    out.insert(QStringLiteral("resultSetCount"),
               payload.value(QStringLiteral("resultSets")).toArray().size());
    return successResult(out);
}

QJsonObject McpTools::listConnections() const
{
    const QJsonObject store = loadStorage();
    QString activeId;
    activeConnection(store, &activeId);
    QJsonArray list;
    for (const QJsonValue &v : store.value(QStringLiteral("connections")).toArray()) {
        list.append(connectionSummary(v.toObject(), activeId));
    }
    QJsonObject out;
    out.insert(QStringLiteral("connections"), list);
    out.insert(QStringLiteral("activeConnectionId"), activeId);
    return successResult(out);
}

QJsonObject McpTools::getWebsiteConfig(const QJsonObject &args) const
{
    const QJsonObject store = loadStorage();
    QJsonObject sites = store.value(QStringLiteral("sites")).toObject();
    const QString siteId = args.value(QStringLiteral("siteId")).toString();
    if (!siteId.isEmpty()) {
        QJsonObject one;
        if (sites.contains(siteId)) {
            one.insert(siteId, sites.value(siteId));
        }
        sites = one;
    }
    QJsonObject out;
    out.insert(QStringLiteral("sites"), maskSites(sites));
    out.insert(QStringLiteral("guide"),
               QStringLiteral("网站接口配置请在 DB Query 界面中通过“连接管理 → 网站接口”配置；"
                              "无界面 MCP 模式只读取脱敏后的配置摘要。"));
    return successResult(out);
}

QJsonObject McpTools::configureWebsite(const QJsonObject &args) const
{
    Q_UNUSED(args);
    return errorResult(QStringLiteral("无界面 MCP 模式不支持自动配置网站接口与 SSO 登录；"
                                      "请在 DB Query 界面中完成配置。"));
}

QJsonArray McpTools::tools() const
{
    QJsonArray out;
    const QString queryDesc = QStringLiteral(
        "对已配置的数据库连接执行一条只读查询。支持 MySQL/MariaDB、PostgreSQL、SQLite、Redis、MongoDB；"
        "Elasticsearch 与网站接口连接请在 DB Query 界面中执行。无界面 MCP 模式默认只读："
        "仅允许 SELECT/SHOW/DESCRIBE/EXPLAIN/WITH 等读语句，禁止写操作与 DDL，silent 恒为 true。"
        "每次只执行一条语句；先调用 list_connections 确认连接和当前活动连接，"
        "用户指定数据库类型时必须显式传对应的 connection，不要依赖当前活动连接。");
    QJsonObject querySchema;
    QJsonObject qProps;
    qProps.insert(QStringLiteral("sql"),
                  QJsonObject{{QStringLiteral("type"), QStringLiteral("string")},
                              {QStringLiteral("description"), QStringLiteral("一条只读 SQL 或 Redis/Mongo 命令")}});
    qProps.insert(QStringLiteral("connection"),
                  QJsonObject{{QStringLiteral("type"), QStringLiteral("string")},
                              {QStringLiteral("description"), QStringLiteral("连接名称或 id；省略时使用活动连接")}});
    qProps.insert(QStringLiteral("database"),
                  QJsonObject{{QStringLiteral("type"), QStringLiteral("string")},
                              {QStringLiteral("description"), QStringLiteral("本次查询使用的数据库（可覆盖连接默认库）")}});
    querySchema.insert(QStringLiteral("type"), QStringLiteral("object"));
    querySchema.insert(QStringLiteral("properties"), qProps);
    querySchema.insert(QStringLiteral("required"), QJsonArray{QStringLiteral("sql")});
    out.append(toolDef(QStringLiteral("query_db"), queryDesc, querySchema));

    QJsonObject listSchema;
    listSchema.insert(QStringLiteral("type"), QStringLiteral("object"));
    listSchema.insert(QStringLiteral("properties"), QJsonObject());
    out.append(toolDef(QStringLiteral("list_connections"),
                       QStringLiteral("列出 DB Query 中已配置的数据库连接（密码等敏感字段已脱敏），"
                                      "包括类型、主机、默认数据库、只读状态和当前活动连接。"
                                      "通常在调用 query_db 前使用。"),
                       listSchema));

    QJsonObject getSchema;
    getSchema.insert(QStringLiteral("type"), QStringLiteral("object"));
    getSchema.insert(QStringLiteral("properties"),
                     QJsonObject{{QStringLiteral("siteId"),
                                  QJsonObject{{QStringLiteral("type"), QStringLiteral("string")},
                                              {QStringLiteral("description"), QStringLiteral("可选：只读取指定网站配置")}}}});
    out.append(toolDef(QStringLiteral("get_website_config"),
                       QStringLiteral("读取已保存的网站接口配置摘要（敏感字段已脱敏）。"),
                       getSchema));

    return out;
}

bool McpTools::hasTool(const QString &name) const
{
    return name == QLatin1String("query_db")
           || name == QLatin1String("list_connections")
           || name == QLatin1String("get_website_config");
}

QJsonObject McpTools::call(const QString &name, const QJsonObject &args) const
{
    if (name == QLatin1String("query_db")) {
        return queryDb(args);
    }
    if (name == QLatin1String("list_connections")) {
        return listConnections();
    }
    if (name == QLatin1String("get_website_config")) {
        return getWebsiteConfig(args);
    }
    if (name == QLatin1String("configure_website")) {
        return configureWebsite(args);
    }
    return errorResult(QStringLiteral("Unknown tool: %1").arg(name));
}

} // namespace dbq
