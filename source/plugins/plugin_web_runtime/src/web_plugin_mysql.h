#ifndef WEB_PLUGIN_MYSQL_H
#define WEB_PLUGIN_MYSQL_H

class XToolWebBridge;

/**
 * Direct MySQL query bridge for web plugins ("mysql.query").
 *
 * Web pages cannot open raw TCP sockets. The host runs the local mysql client
 * with the user-supplied host/port/account/password and returns structured
 * result sets. The bridge is only available to plugins declaring the
 * "database" permission.
 */
namespace WebPluginMysql {
void registerHandlers(XToolWebBridge *bridge, bool databaseAllowed);
}

#endif // WEB_PLUGIN_MYSQL_H
