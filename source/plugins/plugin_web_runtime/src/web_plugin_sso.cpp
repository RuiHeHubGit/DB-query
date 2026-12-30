#include "web_plugin_sso.h"

#include "web_plugin_bridge.h"
#include "xtool_data_paths.h"

#include <QFileInfo>
#include <QJsonObject>
#include <QUrl>

#if defined(Q_OS_WIN)
#include <windows.h>
#else
#include <dlfcn.h>
#endif

#include <memory>

/* The SSO implementation lives in the optional WebEngine view module
 * (libxtool_webengine_view), not here: the host executable ships without the
 * WebEngine runtime, so a direct WebEngine symbol reference in this plugin
 * breaks its dlopen and takes down the whole web-plugin system. This file
 * only forwards to the module's C ABI via dlsym — the module is always
 * already loaded when these handlers fire (the calling page runs inside a
 * WebEngine view it created).
 *
 *   xtool_webview_sso_login(url)                -> 0 opened / 1 already open / -1 invalid
 *   xtool_webview_sso_cookies(url, all, cb, ud) -> cb(ud, cookieHeaderUtf8)
 */

namespace {

using SsoLoginFn = int (*)(const char *);
using SsoCookiesFn = void (*)(const char *, int, void (*)(void *, const char *), void *);

struct SsoExports {
    SsoLoginFn login = nullptr;
    SsoCookiesFn cookies = nullptr;
};

/* RTLD_NOLOAD: never load the module from here (the host owns the loading
   sequence and its library paths); only resolve if it is already mapped. */
bool resolveSsoExports(SsoExports *out)
{
#if defined(Q_OS_WIN)
    const QString moduleName = QStringLiteral("xtool_webengine_view.dll");
    HMODULE handle = ::GetModuleHandleW(reinterpret_cast<LPCWSTR>(moduleName.utf16()));
    if (!handle) {
        return false;
    }
    static SsoExports cached;
    static bool resolved = false;
    if (!resolved) {
        cached.login = reinterpret_cast<SsoLoginFn>(
            ::GetProcAddress(handle, "xtool_webview_sso_login"));
        cached.cookies = reinterpret_cast<SsoCookiesFn>(
            ::GetProcAddress(handle, "xtool_webview_sso_cookies"));
        resolved = cached.login && cached.cookies;
    }
#else
    const QByteArray path
        = QFileInfo(xtool::paths::webEngineViewLibraryPath()).absoluteFilePath().toUtf8();
    void *handle = dlopen(path.constData(), RTLD_LAZY | RTLD_NOLOAD);
    if (!handle) {
        return false;
    }
    static SsoExports cached;
    static bool resolved = false;
    if (!resolved) {
        cached.login = reinterpret_cast<SsoLoginFn>(dlsym(handle, "xtool_webview_sso_login"));
        cached.cookies =
            reinterpret_cast<SsoCookiesFn>(dlsym(handle, "xtool_webview_sso_cookies"));
        resolved = cached.login && cached.cookies;
    }
#endif
    if (!resolved) {
        return false;
    }
    *out = cached;
    return true;
}

void ssoCookieTrampoline(void *user, const char *cookieUtf8)
{
    std::unique_ptr<XToolWebBridge::ReplyFn> reply(
        static_cast<XToolWebBridge::ReplyFn *>(user));
    QJsonObject payload;
    payload.insert(QStringLiteral("cookie"),
                   QString::fromUtf8(cookieUtf8 ? cookieUtf8 : ""));
    (*reply)(true, payload);
}

} // namespace

void WebPluginSso::registerHandlers(XToolWebBridge *bridge)
{
    auto okReply = [](const QJsonObject &payload) {
        return [payload](const XToolWebBridge::ReplyFn &reply) { reply(true, payload); };
    };
    auto failReply = [](const QString &code, const QString &message) {
        return [code, message](const XToolWebBridge::ReplyFn &reply) {
            QJsonObject payload;
            payload.insert(QStringLiteral("code"), code);
            payload.insert(QStringLiteral("message"), message);
            reply(false, payload);
        };
    };

    bridge->registerHandler(
        QStringLiteral("webview.ssoLogin"),
        [okReply, failReply](const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            SsoExports exports;
            if (!resolveSsoExports(&exports)) {
                failReply(QStringLiteral("WEBVIEW_UNAVAILABLE"),
                          QStringLiteral("WebEngine view module is not loaded"))(reply);
                return;
            }
            const QByteArray url
                = params.value(QStringLiteral("url")).toString().toUtf8();
            const int rc = exports.login(url.constData());
            if (rc < 0) {
                failReply(QStringLiteral("WEBVIEW_INVALID_URL"),
                          QStringLiteral("only http(s) URLs are allowed"))(reply);
                return;
            }
            QJsonObject out;
            out.insert(QStringLiteral("opened"), rc == 0);
            out.insert(QStringLiteral("alreadyOpen"), rc == 1);
            okReply(out)(reply);
        });

    bridge->registerHandler(
        QStringLiteral("webview.ssoCookies"),
        [okReply, failReply](const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            SsoExports exports;
            if (!resolveSsoExports(&exports)) {
                failReply(QStringLiteral("WEBVIEW_UNAVAILABLE"),
                          QStringLiteral("WebEngine view module is not loaded"))(reply);
                return;
            }
            const QByteArray url
                = params.value(QStringLiteral("url")).toString().toUtf8();
            const bool all = params.value(QStringLiteral("all")).toBool(false);
            // Heap-allocated reply handoff: the module may answer through a
            // queued timer (first snapshot warm-up), so the trampoline owns it.
            auto *pending = new XToolWebBridge::ReplyFn(reply);
            exports.cookies(url.constData(), all ? 1 : 0, ssoCookieTrampoline, pending);
        });
}
