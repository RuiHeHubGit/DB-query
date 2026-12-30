#ifndef WEB_PLUGIN_SSO_H
#define WEB_PLUGIN_SSO_H

class XToolWebBridge;

/**
 * In-app SSO login support for web plugins ("webview.*" bridge namespace).
 *
 * A gateway 301 usually carries an oauth2/authorize URL. Logging in through
 * the system browser drops the session cookies into the browser's jar, where
 * xtool.http (which sends explicit Cookie headers) can never see them. These
 * handlers open the login page inside a dedicated persistent WebEngine
 * profile and read the resulting cookies back, so a web plugin can refresh
 * its stored Cookie automatically and retry.
 *
 *   webview.ssoLogin  {url}  — open (or focus) the in-app login window
 *   webview.ssoCookies {url} — Cookie header value for the URL from that
 *                              profile's live cookie snapshot
 */
namespace WebPluginSso {
void registerHandlers(XToolWebBridge *bridge);
}

#endif // WEB_PLUGIN_SSO_H
