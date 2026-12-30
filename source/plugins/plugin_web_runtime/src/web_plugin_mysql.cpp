#include "web_plugin_mysql.h"

#include "web_plugin_bridge.h"
#include "web_plugin_db_runtime.h"

#include <QFileInfo>
#include <QDir>
#include <QJsonArray>
#include <QJsonObject>
#include <QJsonValue>
#include <QProcess>
#include <QProcessEnvironment>
#include <QStandardPaths>
#include <QTimer>
#include <QXmlStreamReader>

namespace {

QString findMysqlClient()
{
    const QString inPath = QStandardPaths::findExecutable(QStringLiteral("mysql"));
    if (!inPath.isEmpty()) {
        return inPath;
    }
    const QStringList extra = {
        QStringLiteral("C:/Program Files/MySQL/MySQL Server 8.0/bin/mysql.exe"),
        QStringLiteral("C:/Program Files/MySQL/MySQL Server 8.4/bin/mysql.exe"),
        QStringLiteral("C:/Program Files/MariaDB 11.4/bin/mysql.exe"),
        QStringLiteral("/opt/homebrew/bin/mysql"),
        QStringLiteral("/usr/local/bin/mysql"),
        QStringLiteral("/usr/bin/mysql"),
    };
    for (const QString &path : extra) {
        if (QFileInfo::exists(path)) {
            return path;
        }
    }
    // Portable / per-user installs (mysql-8.4.13-winx64, scoop, etc.) are often
    // not on PATH. Find the newest mysql-* directory under the user's home so
    // the bridge works for those installs without changing global settings.
    const QDir mysqlHome = QDir(QDir::homePath() + QStringLiteral("/mysql"));
    if (mysqlHome.exists()) {
        const QStringList versions = mysqlHome.entryList(
            QStringList() << QStringLiteral("mysql-*"),
            QDir::Dirs | QDir::NoDotAndDotDot,
            QDir::Name | QDir::Reversed);
        for (const QString &version : versions) {
            const QString exe = mysqlHome.filePath(
                version + QStringLiteral("/bin/mysql.exe"));
            if (QFileInfo::exists(exe)) {
                return exe;
            }
            const QString unixExe = mysqlHome.filePath(
                version + QStringLiteral("/bin/mysql"));
            if (QFileInfo::exists(unixExe)) {
                return unixExe;
            }
        }
    }
    const QStringList userCandidates = {
        QDir::homePath() + QStringLiteral("/scoop/apps/mysql/current/bin/mysql.exe"),
        QDir::homePath() + QStringLiteral("/scoop/apps/mariadb/current/bin/mysql.exe"),
        QStringLiteral("C:/xampp/mysql/bin/mysql.exe"),
        QDir::homePath() + QStringLiteral("/scoop/apps/mysql/current/bin/mysql"),
        QDir::homePath() + QStringLiteral("/scoop/apps/mariadb/current/bin/mysql"),
    };
    for (const QString &path : userCandidates) {
        if (QFileInfo::exists(path)) {
            return path;
        }
    }
    const QString mysqlHomeEnv = qEnvironmentVariable("MYSQL_HOME");
    if (!mysqlHomeEnv.isEmpty()) {
        const QString envExe = QDir(mysqlHomeEnv).filePath(QStringLiteral("bin/mysql.exe"));
        if (QFileInfo::exists(envExe)) {
            return envExe;
        }
        const QString envUnixExe = QDir(mysqlHomeEnv).filePath(QStringLiteral("bin/mysql"));
        if (QFileInfo::exists(envUnixExe)) {
            return envUnixExe;
        }
    }
    return {};
}

QJsonObject errorPayload(const QString &code, const QString &message)
{
    QJsonObject out;
    out.insert(QStringLiteral("code"), code);
    out.insert(QStringLiteral("message"), message);
    return out;
}

bool isNilField(const QXmlStreamAttributes &attributes)
{
    for (const QXmlStreamAttribute &attribute : attributes) {
        if (attribute.name() == QLatin1String("nil")
            && attribute.value().compare(QLatin1String("true"), Qt::CaseInsensitive) == 0) {
            return true;
        }
    }
    return false;
}

QJsonObject parseMysqlXml(const QByteArray &outBytes, const QByteArray &errBytes)
{
    QByteArray bytes = outBytes;
    const int resultAt = bytes.indexOf("<resultset");
    if (resultAt > 0) {
        bytes = bytes.mid(resultAt);
    }

    QJsonArray resultSets;
    QXmlStreamReader xml(bytes);
    QJsonArray currentRows;
    QJsonArray currentRow;
    QStringList currentColumns;
    QString currentStatement;
    bool inRow = false;

    while (!xml.atEnd()) {
        xml.readNext();
        if (xml.isStartElement()) {
            const QString tag = xml.name().toString();
            if (tag == QLatin1String("resultset")) {
                currentRows = QJsonArray();
                currentColumns.clear();
                currentStatement = xml.attributes().value(QStringLiteral("statement")).toString();
                inRow = false;
            } else if (tag == QLatin1String("row")) {
                currentRow = QJsonArray();
                inRow = true;
            } else if (tag == QLatin1String("field") && inRow) {
                const QString name = xml.attributes().value(QStringLiteral("name")).toString();
                const bool nil = isNilField(xml.attributes());
                if (currentRows.isEmpty() && !currentColumns.contains(name)) {
                    currentColumns.append(name);
                }
                const QString text = xml.readElementText(QXmlStreamReader::IncludeChildElements);
                currentRow.append(nil ? QJsonValue(QJsonValue::Null) : QJsonValue(text));
            }
        } else if (xml.isEndElement()) {
            const QString tag = xml.name().toString();
            if (tag == QLatin1String("row") && inRow) {
                currentRows.append(currentRow);
                currentRow = QJsonArray();
                inRow = false;
            } else if (tag == QLatin1String("resultset")) {
                QJsonObject set;
                set.insert(QStringLiteral("statement"), currentStatement);
                QJsonArray columns;
                for (const QString &column : currentColumns) {
                    columns.append(column);
                }
                set.insert(QStringLiteral("columns"), columns);
                set.insert(QStringLiteral("rows"), currentRows);
                resultSets.append(set);
            }
        }
    }

    QJsonObject out;
    out.insert(QStringLiteral("success"), true);
    out.insert(QStringLiteral("resultSets"), resultSets);
    out.insert(QStringLiteral("warnings"), QString::fromUtf8(errBytes).trimmed());
    if (resultSets.isEmpty()) {
        QString text = QString::fromUtf8(outBytes).trimmed();
        if (text.startsWith(QLatin1String("<"))) {
            text.clear();
        }
        out.insert(QStringLiteral("message"), text);
    } else {
        out.insert(QStringLiteral("message"), QString());
    }
    return out;
}

class MysqlQueryTask : public QObject
{
public:
    MysqlQueryTask(QJsonObject params, XToolWebBridge::ReplyFn reply, QObject *parent)
        : QObject(parent)
        , m_params(std::move(params))
        , m_reply(std::move(reply))
    {
    }

    void start()
    {
        QString host = m_params.value(QStringLiteral("host")).toString().trimmed();
        QString username = m_params.value(QStringLiteral("username")).toString();
        QString password = m_params.value(QStringLiteral("password")).toString();
        QString database = m_params.value(QStringLiteral("database")).toString().trimmed();
        QString sql = m_params.value(QStringLiteral("sql")).toString();
        int port = m_params.value(QStringLiteral("port")).toInt(3306);
        int timeoutMs = m_params.value(QStringLiteral("timeoutMs")).toInt(120000);

        // Validate before starting a process so malformed calls never run SQL.
        if (host.isEmpty() || username.isEmpty() || sql.trimmed().isEmpty()) {
            complete(false, errorPayload(QStringLiteral("MYSQL_BAD_PARAMS"),
                                         QStringLiteral("host, username and sql are required")));
            return;
        }
        port = qBound(1, port, 65535);
        timeoutMs = qBound(1000, timeoutMs, 600000);

        const QString mysqlBin = WebPluginDbRuntime::preferNativeRuntime()
                                     ? QString()
                                     : findMysqlClient();
        if (mysqlBin.isEmpty()) {
            QString runtimeError;
            if (!WebPluginDbRuntime::ensureEngineRuntime(QStringLiteral("mysql"),
                                                         &runtimeError)) {
                complete(false, errorPayload(
                    QStringLiteral("MYSQL_CLIENT_NOT_FOUND"),
                    QStringLiteral("未找到 mysql 客户端，自动准备 MySQL 原生驱动失败：%1")
                        .arg(runtimeError)));
                return;
            }
            QJsonObject nativeParams;
            nativeParams.insert(QStringLiteral("host"), host);
            nativeParams.insert(QStringLiteral("port"), port);
            nativeParams.insert(QStringLiteral("username"), username);
            nativeParams.insert(QStringLiteral("password"), password);
            nativeParams.insert(QStringLiteral("database"), database);
            nativeParams.insert(QStringLiteral("sql"), sql);
            nativeParams.insert(QStringLiteral("timeoutMs"), timeoutMs);
            WebPluginDbRuntime::queryNativeAsync(
                QStringLiteral("mysql"), nativeParams, this,
                [this](bool ok, const QJsonObject &payload) { complete(ok, payload); });
            return;
        }

        m_process = new QProcess(this);
        QProcessEnvironment environment = QProcessEnvironment::systemEnvironment();
        if (!password.isEmpty()) {
            environment.insert(QStringLiteral("MYSQL_PWD"), password);
        } else {
            environment.remove(QStringLiteral("MYSQL_PWD"));
        }
        m_process->setProcessEnvironment(environment);

        QStringList args;
        args << QStringLiteral("--host=") + host
             << QStringLiteral("--port=") + QString::number(port)
             << QStringLiteral("--user=") + username
             << QStringLiteral("--protocol=TCP")
             << QStringLiteral("--default-character-set=utf8mb4")
             << QStringLiteral("--connect-timeout=10")
             << QStringLiteral("--xml");
        if (!database.isEmpty()) {
            args << QStringLiteral("--database=") + database;
        }

        connect(m_process, &QProcess::errorOccurred, this,
                [this](QProcess::ProcessError error) {
                    if (error == QProcess::FailedToStart) {
                        complete(false, errorPayload(
                            QStringLiteral("MYSQL_CLIENT_START_FAILED"),
                            QStringLiteral("无法启动 mysql 客户端：%1").arg(m_process->errorString())));
                    }
                });
        connect(m_process, QOverload<int, QProcess::ExitStatus>::of(&QProcess::finished),
                this, [this](int exitCode, QProcess::ExitStatus status) {
                    if (m_finished) {
                        return;
                    }
                    m_finished = true;
                    const QByteArray stdoutData = m_process->readAllStandardOutput();
                    const QByteArray stderrData = m_process->readAllStandardError();
                    if (m_timedOut) {
                        complete(false, errorPayload(QStringLiteral("MYSQL_TIMEOUT"),
                                                     QStringLiteral("查询超时")));
                        return;
                    }
                    if (status != QProcess::NormalExit || exitCode != 0) {
                        QString message = QString::fromUtf8(stderrData).trimmed();
                        if (message.isEmpty()) {
                            message = QString::fromUtf8(stdoutData).trimmed();
                        }
                        if (message.isEmpty()) {
                            message = QStringLiteral("MySQL 执行失败（exit=%1）").arg(exitCode);
                        }
                        complete(false, errorPayload(QStringLiteral("MYSQL_QUERY_FAILED"), message));
                        return;
                    }
                    complete(true, parseMysqlXml(stdoutData, stderrData));
                });

        m_timer = new QTimer(this);
        m_timer->setSingleShot(true);
        connect(m_timer, &QTimer::timeout, this, [this]() {
            if (!m_process || m_finished) {
                return;
            }
            m_timedOut = true;
            m_process->kill();
        });
        m_timer->start(timeoutMs);
        m_process->start(mysqlBin, args);
        m_process->write(sql.toUtf8());
        if (!sql.endsWith(QLatin1Char('\n'))) {
            m_process->write("\n");
        }
        m_process->closeWriteChannel();
    }

private:
    void complete(bool ok, const QJsonObject &payload)
    {
        if (m_replied) {
            return;
        }
        m_replied = true;
        if (m_timer) {
            m_timer->stop();
        }
        m_reply(ok, payload);
        deleteLater();
    }

    QJsonObject m_params;
    XToolWebBridge::ReplyFn m_reply;
    QProcess *m_process = nullptr;
    QTimer *m_timer = nullptr;
    bool m_finished = false;
    bool m_replied = false;
    bool m_timedOut = false;
};

} // namespace

namespace WebPluginMysql {

void registerHandlers(XToolWebBridge *bridge, bool databaseAllowed)
{
    if (!bridge) {
        return;
    }
    bridge->registerHandler(
        QStringLiteral("mysql.query"),
        [bridge, databaseAllowed](const QJsonObject &params,
                                  const XToolWebBridge::ReplyFn &reply) {
            if (!databaseAllowed) {
                reply(false, errorPayload(
                    QStringLiteral("DATABASE_PERMISSION_REQUIRED"),
                    QStringLiteral("This plugin does not declare the \"database\" permission.")));
                return;
            }
            auto *task = new MysqlQueryTask(params, reply, bridge);
            task->start();
        });
}

} // namespace WebPluginMysql
