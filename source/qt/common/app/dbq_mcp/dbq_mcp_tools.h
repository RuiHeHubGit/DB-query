#ifndef DBQ_MCP_TOOLS_H
#define DBQ_MCP_TOOLS_H

#include <QJsonArray>
#include <QJsonObject>

namespace dbq {

/** Native C++ MCP tool definitions and handlers for the standalone DB Query build. */
class McpTools
{
public:
    QJsonArray tools() const;
    bool hasTool(const QString &name) const;
    QJsonObject call(const QString &name, const QJsonObject &args) const;

private:
    QJsonObject queryDb(const QJsonObject &args) const;
    QJsonObject listConnections() const;
    QJsonObject getWebsiteConfig(const QJsonObject &args) const;
    QJsonObject configureWebsite(const QJsonObject &args) const;

    QJsonObject executeEngine(const QString &method, const QJsonObject &params) const;
};

} // namespace dbq

#endif // DBQ_MCP_TOOLS_H
