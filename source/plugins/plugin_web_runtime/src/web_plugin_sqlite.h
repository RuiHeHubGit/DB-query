#ifndef WEB_PLUGIN_SQLITE_H
#define WEB_PLUGIN_SQLITE_H

#include <QString>

class XToolWebBridge;

namespace WebPluginSqlite {

/**
 * Register the "sqlite.query" bridge (bundled SQLite amalgamation, no external
 * client or runtime download). Queries run on a worker thread; the file path
 * is checked against the plugin filesystem scope policy (fs picks/grants).
 */
void registerHandlers(XToolWebBridge *bridge, bool databaseAllowed,
                      const QString &pluginId, const QString &packageRoot);

} // namespace WebPluginSqlite

#endif // WEB_PLUGIN_SQLITE_H
