#include "web_plugin_bridge.h"

#include "ixtool_host.h"
#include "settings_util.h"

#include <QColor>
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonParseError>
#include <QSettings>
#include <QUrl>
#include <QtGlobal>

namespace {

QJsonObject errorPayload(const QString &code, const QString &message, const QString &permission)
{
    QJsonObject payload;
    payload.insert(QStringLiteral("code"), code);
    payload.insert(QStringLiteral("message"), message);
    if (!permission.isEmpty()) {
        payload.insert(QStringLiteral("permission"), permission);
    }
    return payload;
}

} // namespace

XToolWebBridge::XToolWebBridge(const QString &pluginId, IXToolHost *host, QObject *parent)
    : QObject(parent)
    , m_pluginId(pluginId)
    , m_host(host)
{
}

void XToolWebBridge::setView(QWidget *view)
{
    m_view = view;
}

bool XToolWebBridge::hasView() const
{
    return !m_view.isNull();
}

void XToolWebBridge::registerHandler(const QString &method, InvokeHandler handler)
{
    m_handlers.insert(method, std::move(handler));
}

QString XToolWebBridge::resolveScript(const QString &callbackId, bool ok,
                                      const QJsonObject &payload)
{
    QJsonObject envelope;
    envelope.insert(QStringLiteral("id"), callbackId);
    envelope.insert(QStringLiteral("ok"), ok);
    envelope.insert(QStringLiteral("payload"), payload);
    const QString json = QString::fromUtf8(
        QJsonDocument(envelope).toJson(QJsonDocument::Compact));
    return QStringLiteral("window.__xtoolResolve&&window.__xtoolResolve(%1);").arg(json);
}

void XToolWebBridge::invoke(const QString &method, const QString &paramsJson,
                            const QString &callbackId)
{
    if (method.isEmpty() || callbackId.isEmpty()) {
        return;
    }

    QJsonParseError parseError;
    const QJsonDocument doc = QJsonDocument::fromJson(paramsJson.toUtf8(), &parseError);
    if (parseError.error != QJsonParseError::NoError || !doc.isObject()) {
        fail(callbackId, QStringLiteral("METHOD_BAD_PARAMS"),
             QStringLiteral("params must be a JSON object: %1").arg(parseError.errorString()));
        return;
    }

    const auto handler = m_handlers.constFind(method);
    if (handler == m_handlers.constEnd() || !handler.value()) {
        qWarning("[web-plugin:%s] unknown bridge method: %s",
                 qUtf8Printable(m_pluginId), qUtf8Printable(method));
        fail(callbackId, QStringLiteral("METHOD_NOT_FOUND"),
             QStringLiteral("Unknown method \"%1\".").arg(method));
        return;
    }

    const QJsonObject params = doc.object();
    const ReplyFn reply = [this, callbackId](bool ok, const QJsonObject &payload) {
        dispatchResult(callbackId, ok, payload);
    };
    handler.value()(params, reply);
}

void XToolWebBridge::invokeLocal(const QString &method, const QJsonObject &params,
                                 const ReplyFn &reply)
{
    const auto handler = m_handlers.constFind(method);
    if (handler == m_handlers.constEnd() || !handler.value()) {
        if (reply) {
            reply(false, errorPayload(QStringLiteral("METHOD_NOT_FOUND"),
                                      QStringLiteral("Unknown method \"%1\".").arg(method),
                                      QString()));
        }
        return;
    }
    handler.value()(params, reply ? reply : [](bool, const QJsonObject &) {});
}

void XToolWebBridge::fail(const QString &callbackId, const QString &code,
                          const QString &message, const QString &permission)
{
    dispatchResult(callbackId, false, errorPayload(code, message, permission));
}

void XToolWebBridge::dispatchResult(const QString &callbackId, bool ok,
                                    const QJsonObject &payload)
{
    if (!m_host || m_view.isNull()) {
        return;
    }
    m_host->webViewRunJavaScript(m_view, resolveScript(callbackId, ok, payload));
}

void XToolWebBridge::emitEvent(const QString &name, const QJsonObject &payload)
{
    if (!m_host || m_view.isNull() || name.isEmpty()) {
        return;
    }
    QJsonObject envelope;
    envelope.insert(QStringLiteral("name"), name);
    envelope.insert(QStringLiteral("payload"), payload);
    const QString json = QString::fromUtf8(
        QJsonDocument(envelope).toJson(QJsonDocument::Compact));
    m_host->webViewRunJavaScript(
        m_view,
        QStringLiteral("window.__xtoolDispatchEvent&&window.__xtoolDispatchEvent(%1);").arg(json));
}

QString webPluginInjectedScript(IXToolHost *host)
{
    if (!host) {
        return {};
    }
    const QString channelScript = host->webViewChannelScript();
    if (channelScript.isEmpty()) {
        return {};
    }

    QFile bootstrap(QStringLiteral(":/xtool_sdk/sdk/xtool.js"));
    if (!bootstrap.open(QIODevice::ReadOnly)) {
        qWarning("[web-plugin] cannot read embedded xtool.js bootstrap");
        return {};
    }
    const QString bootstrapScript = QString::fromUtf8(bootstrap.readAll());
    return channelScript + QStringLiteral("\n;\n") + bootstrapScript;
}

bool webPluginHostThemeInherited(const QString &pluginId, const WebPluginManifest &manifest)
{
    if (!manifest.themeInherit) {
        return false;
    }
    QSettings settings = SettingsUtil::makeSettings();
#if defined(Q_OS_WIN)
    constexpr bool kDefaultThemeInherit = false;
#else
    constexpr bool kDefaultThemeInherit = true;
#endif
    return settings
        .value(QStringLiteral("webPlugins/%1/themeInherit").arg(pluginId), kDefaultThemeInherit)
        .toBool();
}

namespace {

QString webPluginThemeStorageMode()
{
    QSettings settings = SettingsUtil::makeSettings();
    const QString themeSetting =
        settings.value(QStringLiteral("appearance/theme"), SettingsUtil::defaultAppearanceTheme())
            .toString();
    if (themeSetting == QStringLiteral("dark")) {
        return QStringLiteral("dark");
    }
    if (themeSetting == QStringLiteral("light")) {
        return QStringLiteral("light");
    }
    return QStringLiteral("system");
}

} // namespace

namespace {

constexpr QRgb kWebPluginLightSurfaceRgb = 0xffffff;
constexpr QRgb kWebPluginDarkSurfaceRgb = 0x000000;

QJsonObject webPluginDefaultPageSurfaceColors()
{
    const bool dark = SettingsUtil::isDarkTheme();
    QJsonObject colors;
    colors.insert(QStringLiteral("chromeBackground"),
                  QColor(dark ? kWebPluginDarkSurfaceRgb : kWebPluginLightSurfaceRgb)
                      .name(QColor::HexRgb));
    return colors;
}

bool webPluginHostHasBackgroundImage(const QString &storageMode)
{
    const QString imagePath = SettingsUtil::appearanceBackgroundImageFromSettings(storageMode);
    return !imagePath.trimmed().isEmpty()
           && SettingsUtil::appearanceBackgroundImageExists(imagePath);
}

QColor normalizeWebPluginHostChrome(const QColor &resolved, bool dark, bool hasImage)
{
    if (!dark && !hasImage) {
        return QColor(kWebPluginLightSurfaceRgb);
    }
    return resolved;
}

#if defined(Q_OS_WIN)
/**
 * Windows page-surface colors: solid white/black base plus the host chrome
 * wallpaper when one is configured. The native WebView2 surface hides
 * Qt-side painting, so the page paints its own backdrop; fill is forced to
 * "stretch" (background-size: 100% 100%) so the whole image fills the
 * viewport instead of a center crop.
 */
QJsonObject webPluginWindowsThemeColors()
{
    QJsonObject colors = webPluginDefaultPageSurfaceColors();
    const QString storageMode = webPluginThemeStorageMode();
    if (webPluginHostHasBackgroundImage(storageMode)) {
        const QString imagePath =
            SettingsUtil::appearanceBackgroundImageFromSettings(storageMode);
        colors.insert(QStringLiteral("backgroundImage"),
                      QUrl::fromLocalFile(imagePath).toString(QUrl::FullyEncoded));
        colors.insert(QStringLiteral("backgroundImageFill"), QStringLiteral("stretch"));
    }
    return colors;
}
#endif

} // namespace

QColor webPluginHostSurfaceBackgroundColor()
{
    const bool dark = SettingsUtil::isDarkTheme();
#if defined(Q_OS_WIN)
    return QColor(dark ? kWebPluginDarkSurfaceRgb : kWebPluginLightSurfaceRgb);
#else
    const QString storageMode = webPluginThemeStorageMode();
    QSettings settings = SettingsUtil::makeSettings();
    const QString themeSetting =
        settings.value(QStringLiteral("appearance/theme"), SettingsUtil::defaultAppearanceTheme())
            .toString();
    const QColor resolved = SettingsUtil::resolvedChromeBackground(themeSetting, dark);
    return normalizeWebPluginHostChrome(resolved, dark, webPluginHostHasBackgroundImage(storageMode));
#endif
}

QColor webPluginPanelBackdropColor(const QString &pluginId, const WebPluginManifest &manifest)
{
    Q_UNUSED(pluginId);
#if defined(Q_OS_WIN)
    Q_UNUSED(manifest);
    const bool dark = SettingsUtil::isDarkTheme();
    return QColor(dark ? kWebPluginDarkSurfaceRgb : kWebPluginLightSurfaceRgb);
#else
    const QString storageMode = webPluginThemeStorageMode();
    const bool dark = SettingsUtil::isDarkTheme();
    QSettings settings = SettingsUtil::makeSettings();
    const QString themeSetting =
        settings.value(QStringLiteral("appearance/theme"), SettingsUtil::defaultAppearanceTheme())
            .toString();
    const QColor resolved = SettingsUtil::resolvedChromeBackground(themeSetting, dark);
    return normalizeWebPluginHostChrome(resolved, dark, webPluginHostHasBackgroundImage(storageMode));
#endif
}

QJsonObject webPluginHostThemeColorsForPlatform()
{
#if defined(Q_OS_WIN)
    return webPluginWindowsThemeColors();
#else
    return webPluginHostThemeColors();
#endif
}

QJsonObject webPluginHostThemeColors()
{
    const QString storageMode = webPluginThemeStorageMode();
    const bool dark = SettingsUtil::isDarkTheme();
    QSettings settings = SettingsUtil::makeSettings();
    const QString themeSetting =
        settings.value(QStringLiteral("appearance/theme"), SettingsUtil::defaultAppearanceTheme())
            .toString();
    const QColor resolved = SettingsUtil::resolvedChromeBackground(themeSetting, dark);
    const QString imagePath = SettingsUtil::appearanceBackgroundImageFromSettings(storageMode);
    const bool hasImage = webPluginHostHasBackgroundImage(storageMode);
    const QColor chromeBg = normalizeWebPluginHostChrome(resolved, dark, hasImage);
    const QString fill =
        SettingsUtil::clampAppearanceBackgroundImageFill(
            SettingsUtil::appearanceBackgroundImageFillFromSettings(storageMode));

    QJsonObject colors;
    colors.insert(QStringLiteral("chromeBackground"), chromeBg.name(QColor::HexRgb));
    colors.insert(QStringLiteral("backgroundImageFill"), fill);
    if (hasImage) {
        colors.insert(QStringLiteral("backgroundImage"),
                      QUrl::fromLocalFile(imagePath).toString(QUrl::FullyEncoded));
    }
    return colors;
}

QString webPluginSolidPageSurfaceDocumentScript(const QJsonObject &colors)
{
    const QString colorsJson =
        QString::fromUtf8(QJsonDocument(colors).toJson(QJsonDocument::Compact));
    return QStringLiteral(
        "(function(){"
        "var HOST_BG=%1;"
        "function __xtoolSurfaceSetup(){"
        "function applyHostSurface(opts){"
        "opts=opts||{};"
        "var color=HOST_BG.chromeBackground||'#ffffff';"
        "var el=document.getElementById('xtool-host-surface-style');"
        "if(!el){el=document.createElement('style');el.id='xtool-host-surface-style';"
        "(document.head||document.documentElement).appendChild(el);}"
        "el.textContent="
        "'html,body{margin:0;padding:0;width:100%%;min-height:100%%;box-sizing:border-box;"
        "background-color:'+color+' !important;}';"
        "var layer=document.getElementById('xtool-host-surface');"
        "if(layer){layer.remove();}"
        "document.documentElement.style.removeProperty('min-width');"
        "document.documentElement.style.removeProperty('min-height');"
        "if(document.body){"
        "document.body.style.removeProperty('min-width');"
        "document.body.style.removeProperty('min-height');"
        "}"
        "}"
        "applyHostSurface();"
        "window.addEventListener('resize',function(){applyHostSurface();},{passive:true});"
        "window.__xtoolApplyHostSurface=function(next){"
        "if(next&&typeof next==='object'){"
        "if('viewportWidth' in next||'viewportHeight' in next){return;}"
        "HOST_BG=Object.assign(HOST_BG,next);"
        "delete HOST_BG.backgroundImage;"
        "delete HOST_BG.backgroundImageFill;"
        "}"
        "applyHostSurface();"
        "};"
        "function hookTheme(){"
        "if(!window.xtool||!window.xtool.theme){return false;}"
        "window.xtool.theme.onChanged(function(p){"
        "if(!p||!p.colors||!window.__xtoolApplyHostSurface){return;}"
        "window.__xtoolApplyHostSurface(p.colors);"
        "});"
        "return true;}"
        "if(!hookTheme()){document.addEventListener('xtoolready',hookTheme);}"
        "}"
        // 注入时机为 DocumentCreation，此时 documentElement 可能尚未解析出来
        // （<html> 不存在），直接执行会在 root.appendChild / style 访问处抛
        // Uncaught TypeError，导致壁纸层与 resize/主题监听全部注册失败。
        // documentElement 未就绪时整段延迟到 DOMContentLoaded 再执行。
        "if(document.documentElement){__xtoolSurfaceSetup();}"
        "else{document.addEventListener('DOMContentLoaded',__xtoolSurfaceSetup,{once:true});}"
        "})();")
        .arg(colorsJson);
}

/** Wallpaper layer script: full-viewport host image under transparent page content. */
QString webPluginWallpaperPageSurfaceDocumentScript(const QJsonObject &colors)
{
    const QString colorsJson =
        QString::fromUtf8(QJsonDocument(colors).toJson(QJsonDocument::Compact));
    return QStringLiteral(
        "(function(){"
        "var HOST_BG=%1;"
        "function fillCss(f){"
        "switch(f){case 'fit':return 'contain';case 'stretch':return '100%% 100%%';"
        "case 'center':return 'auto';case 'tile':return 'auto';default:return 'cover';}"
        "}"
        "function repeatCss(f){return f==='tile'?'repeat':'no-repeat';}"
        "function applyHostSurface(opts){"
        "opts=opts||{};"
        "var vw=(opts.viewportWidth>0)?opts.viewportWidth:"
        "(window.innerWidth||document.documentElement.clientWidth||0);"
        "var vh=(opts.viewportHeight>0)?opts.viewportHeight:"
        "(window.innerHeight||document.documentElement.clientHeight||0);"
        "var layer=document.getElementById('xtool-host-surface');"
        "if(!layer){"
        "layer=document.createElement('div');"
        "layer.id='xtool-host-surface';"
        "layer.setAttribute('aria-hidden','true');"
        "var root=document.documentElement;"
        "if(document.body){root.insertBefore(layer,document.body);}else{root.appendChild(layer);}"
        "}"
        "layer.style.cssText="
        "'position:fixed;left:0;top:0;margin:0;padding:0;pointer-events:none;"
        "z-index:-2147483647;box-sizing:border-box;border:0;';"
        "if(vw>0){layer.style.width=vw+'px';}"
        "if(vh>0){layer.style.height=vh+'px';}"
        "var img=HOST_BG.backgroundImage||'';"
        "var fill=HOST_BG.backgroundImageFill||'fill';"
        "var color=HOST_BG.chromeBackground||'#fefefe';"
        "layer.style.backgroundColor=color;"
        "if(img){"
        "layer.style.backgroundImage='url(\"'+String(img).replace(/\\\\/g,'/')+'\")';"
        "layer.style.backgroundSize=fillCss(fill);"
        "layer.style.backgroundPosition='center';"
        "layer.style.backgroundRepeat=repeatCss(fill);"
        "}else{layer.style.backgroundImage='';}"
        "var el=document.getElementById('xtool-host-surface-style');"
        "if(!el){el=document.createElement('style');el.id='xtool-host-surface-style';"
        "(document.head||document.documentElement).appendChild(el);}"
        "el.textContent="
        "'html,body{margin:0;padding:0;width:100%%;min-height:100%%;box-sizing:border-box;"
        "background:transparent !important;}';"
        "document.documentElement.style.removeProperty('min-width');"
        "document.documentElement.style.removeProperty('min-height');"
        "if(document.body){"
        "document.body.style.removeProperty('min-width');"
        "document.body.style.removeProperty('min-height');"
        "}"
        "}"
        "applyHostSurface();"
        "window.addEventListener('resize',applyHostSurface,{passive:true});"
        "if(window.visualViewport){window.visualViewport.addEventListener('resize',applyHostSurface,{passive:true});}"
        "if(typeof ResizeObserver!=='undefined'){"
        "new ResizeObserver(applyHostSurface).observe(document.documentElement);"
        "if(document.body){new ResizeObserver(applyHostSurface).observe(document.body);}"
        "}"
        "window.__xtoolApplyHostSurface=function(next){"
        "if(next&&typeof next==='object'){"
        "if('viewportWidth' in next||'viewportHeight' in next){applyHostSurface(next);return;}"
        "HOST_BG=Object.assign(HOST_BG,next);"
        "}"
        "applyHostSurface();};"
        "function hookTheme(){"
        "if(!window.xtool||!window.xtool.theme){return false;}"
        "window.xtool.theme.onChanged(function(p){"
        "if(p&&p.colors&&window.__xtoolApplyHostSurface){window.__xtoolApplyHostSurface(p.colors);}"
        "});"
        "return true;}"
        "if(!hookTheme()){document.addEventListener('xtoolready',hookTheme);}"
        "}"
        // 注入时机为 DocumentCreation，此时 documentElement 可能尚未解析出来
        // （<html> 不存在），直接执行会在 root.appendChild / style 访问处抛
        // Uncaught TypeError，导致壁纸层与 resize/主题监听全部注册失败。
        // documentElement 未就绪时整段延迟到 DOMContentLoaded 再执行。
        "if(document.documentElement){__xtoolSurfaceSetup();}"
        "else{document.addEventListener('DOMContentLoaded',__xtoolSurfaceSetup,{once:true});}"
        "})();")
        .arg(colorsJson);
}

QString webPluginHostThemeDocumentScript(const QString &pluginId, const WebPluginManifest &manifest)
{
    Q_UNUSED(pluginId);
    if (!manifest.themeInherit) {
        return {};
    }
#if defined(Q_OS_WIN)
    // WebView2's native surface hides Qt-side painting, so the page paints its
    // own backdrop: host wallpaper stretched to fill the viewport, solid color
    // when no background image is configured.
    const QJsonObject colors = webPluginWindowsThemeColors();
    if (colors.contains(QStringLiteral("backgroundImage"))) {
        return webPluginWallpaperPageSurfaceDocumentScript(colors);
    }
    return webPluginSolidPageSurfaceDocumentScript(webPluginDefaultPageSurfaceColors());
#else
    if (!webPluginHostThemeInherited(pluginId, manifest)) {
        return {};
    }
    return webPluginWallpaperPageSurfaceDocumentScript(webPluginHostThemeColors());
#endif
}
