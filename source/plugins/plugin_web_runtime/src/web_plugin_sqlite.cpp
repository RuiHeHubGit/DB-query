#include "web_plugin_sqlite.h"

#include "web_plugin_bridge.h"
#include "web_plugin_fs.h"
#include "web_plugin_manifest.h"
#include "third_party/sqlite3/sqlite3.h"

#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonParseError>
#include <QMutex>
#include <QMutexLocker>
#include <QThread>

#include <memory>

namespace {

QJsonObject errorPayload(const QString &code, const QString &message)
{
    QJsonObject out;
    out.insert(QStringLiteral("code"), code);
    out.insert(QStringLiteral("message"), message);
    return out;
}

QJsonObject errorResult(const QString &code, const QString &message)
{
    QJsonObject out;
    out.insert(QStringLiteral("success"), false);
    out.insert(QStringLiteral("error"), errorPayload(code, message));
    return out;
}

WebPluginManifest manifestFor(const QString &pluginId, const QString &packageRoot)
{
    static QMutex mutex;
    static QHash<QString, WebPluginManifest> cache;
    const QString key = packageRoot + QLatin1Char('|') + pluginId;
    {
        QMutexLocker locker(&mutex);
        auto it = cache.constFind(key);
        if (it != cache.constEnd()) {
            return it.value();
        }
    }

    WebPluginManifest manifest;
    manifest.id = pluginId;
    QFile file(QDir(packageRoot).filePath(QStringLiteral("plugin.json")));
    if (file.open(QIODevice::ReadOnly)) {
        const QJsonDocument doc = QJsonDocument::fromJson(file.readAll());
        if (doc.isObject()) {
            WebPluginManifest parsed;
            QString parseError;
            if (WebPluginManifestJson::parseObject(doc.object(), &parsed, &parseError)) {
                if (parsed.id.isEmpty()) {
                    parsed.id = pluginId;
                }
                manifest = parsed;
            }
        }
    }
    {
        QMutexLocker locker(&mutex);
        cache.insert(key, manifest);
    }
    return manifest;
}

struct TimeoutContext {
    QElapsedTimer timer;
    qint64 timeoutMs = 120000;
};

int progressHandler(void *opaque)
{
    auto *ctx = static_cast<TimeoutContext *>(opaque);
    if (!ctx) {
        return 0;
    }
    return ctx->timeoutMs > 0 && ctx->timer.elapsed() > ctx->timeoutMs ? 1 : 0;
}

QJsonValue cellValue(sqlite3_stmt *stmt, int column)
{
    switch (sqlite3_column_type(stmt, column)) {
    case SQLITE_NULL:
        return QJsonValue(QJsonValue::Null);
    case SQLITE_INTEGER:
        return QJsonValue(QString::number(sqlite3_column_int64(stmt, column)));
    case SQLITE_FLOAT:
        // 15 significant digits matches SQLite's own REAL text formatting.
        return QJsonValue(QString::number(sqlite3_column_double(stmt, column), 'g', 15));
    case SQLITE_BLOB: {
        const void *blob = sqlite3_column_blob(stmt, column);
        const int size = sqlite3_column_bytes(stmt, column);
        if (!blob || size <= 0) {
            return QJsonValue(QStringLiteral("X''"));
        }
        const QByteArray bytes(static_cast<const char *>(blob), size);
        const QString hex = QString::fromLatin1(bytes.toHex());
        if (size > 256) {
            return QJsonValue(QStringLiteral("X'%1…' (%2 bytes)")
                                  .arg(hex.left(128))
                                  .arg(size));
        }
        return QJsonValue(QStringLiteral("X'%1'").arg(hex));
    }
    case SQLITE_TEXT:
    default: {
        const unsigned char *text = sqlite3_column_text(stmt, column);
        const int size = sqlite3_column_bytes(stmt, column);
        if (!text || size <= 0) {
            return QJsonValue(QString());
        }
        return QJsonValue(QString::fromUtf8(reinterpret_cast<const char *>(text), size));
    }
    }
}

bool isInterrupt(int rc)
{
    return rc == SQLITE_INTERRUPT;
}

QString errorCodeFor(int rc)
{
    return rc == SQLITE_INTERRUPT ? QStringLiteral("SQLITE_TIMEOUT")
                                  : QStringLiteral("SQLITE_ERROR");
}

QJsonObject executeSqlite(const QString &path, const QString &sql, bool readOnly, int timeoutMs)
{
    sqlite3 *db = nullptr;
    const int openFlags = readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE;
    int rc = sqlite3_open_v2(path.toUtf8().constData(), &db, openFlags, nullptr);
    if (rc != SQLITE_OK) {
        const QString message = db ? QString::fromUtf8(sqlite3_errmsg(db))
                                   : QStringLiteral("无法打开 SQLite 数据库文件");
        if (db) {
            sqlite3_close(db);
        }
        return errorResult(QStringLiteral("SQLITE_OPEN_FAILED"), message);
    }

    sqlite3_busy_timeout(db, qBound(1000, timeoutMs < 5000 ? timeoutMs : 5000, 5000));
    TimeoutContext timeout;
    timeout.timeoutMs = timeoutMs;
    timeout.timer.start();
    sqlite3_progress_handler(db, 1000, progressHandler, &timeout);

    const QByteArray sqlUtf8 = sql.toUtf8();
    const char *tail = sqlUtf8.constData();
    QJsonArray resultSets;
    const qint64 changesBefore = sqlite3_total_changes64(db);
    bool anyStatement = false;
    QString failCode;
    QString failMessage;

    while (tail && *tail) {
        // Stop early when a comment/whitespace-only tail remains.
        const char *p = tail;
        while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') {
            ++p;
        }
        if (*p == '\0') {
            break;
        }

        sqlite3_stmt *stmt = nullptr;
        const char *next = nullptr;
        rc = sqlite3_prepare_v2(db, tail, -1, &stmt, &next);
        if (rc != SQLITE_OK) {
            failCode = errorCodeFor(rc);
            failMessage = isInterrupt(rc)
                              ? QStringLiteral("SQL 执行超时（超过 %1 ms），已中断").arg(timeoutMs)
                              : QString::fromUtf8(sqlite3_errmsg(db));
            if (stmt) {
                sqlite3_finalize(stmt);
            }
            break;
        }
        tail = next;
        if (!stmt) {
            continue;
        }
        anyStatement = true;

        const int columnCount = sqlite3_column_count(stmt);
        QJsonArray columns;
        for (int c = 0; c < columnCount; ++c) {
            const char *name = sqlite3_column_name(stmt, c);
            columns.append(QString::fromUtf8(name ? name : ""));
        }
        QJsonArray rows;
        while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
            QJsonArray row;
            for (int c = 0; c < columnCount; ++c) {
                row.append(cellValue(stmt, c));
            }
            rows.append(row);
        }
        if (rc != SQLITE_DONE) {
            failCode = errorCodeFor(rc);
            failMessage = isInterrupt(rc)
                              ? QStringLiteral("SQL 执行超时（超过 %1 ms），已中断").arg(timeoutMs)
                              : QString::fromUtf8(sqlite3_errmsg(db));
            sqlite3_finalize(stmt);
            break;
        }
        if (columnCount > 0) {
            QJsonObject set;
            set.insert(QStringLiteral("columns"), columns);
            set.insert(QStringLiteral("rows"), rows);
            resultSets.append(set);
        }
        sqlite3_finalize(stmt);
    }

    const qint64 changed = sqlite3_total_changes64(db) - changesBefore;
    sqlite3_progress_handler(db, 0, nullptr, nullptr);
    sqlite3_close(db);

    if (!failCode.isEmpty()) {
        return errorResult(failCode, failMessage);
    }

    QJsonObject out;
    out.insert(QStringLiteral("success"), true);
    out.insert(QStringLiteral("resultSets"), resultSets);
    out.insert(QStringLiteral("warnings"), QString());
    if (resultSets.isEmpty()) {
        out.insert(QStringLiteral("message"),
                   anyStatement ? QStringLiteral("执行成功，影响 %1 行").arg(changed)
                                : QString());
    } else {
        out.insert(QStringLiteral("message"), QString());
    }
    return out;
}

} // namespace

namespace WebPluginSqlite {

void registerHandlers(XToolWebBridge *bridge, bool databaseAllowed,
                      const QString &pluginId, const QString &packageRoot)
{
    if (!bridge) {
        return;
    }

    bridge->registerHandler(
        QStringLiteral("sqlite.query"),
        [bridge, databaseAllowed, pluginId, packageRoot](
            const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            if (!databaseAllowed) {
                reply(false, errorPayload(
                    QStringLiteral("DATABASE_PERMISSION_REQUIRED"),
                    QStringLiteral("This plugin does not declare the \"database\" permission.")));
                return;
            }
            const QString sql = params.value(QStringLiteral("sql")).toString().trimmed();
            const QString rawPath = params.value(QStringLiteral("path")).toString().trimmed();
            if (sql.isEmpty() || rawPath.isEmpty()) {
                reply(false, errorPayload(QStringLiteral("INVALID_PARAMS"),
                                          QStringLiteral("path and sql are required")));
                return;
            }
            const bool readOnlyRequested = params.value(QStringLiteral("readOnly")).toBool(false);
            const int timeoutMs = qBound(
                1000, static_cast<int>(params.value(QStringLiteral("timeoutMs")).toDouble(120000)),
                600000);

            const WebPluginManifest manifest = manifestFor(pluginId, packageRoot);
            if (!manifest.hasPermission(QStringLiteral("filesystem"))) {
                reply(false, errorPayload(
                    QStringLiteral("FS_PERMISSION_REQUIRED"),
                    QStringLiteral("SQLite 支持需要在 plugin.json 中声明 \"filesystem\" 权限")));
                return;
            }

            WebPluginFs::Access access = WebPluginFs::checkAccess(
                manifest, packageRoot, rawPath, !readOnlyRequested);
            if (!readOnlyRequested && access.decision != WebPluginFs::Decision::Allow) {
                // A read-only grant (fs.roots mode "r" or an r grant) still allows SELECTs.
                const WebPluginFs::Access readAccess = WebPluginFs::checkAccess(
                    manifest, packageRoot, rawPath, false);
                if (readAccess.decision == WebPluginFs::Decision::Allow) {
                    access = readAccess;
                }
            }
            if (access.decision == WebPluginFs::Decision::SensitiveDenied) {
                reply(false, errorPayload(
                    QStringLiteral("FS_SENSITIVE_DENIED"),
                    QStringLiteral("路径位于系统敏感目录，不允许插件访问")));
                return;
            }
            if (access.decision != WebPluginFs::Decision::Allow) {
                reply(false, errorPayload(
                    QStringLiteral("FS_OUT_OF_SCOPE"),
                    QStringLiteral("SQLite 数据库文件不在授权范围内：请在连接设置中点击「浏览…」选择该文件，或在提示中允许访问")));
                return;
            }
            const QString resolvedPath = access.resolvedPath;
            if (resolvedPath.isEmpty()) {
                reply(false, errorPayload(QStringLiteral("INVALID_PARAMS"),
                                          QStringLiteral("无效的数据库文件路径")));
                return;
            }
            const QFileInfo info(resolvedPath);
            if (!info.exists()) {
                reply(false, errorPayload(
                    QStringLiteral("SQLITE_NOT_FOUND"),
                    QStringLiteral("数据库文件不存在：%1").arg(resolvedPath)));
                return;
            }
            if (info.isDir()) {
                reply(false, errorPayload(
                    QStringLiteral("SQLITE_NOT_FILE"),
                    QStringLiteral("路径不是数据库文件：%1").arg(resolvedPath)));
                return;
            }

            const bool readOnly = readOnlyRequested || !access.canWrite;
            auto result = std::make_shared<QJsonObject>();
            QThread *thread = QThread::create([resolvedPath, sql, readOnly, timeoutMs, result]() {
                *result = executeSqlite(resolvedPath, sql, readOnly, timeoutMs);
            });
            if (!thread) {
                reply(false, errorPayload(QStringLiteral("SQLITE_ERROR"),
                                          QStringLiteral("无法启动 SQLite 查询线程")));
                return;
            }
            QObject::connect(
                thread, &QThread::finished, bridge,
                [thread, result, reply]() {
                    thread->deleteLater();
                    const bool ok = result->value(QStringLiteral("success")).toBool(false);
                    if (ok) {
                        reply(true, *result);
                    } else {
                        reply(false, result->value(QStringLiteral("error")).toObject());
                    }
                },
                Qt::QueuedConnection);
            thread->start();
        });
}

} // namespace WebPluginSqlite
