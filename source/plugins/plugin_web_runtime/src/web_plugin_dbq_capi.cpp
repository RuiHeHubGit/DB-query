#include "web_plugin_dbq_capi.h"

#include "web_plugin_bridge.h"
#include "web_plugin_db_clients.h"
#include "web_plugin_mysql.h"
#include "web_plugin_sqlite.h"
#include "xtool_data_paths.h"

#include <QEventLoop>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTimer>
#include <cstring>

namespace {

constexpr const char *kPluginId = "db-query-web";

QJsonObject errorPayload(const QString &message)
{
    QJsonObject payload;
    payload.insert(QStringLiteral("error"), message);
    return payload;
}

class HeadlessDbBridge
{
public:
    HeadlessDbBridge()
        : m_bridge(QString::fromLatin1(kPluginId), nullptr)
    {
        WebPluginMysql::registerHandlers(&m_bridge, true);
        WebPluginDbClients::registerHandlers(&m_bridge, true);
        WebPluginSqlite::registerHandlers(&m_bridge, true,
                                          QString::fromLatin1(kPluginId),
                                          xtool::paths::webPluginDirectory(
                                              QString::fromLatin1(kPluginId)));
    }

    QJsonObject call(const QString &method, const QJsonObject &params, int timeoutMs)
    {
        struct Pending {
            QEventLoop *loop = nullptr;
            bool finished = false;
            bool ok = false;
            QJsonObject payload;
        } pending;

        QEventLoop loop;
        pending.loop = &loop;
        QTimer timer;
        timer.setSingleShot(true);
        timer.setInterval(timeoutMs > 0 ? timeoutMs : 150000);
        QObject::connect(&timer, &QTimer::timeout, &loop, &QEventLoop::quit);

        m_bridge.invokeLocal(
            method, params,
            [&pending](bool ok, const QJsonObject &payload) {
                pending.ok = ok;
                pending.payload = payload;
                pending.finished = true;
                if (pending.loop && pending.loop->isRunning()) {
                    pending.loop->quit();
                }
            });

        timer.start();
        loop.exec();

        QJsonObject result;
        if (!pending.finished) {
            result.insert(QStringLiteral("ok"), false);
            result.insert(QStringLiteral("payload"),
                          errorPayload(QStringLiteral("database query timed out")));
            return result;
        }
        result.insert(QStringLiteral("ok"), pending.ok);
        result.insert(QStringLiteral("payload"), pending.payload);
        return result;
    }

private:
    XToolWebBridge m_bridge;
};

HeadlessDbBridge &headlessBridge()
{
    static HeadlessDbBridge bridge;
    return bridge;
}

int writeJsonBuffer(const QByteArray &json, char *buf, int cap)
{
    const int need = json.size() + 1;
    if (!buf || cap < need) {
        return -need;
    }
    std::memcpy(buf, json.constData(), static_cast<size_t>(json.size()));
    buf[json.size()] = '\0';
    return json.size();
}

} // namespace

int xtool_dbq_invoke(const char *method, const char *paramsJson,
                     char *buf, int cap, int timeoutMs)
{
    const QString m = QString::fromUtf8(method ? method : "");
    QJsonObject params;
    bool paramsValid = true;
    if (paramsJson && *paramsJson) {
        const QJsonDocument doc = QJsonDocument::fromJson(QByteArray(paramsJson));
        if (doc.isObject()) {
            params = doc.object();
        } else {
            paramsValid = false;
        }
    }
    QJsonObject result;
    if (m.isEmpty() || !paramsValid) {
        result.insert(QStringLiteral("ok"), false);
        result.insert(QStringLiteral("payload"),
                      errorPayload(QStringLiteral("invalid method or params")));
    } else {
        result = headlessBridge().call(m, params, timeoutMs);
    }
    return writeJsonBuffer(QJsonDocument(result).toJson(QJsonDocument::Compact), buf, cap);
}
