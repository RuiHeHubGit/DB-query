#ifndef WEB_PLUGIN_PANEL_H
#define WEB_PLUGIN_PANEL_H

#include "web_plugin_registry.h"

#include <QEvent>
#include <QPointer>
#include <QResizeEvent>
#include <QWidget>

class IXToolHost;
class QStackedLayout;
class WebPluginApi;
class WebPluginFs;
class XToolWebBridge;

/**
 * Panel widget embedded by the host for one web plugin. Owns the host-created
 * sandboxed web view, loads the package entry page (or the dev server), and
 * shows an install/update prompt when the WebEngine runtime is unavailable.
 */
class WebPluginPanelWidget : public QWidget
{
    Q_OBJECT

public:
    WebPluginPanelWidget(WebPluginPackageInfo info, IXToolHost *host,
                         QWidget *parent = nullptr);

    /** Repaint Qt host wallpaper layer (after window resize / theme change). */
    void refreshHostSurface();

    /** Force subview + WebView2 layout during live window resize (Windows host). */
    Q_INVOKABLE void relayoutForHostResize();

private:
    void rebuildView();
    void showRuntimeRequired(const QString &message);

protected:
    void showEvent(QShowEvent *event) override;
    void hideEvent(QHideEvent *event) override;
    void resizeEvent(QResizeEvent *event) override;
    void changeEvent(QEvent *event) override;
    void paintEvent(QPaintEvent *event) override;
    bool eventFilter(QObject *watched, QEvent *event) override;

private:
    void scheduleInPageHostSurfaceRefresh();
    void ensureTopLevelResizeFilter();
    void syncSubviewLayout();

    WebPluginPackageInfo m_info;
    IXToolHost *m_host = nullptr;
    XToolWebBridge *m_bridge = nullptr;
    WebPluginApi *m_api = nullptr;
    WebPluginFs *m_fs = nullptr;
    QStackedLayout *m_stack = nullptr;
    QPointer<QWidget> m_hostBackdrop;
    QPointer<QWidget> m_view;
    QPointer<QWidget> m_topLevelResizeFilterTarget;
    QString m_entryUrl;
    bool m_devMode = false;
};

#endif // WEB_PLUGIN_PANEL_H
