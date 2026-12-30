#include "web_plugin_db_clients.h"

#include "web_plugin_bridge.h"
#include "web_plugin_db_runtime.h"

#include <QDir>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QProcess>
#include <QProcessEnvironment>
#include <QStandardPaths>
#include <QStringList>
#include <QTcpSocket>
#include <QTimer>

#include <functional>

namespace {

using Parser = std::function<QJsonObject(const QByteArray &, const QByteArray &)>;

QJsonObject errorPayload(const QString &code, const QString &message)
{
    QJsonObject out;
    out.insert(QStringLiteral("code"), code);
    out.insert(QStringLiteral("message"), message);
    return out;
}

QJsonObject resultPayload(const QJsonArray &resultSets, const QString &message = {})
{
    QJsonObject out;
    out.insert(QStringLiteral("resultSets"), resultSets);
    if (!message.isEmpty()) {
        out.insert(QStringLiteral("message"), message);
    }
    return out;
}

QJsonArray singleSet(const QStringList &columns, const QJsonArray &rows)
{
    QJsonArray cols;
    for (const QString &column : columns) {
        cols.append(column);
    }
    QJsonObject set;
    set.insert(QStringLiteral("columns"), cols);
    set.insert(QStringLiteral("rows"), rows);
    QJsonArray sets;
    sets.append(set);
    return sets;
}

QString findClient(const char *envName, const QString &exe, const QStringList &extraPaths)
{
    const QString override = qEnvironmentVariable(envName);
    if (!override.isEmpty() && QFileInfo::exists(override)) {
        return override;
    }
    const QString inPath = QStandardPaths::findExecutable(exe);
    if (!inPath.isEmpty()) {
        return inPath;
    }
    for (const QString &path : extraPaths) {
        if (QFileInfo::exists(path)) {
            return path;
        }
    }
    return {};
}

QList<QStringList> parseCsv(const QByteArray &bytes)
{
    const QString text = QString::fromUtf8(bytes);
    QList<QStringList> out;
    QStringList row;
    QString field;
    bool quoted = false;
    for (int i = 0; i < text.size(); ++i) {
        const QChar ch = text.at(i);
        if (quoted) {
            if (ch == QLatin1Char('"')) {
                if (i + 1 < text.size() && text.at(i + 1) == QLatin1Char('"')) {
                    field += QLatin1Char('"');
                    ++i;
                } else {
                    quoted = false;
                }
            } else {
                field += ch;
            }
        } else if (ch == QLatin1Char('"') && field.isEmpty()) {
            quoted = true;
        } else if (ch == QLatin1Char(',')) {
            row.append(field);
            field.clear();
        } else if (ch == QLatin1Char('\n')) {
            row.append(field);
            field.clear();
            if (!(row.size() == 1 && row.at(0).trimmed().isEmpty())) {
                out.append(row);
            }
            row.clear();
        } else if (ch != QLatin1Char('\r')) {
            field += ch;
        }
    }
    if (!field.isEmpty() || !row.isEmpty()) {
        row.append(field);
        out.append(row);
    }
    return out;
}

QJsonObject parsePsql(const QByteArray &outBytes, const QByteArray &)
{
    const QList<QStringList> table = parseCsv(outBytes);
    if (table.isEmpty()) {
        return resultPayload(QJsonArray());
    }
    const QStringList columns = table.first();
    QJsonArray rows;
    for (int i = 1; i < table.size(); ++i) {
        QJsonArray row;
        const QStringList &cells = table.at(i);
        for (int c = 0; c < columns.size(); ++c) {
            row.append(c < cells.size() ? QJsonValue(cells.at(c)) : QJsonValue());
        }
        rows.append(row);
    }
    return resultPayload(singleSet(columns, rows));
}

QJsonObject parseMongoJson(const QByteArray &outBytes, const QByteArray &)
{
    const QStringList lines = QString::fromUtf8(outBytes).split(QLatin1Char('\n'));
    QJsonDocument doc;
    for (int i = lines.size() - 1; i >= 0; --i) {
        const QByteArray line = lines.at(i).trimmed().toUtf8();
        if (line.isEmpty() || (line.at(0) != '{' && line.at(0) != '[')) {
            continue;
        }
        QJsonParseError error {};
        doc = QJsonDocument::fromJson(line, &error);
        if (error.error == QJsonParseError::NoError) {
            break;
        }
        doc = QJsonDocument();
    }
    if (doc.isArray()) {
        const QJsonArray items = doc.array();
        QStringList columns;
        if (!items.isEmpty() && items.first().isObject()) {
            columns = items.first().toObject().keys();
        }
        if (columns.isEmpty()) {
            columns = {QStringLiteral("value")};
        }
        QJsonArray rows;
        for (const QJsonValue &item : items) {
            QJsonArray row;
            if (item.isObject()) {
                const QJsonObject obj = item.toObject();
                for (const QString &key : columns) {
                    row.append(obj.value(key));
                }
            } else {
                row.append(item);
                for (int c = 1; c < columns.size(); ++c) {
                    row.append(QJsonValue());
                }
            }
            rows.append(row);
        }
        return resultPayload(singleSet(columns, rows));
    }
    if (doc.isObject()) {
        const QJsonObject obj = doc.object();
        const QStringList columns = obj.keys();
        QJsonArray row;
        for (const QString &key : columns) {
            row.append(obj.value(key));
        }
        QJsonArray rows;
        rows.append(row);
        return resultPayload(singleSet(columns, rows));
    }
    const QString fallback = QString::fromUtf8(outBytes).trimmed();
    QJsonArray rows;
    if (!fallback.isEmpty()) {
        QJsonArray row;
        row.append(fallback);
        rows.append(row);
    }
    return resultPayload(singleSet({QStringLiteral("result")}, rows));
}

QStringList commandArgs(const QJsonObject &params)
{
    QStringList args;
    const QJsonValue command = params.value(QStringLiteral("command"));
    if (command.isArray()) {
        const QJsonArray array = command.toArray();
        for (const QJsonValue &value : array) {
            args.append(value.isString() ? value.toString() : QString::fromUtf8(QJsonDocument(value.toObject()).toJson(QJsonDocument::Compact)));
        }
    } else if (command.isString()) {
        // Split like a shell word list, honoring single/double quotes.
        const QString text = command.toString().trimmed();
        QString word;
        QChar quote;
        bool hasWord = false;
        for (int i = 0; i < text.size(); ++i) {
            const QChar ch = text.at(i);
            if (!quote.isNull()) {
                if (ch == quote) {
                    quote = QChar();
                } else {
                    word += ch;
                }
            } else if (ch == QLatin1Char('"') || ch == QLatin1Char('\'')) {
                quote = ch;
                hasWord = true;
            } else if (ch.isSpace()) {
                if (hasWord) {
                    args.append(word);
                    word.clear();
                    hasWord = false;
                }
            } else {
                word += ch;
                hasWord = true;
            }
        }
        if (hasWord) {
            args.append(word);
        }
    }
    return args;
}

/** One decoded RESP value from a Redis reply. */
struct RespValue
{
    enum class Type { Simple, Error, Integer, Bulk, Array, Nil };
    Type type = Type::Nil;
    QByteArray bytes;
    qlonglong number = 0;
    QList<RespValue> items;
};

/** Parse a single RESP value from buffer at pos. Returns false when more data is needed;
 *  pos is rolled back to start on any incomplete parse. */
bool parseRespValue(const QByteArray &buffer, int &pos, RespValue &out)
{
    const int start = pos;
    if (pos >= buffer.size()) {
        return false;
    }
    const char prefix = buffer.at(pos);
    const int lineEnd = buffer.indexOf("\r\n", pos + 1);
    if (lineEnd < 0) {
        return false;
    }
    const QByteArray line = buffer.mid(pos + 1, lineEnd - pos - 1);
    pos = lineEnd + 2;

    switch (prefix) {
    case '+':
        out.type = RespValue::Type::Simple;
        out.bytes = line;
        return true;
    case '-':
        out.type = RespValue::Type::Error;
        out.bytes = line;
        return true;
    case ':':
        out.type = RespValue::Type::Integer;
        out.number = line.toLongLong();
        return true;
    case '$': {
        bool ok = false;
        const qlonglong len = line.toLongLong(&ok);
        if (!ok || len < 0) {
            out.type = RespValue::Type::Nil;
            return true;
        }
        if (len > 64 * 1024 * 1024 || buffer.size() - pos < len + 2) {
            pos = start;
            return false;
        }
        out.type = RespValue::Type::Bulk;
        out.bytes = buffer.mid(pos, static_cast<int>(len));
        pos += static_cast<int>(len) + 2;
        return true;
    }
    case '*': {
        bool ok = false;
        const qlonglong count = line.toLongLong(&ok);
        if (!ok || count < 0) {
            out.type = RespValue::Type::Nil;
            return true;
        }
        if (count > 100000) {
            pos = start;
            return false;
        }
        out.type = RespValue::Type::Array;
        for (qlonglong i = 0; i < count; ++i) {
            RespValue item;
            if (!parseRespValue(buffer, pos, item)) {
                pos = start;
                return false;
            }
            out.items.append(item);
        }
        return true;
    }
    default:
        pos = start;
        return false;
    }
}

/** Native Redis client using QTcpSocket + RESP. No external redis-cli required. */
class RedisTask : public QObject
{
public:
    RedisTask(QObject *parent, const XToolWebBridge::ReplyFn &reply,
              const QString &host, int port, const QString &username,
              const QString &password, int db, const QStringList &command,
              int timeoutMs)
        : QObject(parent), m_reply(reply)
    {
        m_socket = new QTcpSocket(this);
        connect(m_socket, &QTcpSocket::connected, this, [this]() { sendNext(); });
        connect(m_socket, &QTcpSocket::readyRead, this, [this]() { onReadyRead(); });
        connect(m_socket, &QTcpSocket::errorOccurred, this, [this](QAbstractSocket::SocketError) {
            if (!m_replied) {
                finish(false, errorPayload(QStringLiteral("REDIS_CONNECT_FAILED"),
                                           QStringLiteral("Redis 连接失败：%1").arg(m_socket->errorString())));
            }
        });

        m_timer = new QTimer(this);
        m_timer->setSingleShot(true);
        connect(m_timer, &QTimer::timeout, this, [this]() {
            if (!m_replied) {
                m_socket->abort();
                finish(false, errorPayload(QStringLiteral("REDIS_TIMEOUT"),
                                           QStringLiteral("Redis 命令执行超时")));
            }
        });

        if (!password.isEmpty()) {
            if (!username.isEmpty()) {
                m_queue.append({QStringLiteral("AUTH"), username, password});
            } else {
                m_queue.append({QStringLiteral("AUTH"), password});
            }
        }
        if (db > 0) {
            m_queue.append({QStringLiteral("SELECT"), QString::number(db)});
        }
        m_queue.append(command);

        m_timer->start(timeoutMs);
        m_socket->connectToHost(host, static_cast<quint16>(port));
    }

private:
    void sendNext()
    {
        if (m_waiting || m_queue.isEmpty()) {
            return;
        }
        const QStringList &args = m_queue.first();
        QByteArray data = QByteArray("*") + QByteArray::number(args.size()) + "\r\n";
        for (const QString &arg : args) {
            const QByteArray bytes = arg.toUtf8();
            data += QByteArray("$") + QByteArray::number(bytes.size()) + "\r\n" + bytes + "\r\n";
        }
        m_socket->write(data);
        m_waiting = true;
    }

    void onReadyRead()
    {
        m_buffer.append(m_socket->readAll());
        while (!m_queue.isEmpty() && !m_replied) {
            int pos = 0;
            RespValue value;
            if (!parseRespValue(m_buffer, pos, value)) {
                break;
            }
            m_buffer.remove(0, pos);
            m_waiting = false;

            if (value.type == RespValue::Type::Error) {
                finish(false, errorPayload(QStringLiteral("REDIS_FAILED"),
                                           QString::fromUtf8(value.bytes)));
                return;
            }

            m_queue.removeFirst();
            if (m_queue.isEmpty()) {
                finish(true, respToPayload(value));
                return;
            }
            sendNext();
        }
    }

    static QString scalarString(const RespValue &value)
    {
        switch (value.type) {
        case RespValue::Type::Simple:
        case RespValue::Type::Bulk:
            return QString::fromUtf8(value.bytes);
        case RespValue::Type::Error:
            return QStringLiteral("ERR ") + QString::fromUtf8(value.bytes);
        case RespValue::Type::Integer:
            return QString::number(value.number);
        case RespValue::Type::Nil:
            return QString();
        case RespValue::Type::Array: {
            QStringList parts;
            for (const RespValue &item : value.items) {
                parts.append(scalarString(item));
            }
            return parts.join(QLatin1Char(' '));
        }
        }
        return QString();
    }

    QJsonObject respToPayload(const RespValue &value)
    {
        QJsonArray rows;
        if (value.type == RespValue::Type::Array) {
            for (const RespValue &item : value.items) {
                QJsonArray row;
                if (item.type == RespValue::Type::Array) {
                    for (const RespValue &sub : item.items) {
                        row.append(scalarString(sub));
                    }
                } else {
                    row.append(scalarString(item));
                }
                rows.append(row);
            }
        } else {
            QJsonArray row;
            row.append(scalarString(value));
            rows.append(row);
        }
        return resultPayload(singleSet({QStringLiteral("result")}, rows));
    }

    void finish(bool ok, const QJsonObject &payload)
    {
        if (m_replied) {
            return;
        }
        m_replied = true;
        m_timer->stop();
        m_socket->disconnectFromHost();
        m_reply(ok, payload);
        deleteLater();
    }

    XToolWebBridge::ReplyFn m_reply;
    QTcpSocket *m_socket = nullptr;
    QTimer *m_timer = nullptr;
    QList<QStringList> m_queue;
    QByteArray m_buffer;
    bool m_waiting = false;
    bool m_replied = false;
};

/** Shared QProcess runner: timeout, stderr handling and pluggable output parser. */
class ClientTask : public QObject
{
public:
    ClientTask(QObject *parent, const XToolWebBridge::ReplyFn &reply,
               const QString &exe, const QStringList &args,
               const QProcessEnvironment &environment, const QByteArray &input,
               int timeoutMs, const QString &codePrefix, const Parser &parser)
        : QObject(parent), m_reply(reply), m_parser(parser), m_codePrefix(codePrefix),
          m_input(input)
    {
        m_process = new QProcess(this);
        m_process->setProcessEnvironment(environment);
        connect(m_process, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
            if (error == QProcess::FailedToStart) {
                finish(false, errorPayload(m_codePrefix + QStringLiteral("_START_FAILED"),
                                           QStringLiteral("无法启动客户端：%1").arg(m_process->errorString())));
            }
        });
        connect(m_process, QOverload<int, QProcess::ExitStatus>::of(&QProcess::finished), this,
                [this](int exitCode, QProcess::ExitStatus status) {
                    if (m_done) {
                        return;
                    }
                    m_done = true;
                    const QByteArray stdoutData = m_process->readAllStandardOutput();
                    const QByteArray stderrData = m_process->readAllStandardError();
                    if (m_timedOut) {
                        finish(false, errorPayload(m_codePrefix + QStringLiteral("_TIMEOUT"),
                                                   QStringLiteral("命令执行超时")));
                        return;
                    }
                    if (status != QProcess::NormalExit || exitCode != 0) {
                        QString message = QString::fromUtf8(stderrData).trimmed();
                        if (message.isEmpty()) {
                            message = QString::fromUtf8(stdoutData).trimmed();
                        }
                        if (message.isEmpty()) {
                            message = QStringLiteral("客户端退出码 %1").arg(exitCode);
                        }
                        finish(false, errorPayload(m_codePrefix + QStringLiteral("_FAILED"), message));
                        return;
                    }
                    finish(true, m_parser(stdoutData, stderrData));
                });
        m_timer = new QTimer(this);
        m_timer->setSingleShot(true);
        connect(m_timer, &QTimer::timeout, this, [this]() {
            if (!m_done) {
                m_timedOut = true;
                m_process->kill();
            }
        });
        m_timer->start(timeoutMs);
        m_process->start(exe, args);
        if (!m_input.isEmpty()) {
            m_process->write(m_input);
            if (!m_input.endsWith('\n')) {
                m_process->write("\n");
            }
        }
        m_process->closeWriteChannel();
    }

private:
    void finish(bool ok, const QJsonObject &payload)
    {
        if (m_replied) {
            return;
        }
        m_replied = true;
        m_timer->stop();
        m_reply(ok, payload);
        deleteLater();
    }

    XToolWebBridge::ReplyFn m_reply;
    Parser m_parser;
    QString m_codePrefix;
    QByteArray m_input;
    QProcess *m_process = nullptr;
    QTimer *m_timer = nullptr;
    bool m_done = false;
    bool m_replied = false;
    bool m_timedOut = false;
};

int intParam(const QJsonObject &params, const QString &key, int fallback)
{
    const QJsonValue value = params.value(key);
    if (value.isDouble()) {
        return qBound(1, static_cast<int>(value.toDouble()), 65535);
    }
    if (value.isString()) {
        bool ok = false;
        const int parsed = value.toString().toInt(&ok);
        if (ok) {
            return qBound(1, parsed, 65535);
        }
    }
    return fallback;
}

QString strParam(const QJsonObject &params, const QString &key)
{
    const QJsonValue value = params.value(key);
    return value.isString() ? value.toString() : QString();
}

int dbIndexParam(const QJsonObject &params)
{
    const QJsonValue value = params.value(QStringLiteral("database"));
    if (value.isDouble()) {
        return qBound(0, static_cast<int>(value.toDouble()), 15);
    }
    if (value.isString()) {
        bool ok = false;
        const int parsed = value.toString().toInt(&ok);
        if (ok) {
            return qBound(0, parsed, 15);
        }
    }
    return 0;
}

void guard(bool databaseAllowed, const QString &client, const QString &displayName,
           const XToolWebBridge::ReplyFn &reply, const std::function<void()> &next)
{
    if (!databaseAllowed) {
        reply(false, errorPayload(QStringLiteral("DATABASE_PERMISSION_REQUIRED"),
                                  QStringLiteral("This plugin does not declare the \"database\" permission.")));
        return;
    }
    if (client.isEmpty()) {
        reply(false, errorPayload(QStringLiteral("DB_CLIENT_NOT_FOUND"),
                                  QStringLiteral("未找到 %1 客户端，请安装后加入 PATH 或用环境变量指定路径。").arg(displayName)));
        return;
    }
    next();
}

} // namespace

namespace WebPluginDbClients {

void registerHandlers(XToolWebBridge *bridge, bool databaseAllowed)
{
    if (!bridge) {
        return;
    }

    // --- PostgreSQL via psql --csv ---
    bridge->registerHandler(
        QStringLiteral("postgres.query"),
        [bridge, databaseAllowed](const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            const QString sql = strParam(params, QStringLiteral("sql")).trimmed();
            const QString host = strParam(params, QStringLiteral("host"));
            const QString user = strParam(params, QStringLiteral("username"));
            if (sql.isEmpty() || host.isEmpty() || user.isEmpty()) {
                reply(false, errorPayload(QStringLiteral("INVALID_PARAMS"),
                                          QStringLiteral("host, username and sql are required")));
                return;
            }
            if (!databaseAllowed) {
                reply(false, errorPayload(
                    QStringLiteral("DATABASE_PERMISSION_REQUIRED"),
                    QStringLiteral("This plugin does not declare the \"database\" permission.")));
                return;
            }
            const QString psql = WebPluginDbRuntime::preferNativeRuntime()
                                     ? QString()
                                     : findClient("XTOOL_PSQL", QStringLiteral("psql"), {
                QStringLiteral("C:/Program Files/PostgreSQL/16/bin/psql.exe"),
                QStringLiteral("C:/Program Files/PostgreSQL/15/bin/psql.exe"),
                QStringLiteral("C:/Program Files/PostgreSQL/14/bin/psql.exe"),
                QStringLiteral("/opt/homebrew/bin/psql"),
                QStringLiteral("/usr/local/bin/psql"),
                QStringLiteral("/usr/bin/psql"),
            });
            if (psql.isEmpty()) {
                QString runtimeError;
                if (!WebPluginDbRuntime::ensureEngineRuntime(QStringLiteral("postgres"),
                                                             &runtimeError)) {
                    reply(false, errorPayload(
                        QStringLiteral("DB_CLIENT_NOT_FOUND"),
                        QStringLiteral("未找到 psql 客户端，自动准备 PostgreSQL 原生驱动失败：%1")
                            .arg(runtimeError)));
                    return;
                }
                const int timeout = qBound(
                    1000, static_cast<int>(params.value(QStringLiteral("timeoutMs")).toDouble(120000)),
                    600000);
                QJsonObject nativeParams;
                nativeParams.insert(QStringLiteral("host"), host);
                nativeParams.insert(QStringLiteral("port"), intParam(params, QStringLiteral("port"), 5432));
                nativeParams.insert(QStringLiteral("username"), user);
                nativeParams.insert(QStringLiteral("password"), strParam(params, QStringLiteral("password")));
                nativeParams.insert(QStringLiteral("database"), strParam(params, QStringLiteral("database")));
                nativeParams.insert(QStringLiteral("sql"), sql);
                nativeParams.insert(QStringLiteral("timeoutMs"), timeout);
                WebPluginDbRuntime::queryNativeAsync(
                    QStringLiteral("postgres"), nativeParams, bridge,
                    [reply](bool ok, const QJsonObject &payload) { reply(ok, payload); });
                return;
            }
            guard(databaseAllowed, psql, QStringLiteral("psql"), reply, [=]() {
                QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
                const QString password = strParam(params, QStringLiteral("password"));
                if (!password.isEmpty()) {
                    env.insert(QStringLiteral("PGPASSWORD"), password);
                } else {
                    env.remove(QStringLiteral("PGPASSWORD"));
                }
                const int port = intParam(params, QStringLiteral("port"), 5432);
                const QString database = strParam(params, QStringLiteral("database"));
                QStringList args = {QStringLiteral("-X"), QStringLiteral("-q"),
                                    QStringLiteral("--csv"), QStringLiteral("--no-psqlrc"),
                                    QStringLiteral("--host=") + host,
                                    QStringLiteral("--port=") + QString::number(port),
                                    QStringLiteral("--username=") + user};
                if (!database.isEmpty()) {
                    args << QStringLiteral("--dbname=") + database;
                }
                args << QStringLiteral("-f") << QStringLiteral("-");
                const int timeout = qBound(1000, static_cast<int>(params.value(QStringLiteral("timeoutMs")).toDouble(120000)), 600000);
                new ClientTask(bridge, reply, psql, args, env, sql.toUtf8(), timeout,
                               QStringLiteral("POSTGRES"), parsePsql);
            });
        });

    // --- Redis via native RESP over TCP (no external redis-cli required) ---
    bridge->registerHandler(
        QStringLiteral("redis.command"),
        [bridge, databaseAllowed](const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            const QStringList command = commandArgs(params);
            const QString host = strParam(params, QStringLiteral("host"));
            if (command.isEmpty() || host.isEmpty()) {
                reply(false, errorPayload(QStringLiteral("INVALID_PARAMS"),
                                          QStringLiteral("host and command are required")));
                return;
            }
            if (!databaseAllowed) {
                reply(false, errorPayload(QStringLiteral("DATABASE_PERMISSION_REQUIRED"),
                                          QStringLiteral("This plugin does not declare the \"database\" permission.")));
                return;
            }
            const int port = intParam(params, QStringLiteral("port"), 6379);
            const int db = dbIndexParam(params);
            const QString username = strParam(params, QStringLiteral("username"));
            const QString password = strParam(params, QStringLiteral("password"));
            const int timeout = qBound(1000, static_cast<int>(params.value(QStringLiteral("timeoutMs")).toDouble(30000)), 600000);
            new RedisTask(bridge, reply, host, port, username, password, db, command, timeout);
        });

    // --- MongoDB via mongosh --eval with EJSON output ---
    bridge->registerHandler(
        QStringLiteral("mongo.command"),
        [bridge, databaseAllowed](const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            const QString command = strParam(params, QStringLiteral("command")).trimmed();
            const QString host = strParam(params, QStringLiteral("host"));
            if (command.isEmpty() || host.isEmpty()) {
                reply(false, errorPayload(QStringLiteral("INVALID_PARAMS"),
                                          QStringLiteral("host and command are required")));
                return;
            }
            if (!databaseAllowed) {
                reply(false, errorPayload(
                    QStringLiteral("DATABASE_PERMISSION_REQUIRED"),
                    QStringLiteral("This plugin does not declare the \"database\" permission.")));
                return;
            }
            QString mongosh = WebPluginDbRuntime::preferNativeRuntime()
                                  ? QString()
                                  : findClient("XTOOL_MONGOSH", QStringLiteral("mongosh"), {
                QStringLiteral("C:/Program Files/mongosh/mongosh.exe"),
                QStringLiteral("C:/Program Files/MongoDB/mongosh/mongosh.exe"),
                QStringLiteral("/opt/homebrew/bin/mongosh"),
                QStringLiteral("/usr/local/bin/mongosh"),
                QStringLiteral("/usr/bin/mongosh"),
            });
            if (mongosh.isEmpty()) {
                QString runtimeError;
                if (!WebPluginDbRuntime::ensureEngineRuntime(QStringLiteral("mongo"),
                                                             &runtimeError)) {
                    reply(false, errorPayload(
                        QStringLiteral("DB_CLIENT_NOT_FOUND"),
                        QStringLiteral("未找到 mongosh 客户端，自动准备 MongoDB Shell 失败：%1")
                            .arg(runtimeError)));
                    return;
                }
                mongosh = WebPluginDbRuntime::findManagedClient(QStringLiteral("mongo"),
                                                                &runtimeError);
                if (mongosh.isEmpty()) {
                    reply(false, errorPayload(
                        QStringLiteral("DB_CLIENT_NOT_FOUND"),
                        QStringLiteral("未找到下载后的 mongosh：%1").arg(runtimeError)));
                    return;
                }
            }
            guard(databaseAllowed, mongosh, QStringLiteral("mongosh"), reply, [=]() {
                const int port = intParam(params, QStringLiteral("port"), 27017);
                const QString database = strParam(params, QStringLiteral("database"));
                const QString user = strParam(params, QStringLiteral("username"));
                const QString password = strParam(params, QStringLiteral("password"));
                const QString authSource = strParam(params, QStringLiteral("authSource"));
                QStringList args = {QStringLiteral("--quiet"),
                                    QStringLiteral("--host"), host,
                                    QStringLiteral("--port"), QString::number(port)};
                if (!database.isEmpty()) {
                    args << database;
                }
                if (!user.isEmpty()) {
                    args << QStringLiteral("--username") << user;
                }
                if (!password.isEmpty()) {
                    // mongosh accepts --password without a value and reads from stdin;
                    // passing it directly keeps the connection non-interactive.
                    args << QStringLiteral("--password") << password;
                }
                if (!authSource.isEmpty() || !user.isEmpty()) {
                    args << QStringLiteral("--authenticationDatabase") << (authSource.isEmpty() ? QStringLiteral("admin") : authSource);
                }
                const QString wrapped = QStringLiteral("const __v = (%1); print(EJSON.stringify(__v && typeof __v.toArray === 'function' ? __v.toArray() : __v));").arg(command);
                args << QStringLiteral("--eval") << wrapped;
                QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
                const int timeout = qBound(1000, static_cast<int>(params.value(QStringLiteral("timeoutMs")).toDouble(120000)), 600000);
                new ClientTask(bridge, reply, mongosh, args, env, {}, timeout,
                               QStringLiteral("MONGO"), parseMongoJson);
            });
        });
}

} // namespace WebPluginDbClients
