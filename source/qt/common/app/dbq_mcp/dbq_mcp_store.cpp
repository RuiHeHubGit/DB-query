#include "dbq_mcp_store.h"

#include "xtool_data_paths.h"

#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QSaveFile>

namespace dbq {
namespace {

constexpr const char *kPluginId = "db-query-web";

QString maskSecret(const QString &value)
{
    if (value.isEmpty()) {
        return QString();
    }
    return QStringLiteral("***");
}

} // namespace

QString storagePath()
{
    return QDir(xtool::paths::webPluginDataDirectory(QString::fromLatin1(kPluginId)))
        .filePath(QStringLiteral("storage.json"));
}

QJsonObject loadStorage()
{
    QFile file(storagePath());
    if (!file.open(QIODevice::ReadOnly)) {
        return {};
    }
    const QJsonDocument doc = QJsonDocument::fromJson(file.readAll());
    return doc.isObject() ? doc.object() : QJsonObject();
}

bool saveStorage(const QJsonObject &store, QString *errorOut)
{
    QSaveFile file(storagePath());
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        if (errorOut) {
            *errorOut = file.errorString();
        }
        return false;
    }
    const QByteArray data = QJsonDocument(store).toJson(QJsonDocument::Indented);
    if (file.write(data) != data.size()) {
        if (errorOut) {
            *errorOut = file.errorString();
        }
        return false;
    }
    if (!file.commit()) {
        if (errorOut) {
            *errorOut = file.errorString();
        }
        return false;
    }
    return true;
}

QJsonObject findConnection(const QJsonObject &store, const QString &ref)
{
    const QString key = ref.trimmed();
    if (key.isEmpty()) {
        return {};
    }
    const QJsonArray list = store.value(QStringLiteral("connections")).toArray();
    for (const QJsonValue &v : list) {
        const QJsonObject conn = v.toObject();
        if (conn.value(QStringLiteral("id")).toString() == key
            || conn.value(QStringLiteral("name")).toString() == key) {
            return conn;
        }
    }
    return {};
}

QJsonObject activeConnection(const QJsonObject &store, QString *activeIdOut)
{
    const QString activeId = store.value(QStringLiteral("activeConnectionId")).toString();
    QJsonObject conn = findConnection(store, activeId);
    if (!conn.isEmpty()) {
        if (activeIdOut) {
            *activeIdOut = activeId;
        }
        return conn;
    }
    const QJsonArray list = store.value(QStringLiteral("connections")).toArray();
    for (const QJsonValue &v : list) {
        const QJsonObject candidate = v.toObject();
        if (!candidate.isEmpty()) {
            if (activeIdOut) {
                *activeIdOut = candidate.value(QStringLiteral("id")).toString();
            }
            return candidate;
        }
    }
    if (activeIdOut) {
        activeIdOut->clear();
    }
    return {};
}

QJsonObject connectionSummary(const QJsonObject &conn, const QString &activeId)
{
    QJsonObject out;
    out.insert(QStringLiteral("id"), conn.value(QStringLiteral("id")));
    out.insert(QStringLiteral("name"), conn.value(QStringLiteral("name")));
    out.insert(QStringLiteral("type"), conn.value(QStringLiteral("type")));
    out.insert(QStringLiteral("host"), conn.value(QStringLiteral("host")));
    out.insert(QStringLiteral("port"), conn.value(QStringLiteral("port")));
    out.insert(QStringLiteral("database"), conn.value(QStringLiteral("database")));
    out.insert(QStringLiteral("file"), conn.value(QStringLiteral("file")));
    out.insert(QStringLiteral("readOnly"), conn.value(QStringLiteral("readOnly")).toBool(false));
    out.insert(QStringLiteral("active"),
               conn.value(QStringLiteral("id")).toString() == activeId);
    return out;
}

QJsonObject maskSites(const QJsonObject &sites)
{
    QJsonObject out;
    for (auto it = sites.constBegin(); it != sites.constEnd(); ++it) {
        QJsonObject site = it.value().toObject();
        const QJsonObject auth = site.value(QStringLiteral("auth")).toObject();
        if (!auth.isEmpty()) {
            QJsonObject safeAuth = auth;
            if (safeAuth.contains(QStringLiteral("cookieField"))) {
                safeAuth.insert(QStringLiteral("cookieField"), QStringLiteral("***"));
            }
            if (safeAuth.contains(QStringLiteral("headers"))) {
                QJsonObject headers = safeAuth.value(QStringLiteral("headers")).toObject();
                for (auto hit = headers.begin(); hit != headers.end(); ++hit) {
                    hit.value() = QJsonValue(maskSecret(hit.value().toString()));
                }
                safeAuth.insert(QStringLiteral("headers"), headers);
            }
            site.insert(QStringLiteral("auth"), safeAuth);
        }
        site.remove(QStringLiteral("hooks"));
        out.insert(it.key(), site);
    }
    return out;
}

} // namespace dbq
