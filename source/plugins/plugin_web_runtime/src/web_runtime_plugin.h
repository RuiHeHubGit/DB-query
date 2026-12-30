#ifndef WEB_RUNTIME_PLUGIN_H
#define WEB_RUNTIME_PLUGIN_H

#include "ixtool_plugin.h"
#include "ixtool_web_runtime.h"
#include "web_plugin_registry.h"

#include <QHash>
#include <QObject>

class WebPluginAdapter;

/**
 * Built-in container that hosts all front-end (web) plugins.
 *
 * Loaded as a normal dylib plugin (id "web_runtime") but hidden from the plugin
 * lists by the host via the IXToolWebRuntime interface. Never links
 * QtWebEngine/QtWebChannel directly.
 */
class WebRuntimePlugin : public QObject, public IXToolBasePlugin, public IXToolWebRuntime
{
    Q_OBJECT
    Q_PLUGIN_METADATA(IID XTOOL_PLUGIN_IID)
    Q_INTERFACES(IXToolBasePlugin IXToolWebRuntime)

public:
    explicit WebRuntimePlugin(QObject *parent = nullptr);
    ~WebRuntimePlugin() override;

    // IXToolBasePlugin
    PluginMeta getMeta() const override;
    QWidget *createPanel(QWidget *parent) override;
    void unload() override;
    void initialize(IXToolHost *host) override;

    // IXToolWebRuntime
    QVector<PluginMeta> discoverWebPlugins() override;
    IXToolBasePlugin *acquireWebAdapter(const QString &pluginId) override;
    void releaseWebAdapter(const QString &pluginId) override;
    void releaseAllWebAdapters() override;
    QVector<PluginMeta> refreshWebPlugins() override;
    QSize webPluginWindowSize(const QString &pluginId) override;

private:
    IXToolHost *m_host = nullptr;
    WebPluginRegistry m_registry;
    QHash<QString, WebPluginAdapter *> m_adapters;
};

#endif // WEB_RUNTIME_PLUGIN_H
