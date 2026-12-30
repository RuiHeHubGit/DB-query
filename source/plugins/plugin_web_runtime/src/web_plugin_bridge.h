#ifndef WEB_PLUGIN_BRIDGE_H
#define WEB_PLUGIN_BRIDGE_H

#include <QColor>
#include <QJsonObject>
#include <QPointer>
#include <QString>
#include <QVariant>
#include <QWidget>

#include <functional>

#include "web_plugin_manifest.h"

class IXToolHost;

/**
 * Per-plugin QWebChannel bridge object (registered under the "xtool" channel
 * namespace). Pages call QWebChannel invocations through the single entry
 * point invoke(method, paramsJson, callbackId); results are resolved in the
 * page via a runJavaScript dispatch handled by sdk/xtool.js.
 *
 * The bridge survives panel rebuilds: call setView() whenever the underlying
 * web view is replaced (a null view parks queued replies until re-attached).
 */
class XToolWebBridge : public QObject
{
    Q_OBJECT

public:
    using ReplyFn = std::function<void(bool ok, const QJsonObject &payload)>;
    using InvokeHandler = std::function<void(const QJsonObject &params, const ReplyFn &reply)>;

    XToolWebBridge(const QString &pluginId, IXToolHost *host, QObject *parent = nullptr);

    /** Attach the web view used for replies/events; nullptr detaches. */
    void setView(QWidget *view);

    /** Register the handler for "module.method" (e.g. "app.getInfo"). */
    void registerHandler(const QString &method, InvokeHandler handler);

    /** Invoke a registered handler directly without a WebView (headless C++ callers). */
    void invokeLocal(const QString &method, const QJsonObject &params,
                     const ReplyFn &reply);

    /** Push a named event to the page (delivered via __xtoolDispatchEvent). */
    void emitEvent(const QString &name, const QJsonObject &payload);

    /** True when the underlying web view is attached. */
    bool hasView() const;

    /** Currently attached web view (may be null between rebuilds). */
    QWidget *view() const { return m_view.data(); }

    /** Single JSON envelope: {"id","ok","payload"} → sdk/xtool.js resolver. */
    static QString resolveScript(const QString &callbackId, bool ok, const QJsonObject &payload);

public Q_SLOTS:
    /** Entry point called from the page: method = "module.method". */
    void invoke(const QString &method, const QString &paramsJson, const QString &callbackId);

private:
    void fail(const QString &callbackId, const QString &code, const QString &message,
              const QString &permission = QString());
    void dispatchResult(const QString &callbackId, bool ok, const QJsonObject &payload);

    QString m_pluginId;
    IXToolHost *m_host = nullptr;
    QPointer<QWidget> m_view;
    QHash<QString, InvokeHandler> m_handlers;
};

/** Full document-creation injection: host qwebchannel.js + sdk/xtool.js bootstrap. */
QString webPluginInjectedScript(IXToolHost *host);

/** Whether this plugin should inherit host chrome / wallpaper (manifest + user pref). */
bool webPluginHostThemeInherited(const QString &pluginId, const WebPluginManifest &manifest);

/** Document-creation script: full-viewport host wallpaper under page content. */
QString webPluginHostThemeDocumentScript(const QString &pluginId, const WebPluginManifest &manifest);

/** Host appearance colors / wallpaper URL for theme.get and theme.onChanged. */
QJsonObject webPluginHostThemeColors();

/** Colors exposed to web plugins (Windows: adds host wallpaper, stretch-filled). */
QJsonObject webPluginHostThemeColorsForPlatform();

/** Qt backdrop fill when no wallpaper (light without image → #fefefe). */
QColor webPluginHostSurfaceBackgroundColor();

/** Backdrop color for one panel (Windows: white/black unless host theme inherited). */
QColor webPluginPanelBackdropColor(const QString &pluginId, const WebPluginManifest &manifest);

#endif // WEB_PLUGIN_BRIDGE_H
