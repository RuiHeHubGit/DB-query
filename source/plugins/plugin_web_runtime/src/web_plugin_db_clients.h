#pragma once

class XToolWebBridge;

namespace WebPluginDbClients {

/** Register postgres.query / redis.command / mongo.command bridges. */
void registerHandlers(XToolWebBridge *bridge, bool databaseAllowed);

} // namespace WebPluginDbClients
