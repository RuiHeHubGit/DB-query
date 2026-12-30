#include "web_runtime_plugin.h"

#include "web_plugin_adapter.h"
#include "web_plugin_mcp_registry.h"

#include "plugin_json_rpc.h"

#include <QDebug>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSet>
#include <QWidget>

WebRuntimePlugin::WebRuntimePlugin(QObject *parent)
    : QObject(parent)
{
}

WebRuntimePlugin::~WebRuntimePlugin()
{
    releaseAllWebAdapters();
}

PluginMeta WebRuntimePlugin::getMeta() const
{
    PluginMeta meta;
    meta.id = QStringLiteral("web_runtime");
    meta.name = QStringLiteral("Web Runtime");
    meta.version = QStringLiteral("1.2.0");
    meta.desc = QStringLiteral("Hosts front-end (web) plugins. System component.");
    meta.builtIn = true;
    return meta;
}

QWidget *WebRuntimePlugin::createPanel(QWidget *parent)
{
    // Manager UI is created by the host (plugin_tool_launcher) so it works even
    // when an older plugin_web_runtime.dll is still on disk.
    Q_UNUSED(parent);
    return nullptr;
}

void WebRuntimePlugin::unload()
{
    // 注销 JSON-RPC handler，清理所有 web 插件注册的 MCP 工具。
    if (auto *reg = pluginJsonRpcRegistryOrNull()) {
        reg->clearHandler(QStringLiteral("web_runtime"));
    }
    WebPluginMcpRegistry::instance().unregisterAllTools(QString());
    releaseAllWebAdapters();
}

void WebRuntimePlugin::initialize(IXToolHost *host)
{
    m_host = host;

    // 注册 JSON-RPC handler，让 MCP 网关能通过 plugin/web_runtime/webmcp.*
    // 查询和调用所有 web 插件注册的工具。
    if (auto *reg = pluginJsonRpcRegistryOrNull()) {
        reg->setHandler(QStringLiteral("web_runtime"),
                        [](const QString &method, const QString &paramsJson,
                           QString *responseJson) -> int {
                            auto &mcpReg = WebPluginMcpRegistry::instance();

                            if (method == QLatin1String("webmcp.listPlugins")) {
                                QJsonArray plugins;
                                for (const auto &summary : mcpReg.pluginSummaries()) {
                                    QJsonObject p;
                                    p.insert(QStringLiteral("pluginId"), summary.pluginId);
                                    p.insert(QStringLiteral("name"), summary.displayName);
                                    p.insert(QStringLiteral("toolCount"),
                                             summary.liveToolCount);
                                    p.insert(QStringLiteral("enabled"),
                                             WebPluginMcpRegistry::isPluginEnabled(
                                                 summary.pluginId));
                                    plugins.append(p);
                                }
                                QJsonObject resp;
                                resp.insert(QStringLiteral("plugins"), plugins);
                                *responseJson = QString::fromUtf8(
                                    QJsonDocument(resp).toJson(QJsonDocument::Compact));
                                return 0;
                            }

                            if (method == QLatin1String("webmcp.setPluginEnabled")) {
                                const QJsonObject params =
                                    QJsonDocument::fromJson(paramsJson.toUtf8()).object();
                                const QString pluginId =
                                    params.value(QStringLiteral("pluginId")).toString();
                                const bool enabled =
                                    params.value(QStringLiteral("enabled")).toBool(true);
                                if (pluginId.isEmpty()) {
                                    return -2;
                                }
                                WebPluginMcpRegistry::setPluginEnabled(pluginId, enabled);
                                QJsonObject resp;
                                resp.insert(QStringLiteral("pluginId"), pluginId);
                                resp.insert(QStringLiteral("enabled"), enabled);
                                *responseJson = QString::fromUtf8(
                                    QJsonDocument(resp).toJson(QJsonDocument::Compact));
                                return 0;
                            }

                            if (method == QLatin1String("webmcp.listTools")) {
                                QJsonArray tools;
                                QSet<QString> livePlugins;
                                for (const auto &info : mcpReg.allTools()) {
                                    if (!WebPluginMcpRegistry::isPluginEnabled(info.pluginId)) {
                                        continue;
                                    }
                                    livePlugins.insert(info.pluginId);
                                    QJsonObject t;
                                    t.insert(QStringLiteral("pluginId"), info.pluginId);
                                    t.insert(QStringLiteral("name"), info.name);
                                    t.insert(QStringLiteral("qualifiedName"),
                                             info.qualifiedName);
                                    t.insert(QStringLiteral("description"), info.description);
                                    t.insert(QStringLiteral("inputSchema"),
                                             info.inputSchema);
                                    tools.append(t);
                                }
                                // 面板未开的插件：合并持久化目录副本，保证 tools/list
                                // 可见（模型可发现）；调用时由网关自动拉起面板执行。
                                for (const QJsonValue &v :
                                     WebPluginMcpRegistry::persistedCatalogTools()) {
                                    const QJsonObject t = v.toObject();
                                    const QString pluginId =
                                        t.value(QStringLiteral("pluginId")).toString();
                                    if (pluginId.isEmpty() || livePlugins.contains(pluginId)) {
                                        continue;
                                    }
                                    const QString toolName =
                                        t.value(QStringLiteral("name")).toString();
                                    QJsonObject entry;
                                    entry.insert(QStringLiteral("pluginId"), pluginId);
                                    entry.insert(QStringLiteral("name"), toolName);
                                    entry.insert(QStringLiteral("qualifiedName"),
                                                 QStringLiteral("webplugin/") + pluginId
                                                     + QLatin1Char('/') + toolName);
                                    entry.insert(QStringLiteral("description"),
                                                 t.value(QStringLiteral("description")).toString());
                                    entry.insert(QStringLiteral("inputSchema"),
                                                 t.value(QStringLiteral("inputSchema")).toObject());
                                    tools.append(entry);
                                }
                                QJsonObject resp;
                                resp.insert(QStringLiteral("tools"), tools);
                                *responseJson = QString::fromUtf8(
                                    QJsonDocument(resp).toJson(QJsonDocument::Compact));
                                return 0;
                            }

                            if (method == QLatin1String("webmcp.callTool")) {
                                const QJsonObject params =
                                    QJsonDocument::fromJson(paramsJson.toUtf8()).object();
                                const QString qualifiedName =
                                    params.value(QStringLiteral("name")).toString();
                                const QJsonObject args =
                                    params.value(QStringLiteral("args")).toObject();
                                const QJsonObject result =
                                    mcpReg.invokeTool(qualifiedName, args);
                                *responseJson = QString::fromUtf8(
                                    QJsonDocument(result).toJson(QJsonDocument::Compact));
                                return 0;
                            }

                            if (method == QLatin1String("webmcp.hasTool")) {
                                const QJsonObject params =
                                    QJsonDocument::fromJson(paramsJson.toUtf8()).object();
                                const QString qualifiedName =
                                    params.value(QStringLiteral("name")).toString();
                                QJsonObject resp;
                                resp.insert(QStringLiteral("exists"),
                                            mcpReg.hasTool(qualifiedName));
                                *responseJson = QString::fromUtf8(
                                    QJsonDocument(resp).toJson(QJsonDocument::Compact));
                                return 0;
                            }

                            qWarning() << "[WebRuntime] unknown webmcp method:" << method;
                            return -2;
                        });
        qInfo() << "[WebRuntime] JSON-RPC handler registered for webmcp.*";
    } else {
        qWarning() << "[WebRuntime] PluginJsonRpcRegistry not available";
    }
}

QVector<PluginMeta> WebRuntimePlugin::discoverWebPlugins()
{
    // Rescan on every call: installs/uninstalls mutate the packages directory
    // between calls, and the scan is cheap (directory walk + small JSON).
    m_registry.rescan();
    QVector<PluginMeta> metas;
    for (const WebPluginPackageInfo &info : m_registry.packages()) {
        metas.append(WebPluginRegistry::toMeta(info));
    }
    return metas;
}

IXToolBasePlugin *WebRuntimePlugin::acquireWebAdapter(const QString &pluginId)
{
    if (auto it = m_adapters.constFind(pluginId); it != m_adapters.constEnd()) {
        return it.value();
    }

    m_registry.rescan();
    const WebPluginPackageInfo *info = m_registry.find(pluginId);
    if (!info) {
        // Package may have just been imported — re-scan once.
        m_registry.rescan();
        info = m_registry.find(pluginId);
    }
    if (!info) {
        qWarning() << "Cannot acquire web adapter, package not found:" << pluginId;
        return nullptr;
    }

    auto *adapter = new WebPluginAdapter(*info, this);
    adapter->initialize(m_host);
    m_adapters.insert(pluginId, adapter);
    return adapter;
}

void WebRuntimePlugin::releaseWebAdapter(const QString &pluginId)
{
    auto it = m_adapters.find(pluginId);
    if (it == m_adapters.end()) {
        return;
    }
    WebPluginAdapter *adapter = it.value();
    m_adapters.erase(it);
    adapter->unload();
    adapter->deleteLater();
}

void WebRuntimePlugin::releaseAllWebAdapters()
{
    const QStringList ids = m_adapters.keys();
    for (const QString &id : ids) {
        releaseWebAdapter(id);
    }
}

QVector<PluginMeta> WebRuntimePlugin::refreshWebPlugins()
{
    const QVector<WebPluginPackageInfo> packages = m_registry.rescan();

    // Drop adapters for disappeared / upgraded packages.
    for (const QString &adapterId : m_adapters.keys()) {
        const WebPluginPackageInfo *info = m_registry.find(adapterId);
        bool drop = (info == nullptr);
        if (!drop) {
            auto it = m_adapters.constFind(adapterId);
            drop = it.value()->getMeta().version != info->manifest.version;
        }
        if (drop) {
            releaseWebAdapter(adapterId);
        }
    }

    QVector<PluginMeta> metas;
    for (const WebPluginPackageInfo &info : packages) {
        metas.append(WebPluginRegistry::toMeta(info));
    }
    return metas;
}

QSize WebRuntimePlugin::webPluginWindowSize(const QString &pluginId)
{
    discoverWebPlugins();
    const WebPluginPackageInfo *info = m_registry.find(pluginId);
    if (!info) {
        return {};
    }
    return QSize(info->manifest.window.width, info->manifest.window.height);
}
