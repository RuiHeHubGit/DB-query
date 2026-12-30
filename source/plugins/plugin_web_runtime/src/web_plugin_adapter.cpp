#include "web_plugin_adapter.h"

#include "web_plugin_api.h"
#include "web_plugin_panel.h"

#include <QApplication>
#include <QDebug>
#include <QMessageBox>
#include <QWidget>

WebPluginAdapter::WebPluginAdapter(WebPluginPackageInfo info, QObject *parent)
    : QObject(parent)
    , m_info(std::move(info))
    , m_meta(WebPluginRegistry::toMeta(m_info))
{
}

WebPluginAdapter::~WebPluginAdapter() = default;

PluginMeta WebPluginAdapter::getMeta() const
{
    return m_meta;
}

QWidget *WebPluginAdapter::createPanel(QWidget *parent)
{
    if (!m_host) {
        qWarning() << "WebPluginAdapter::createPanel called before initialize:"
                   << m_info.manifest.id;
        return nullptr;
    }
    return new WebPluginPanelWidget(m_info, m_host, parent);
}

void WebPluginAdapter::unload()
{
}

void WebPluginAdapter::initialize(IXToolHost *host)
{
    m_host = host;
}

bool WebPluginAdapter::requestShutdown()
{
    const QString pluginId = m_info.manifest.id;
    if (!WebPluginApi::anyExitGuardActive(pluginId)) {
        return true;
    }
    // 页面注册了退出守卫（如批量搜索进行中）：退出前确认。
    const auto choice = QMessageBox::question(QApplication::activeWindow(), tr("退出 xtool"),
                                              WebPluginApi::exitGuardMessageFor(pluginId),
                                              QMessageBox::Yes | QMessageBox::No,
                                              QMessageBox::No);
    if (choice != QMessageBox::Yes) {
        return false;
    }
    qInfo() << "[web-plugin:" << pluginId << "] exit confirmed, stopping tasks";
    WebPluginApi::stopExitGuards(pluginId);
    return true;
}

const WebPluginManifest &WebPluginAdapter::manifest() const
{
    return m_info.manifest;
}

QString WebPluginAdapter::packageRoot() const
{
    return m_info.packageRoot;
}

IXToolHost *WebPluginAdapter::host() const
{
    return m_host;
}
