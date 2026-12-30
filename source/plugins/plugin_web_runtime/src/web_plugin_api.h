#ifndef WEB_PLUGIN_API_H
#define WEB_PLUGIN_API_H

#include <QObject>

#include "web_plugin_bridge.h"

class IXToolHost;

/**
 * v1 bridge API surface (no sensitive capabilities): app / theme / panel /
 * clipboard / storage / paths / shell / notify. Handlers run on the UI thread.
 * Filesystem and network live in web_plugin_fs / web_plugin_http (T8/T9).
 */
class WebPluginApi : public QObject
{
    Q_OBJECT

public:
    WebPluginApi(const QString &pluginId, const QString &packageRoot, IXToolHost *host,
                 XToolWebBridge *bridge, bool databaseAllowed = false,
                 bool themeControlHost = false, QObject *parent = nullptr);
    ~WebPluginApi() override;

    /** Panel lifecycle: showEvent/hideEvent of the panel widget. */
    void notifyPanelEnter();
    void notifyPanelLeave();

    bool eventFilter(QObject *watched, QEvent *event) override;

    /** 页面注册的退出/关窗守卫（批量任务运行中禁止静默退出）。 */
    bool hasExitGuard() const { return m_exitGuardActive; }
    QString exitGuardMessage() const { return m_exitGuardMessage; }
    /** 清空守卫并通知页面停止任务（宿主已确认退出/关窗）。 */
    void stopExitGuardPage();

    /** 某插件是否有任一页面处于退出守卫状态。 */
    static bool anyExitGuardActive(const QString &pluginId);
    static QString exitGuardMessageFor(const QString &pluginId);
    static void stopExitGuards(const QString &pluginId);

private:
    void registerHandlers();

    QString m_pluginId;
    QString m_packageRoot;
    IXToolHost *m_host = nullptr;
    XToolWebBridge *m_bridge = nullptr;
    bool m_databaseAllowed = false;
    bool m_themeControlHost = false;
    bool m_themeControlFrame = false;
    bool m_escClosesWindow = false;
    bool m_panelVisible = false;
    bool m_exitGuardActive = false;
    QString m_exitGuardMessage;
};

#endif // WEB_PLUGIN_API_H
