#ifndef DBQ_MCP_STORE_H
#define DBQ_MCP_STORE_H

#include <QJsonObject>
#include <QString>

namespace dbq {

/** Path to the shared storage.json used by the DB Query web plugin. */
QString storagePath();

QJsonObject loadStorage();
bool saveStorage(const QJsonObject &store, QString *errorOut = nullptr);

/** Find a connection by id or exact name; returns an empty object if not found. */
QJsonObject findConnection(const QJsonObject &store, const QString &ref);

/** Active connection (falls back to the first configured one). */
QJsonObject activeConnection(const QJsonObject &store, QString *activeIdOut = nullptr);

/** Connection summary safe to return to an AI client (no passwords/tokens). */
QJsonObject connectionSummary(const QJsonObject &conn, const QString &activeId);

/** Sites map with sensitive auth header values masked. */
QJsonObject maskSites(const QJsonObject &sites);

} // namespace dbq

#endif // DBQ_MCP_STORE_H
