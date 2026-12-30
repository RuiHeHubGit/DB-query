#ifndef WEB_PLUGIN_ADAPTER_H
#define WEB_PLUGIN_ADAPTER_H

#include "ixtool_plugin.h"
#include "web_plugin_registry.h"

#include <QObject>

class IXToolHost;
class QWidget;

/**
 * IXToolBasePlugin adapter for one front-end (web) plugin.
 * Owned by WebRuntimePlugin; the host registers it as a virtual plugin instance.
 * Panel rendering is attached in later tasks.
 */
class WebPluginAdapter : public QObject, public IXToolBasePlugin
{
    Q_OBJECT

public:
    explicit WebPluginAdapter(WebPluginPackageInfo info, QObject *parent = nullptr);
    ~WebPluginAdapter() override;

    PluginMeta getMeta() const override;
    QWidget *createPanel(QWidget *parent) override;
    void unload() override;
    void initialize(IXToolHost *host) override;
    bool requestShutdown() override;

    const WebPluginManifest &manifest() const;
    QString packageRoot() const;
    IXToolHost *host() const;

private:
    WebPluginPackageInfo m_info;
    PluginMeta m_meta;
    IXToolHost *m_host = nullptr;
};

#endif // WEB_PLUGIN_ADAPTER_H
