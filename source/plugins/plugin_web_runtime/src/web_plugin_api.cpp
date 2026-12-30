#include "web_plugin_api.h"

#include "formatter_ops.h"
#include "ixtool_host.h"
#include "macos_platform.h"
#include "plugin_tool_launcher.h"
#include "settings_util.h"
#include "web_plugin_bridge.h"
#include "web_plugin_db_clients.h"
#include "web_plugin_mcp_registry.h"
#include "web_plugin_mysql.h"
#include "web_plugin_panel.h"
#include "web_plugin_manifest.h"
#include "web_plugin_sso.h"
#include "web_plugin_sqlite.h"
#include "xtool_data_paths.h"

#if defined(Q_OS_WIN)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

#include <QBuffer>
#include <QClipboard>
#include <QCoreApplication>
#include <QDesktopServices>
#include <QDir>
#include <QEvent>
#include <QFile>
#include <QFileInfo>
#include <QGuiApplication>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QKeyEvent>
#include <QMessageBox>
#include <QPointer>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QSaveFile>
#include <QSettings>
#include <QSysInfo>
#include <QSslConfiguration>
#include <QSslSocket>
#include <QTimer>
#include <QUrl>

namespace {

constexpr int kMaxStorageBytes = 4 * 1024 * 1024;
constexpr int kMinPanelWidth = 240;
constexpr int kMaxPanelWidth = 2400;
constexpr int kMinPanelHeight = 180;
constexpr int kMaxPanelHeight = 1800;

// 读取「设置 → AI助手 → 对外 MCP 服务」的访问令牌；该文件由主程序 PropertyStore 写入。
// Web 插件复制 MCP 配置时需要带上 Authorization，否则启用 Token 的网关无法连上。
QString readMcpGatewayToken()
{
    QStringList candidates;
    candidates << QDir(QCoreApplication::applicationDirPath()).filePath(QStringLiteral("config.properties"));
#if defined(Q_OS_WIN)
    const QString appData = qEnvironmentVariable("APPDATA");
    if (!appData.isEmpty()) {
        candidates << QDir(appData).filePath(QStringLiteral("xtool/config.properties"));
    }
#elif defined(Q_OS_MAC)
    candidates << QDir::homePath() + QStringLiteral("/Library/Application Support/x_tool/config.properties");
#else
    candidates << QDir::homePath() + QStringLiteral("/.local/share/xtool/config.properties");
#endif
    const QString key = QStringLiteral("function.AIAssistant.settings.mcpGatewayToken=");
    for (const QString &path : candidates) {
        QFile file(path);
        if (!file.exists() || !file.open(QIODevice::ReadOnly | QIODevice::Text)) continue;
        const QStringList lines = QString::fromUtf8(file.readAll()).split(QLatin1Char('\n'));
        for (const QString &line : lines) {
            const QString trimmed = line.trimmed();
            if (trimmed.startsWith(key)) return trimmed.mid(key.size()).trimmed();
        }
    }
    return QString();
}

QString schemeName()
{
    return SettingsUtil::isDarkTheme() ? QStringLiteral("dark") : QStringLiteral("light");
}

QJsonObject storageFilePath(const QString &pluginId, QString *pathOut)
{
    const QString dataDir = xtool::paths::webPluginDataDirectory(pluginId);
    QDir().mkpath(dataDir);
    *pathOut = QDir(dataDir).filePath(QStringLiteral("storage.json"));
    return QJsonObject();
}

QJsonObject loadStorage(const QString &path)
{
    QFile file(path);
    if (!file.open(QIODevice::ReadOnly)) {
        return {};
    }
    const QJsonDocument doc = QJsonDocument::fromJson(file.readAll());
    return doc.isObject() ? doc.object() : QJsonObject();
}

bool saveStorage(const QString &path, const QJsonObject &object, QString *errorOut)
{
    QSaveFile file(path);
    if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        if (errorOut) {
            *errorOut = QStringLiteral("cannot open storage file: %1").arg(path);
        }
        return false;
    }
    const QByteArray payload = QJsonDocument(object).toJson(QJsonDocument::Compact);
    if (payload.size() > kMaxStorageBytes) {
        file.cancelWriting();
        if (errorOut) {
            *errorOut = QStringLiteral("storage exceeds %1 bytes").arg(kMaxStorageBytes);
        }
        return false;
    }
    if (file.write(payload) != payload.size() || !file.commit()) {
        if (errorOut) {
            *errorOut = QStringLiteral("cannot commit storage file");
        }
        return false;
    }
    return true;
}

/* Paint only this plugin window's native caption dark/light. Does not touch
 * the global appearance setting or any other window. */
void setWindowCaptionDark(QWidget *window, bool dark)
{
#if defined(Q_OS_WIN)
    if (!window) return;
    if (!window->testAttribute(Qt::WA_WState_Created)) {
        window->winId();
    }
    HWND hwnd = reinterpret_cast<HWND>(window->winId());
    if (!hwnd) return;
    using PfnDwmSetWindowAttribute = HRESULT(WINAPI *)(HWND, DWORD, LPCVOID, DWORD);
    static PfnDwmSetWindowAttribute pfn = nullptr;
    static bool loaded = false;
    if (!loaded) {
        loaded = true;
        if (HMODULE hDwm = LoadLibraryW(L"dwmapi.dll")) {
            pfn = reinterpret_cast<PfnDwmSetWindowAttribute>(
                GetProcAddress(hDwm, "DwmSetWindowAttribute"));
        }
    }
    if (!pfn) return;
    const BOOL value = dark ? TRUE : FALSE;
    pfn(hwnd, 20, &value, sizeof(value)); // DWMWA_USE_IMMERSIVE_DARK_MODE (Win11+)
    pfn(hwnd, 19, &value, sizeof(value)); // older Win10 builds
#else
    Q_UNUSED(window);
    Q_UNUSED(dark);
#endif
}

/* 每个插件各面板的 API 实例，供退出/关窗守卫查询。 */
QHash<QString, QVector<QPointer<WebPluginApi>>> &exitGuardApis()
{
    static QHash<QString, QVector<QPointer<WebPluginApi>>> store;
    return store;
}

} // namespace

WebPluginApi::WebPluginApi(const QString &pluginId, const QString &packageRoot,
                           IXToolHost *host, XToolWebBridge *bridge, bool databaseAllowed,
                           bool themeControlHost, QObject *parent)
    : QObject(parent)
    , m_pluginId(pluginId)
    , m_packageRoot(packageRoot)
    , m_host(host)
    , m_bridge(bridge)
    , m_databaseAllowed(databaseAllowed)
    , m_themeControlHost(themeControlHost)
{
    // Read the title-bar opt-in straight from plugin.json so no host rebuild
    // is needed: the host parser forwards only the fields it knows about.
    do {
        QFile manifestFile(QDir(packageRoot).filePath(QStringLiteral("plugin.json")));
        if (!manifestFile.open(QIODevice::ReadOnly)) break;
        const QJsonDocument doc = QJsonDocument::fromJson(manifestFile.readAll());
        const QJsonObject theme = doc.object().value(QStringLiteral("theme")).toObject();
        m_themeControlFrame = theme.value(QStringLiteral("controlFrame")).toBool(false);
    } while (false);
    if (qApp) {
        qApp->installEventFilter(this);
    }
    if (auto *clipboard = QGuiApplication::clipboard()) {
        connect(clipboard, &QClipboard::dataChanged, this, [this]() {
            const QString text = QGuiApplication::clipboard()->text();
            QJsonObject payload;
            payload.insert(QStringLiteral("text"), text);
            m_bridge->emitEvent(QStringLiteral("clipboard.onChanged"), payload);
        });
    }
    registerHandlers();
    exitGuardApis()[m_pluginId].append(QPointer<WebPluginApi>(this));
}

void WebPluginApi::registerHandlers()
{
    // In-app SSO login (webview.* namespace), implemented in web_plugin_sso.
    WebPluginSso::registerHandlers(m_bridge);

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

    // ---------- app ----------
    m_bridge->registerHandler(QStringLiteral("app.getInfo"),
                              [okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
                                  QJsonObject payload;
                                  payload.insert(QStringLiteral("name"),
                                                 QCoreApplication::applicationName());
                                  payload.insert(QStringLiteral("version"),
                                                 QCoreApplication::applicationVersion());
                                  payload.insert(QStringLiteral("platform"),
                                                 QSysInfo::productType());
                                  payload.insert(QStringLiteral("osVersion"),
                                                 QSysInfo::productVersion());
                                  okReply(payload)(reply);
                              });

    m_bridge->registerHandler(QStringLiteral("app.setExitGuard"),
                              [this, okReply](const QJsonObject &params,
                                              const XToolWebBridge::ReplyFn &reply) {
                                  m_exitGuardActive =
                                      params.value(QStringLiteral("active")).toBool(false);
                                  m_exitGuardMessage =
                                      params.value(QStringLiteral("message")).toString();
                                  okReply(QJsonObject())(reply);
                              });

    // ---------- theme ----------
    m_bridge->registerHandler(QStringLiteral("theme.get"),
                              [this, okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
                                  QSettings settings = SettingsUtil::makeSettings();
#if defined(Q_OS_WIN)
                                  constexpr bool kDefaultThemeInherit = false;
#else
                                  constexpr bool kDefaultThemeInherit = true;
#endif
                                  const bool inherit =
                                      settings
                                          .value(QStringLiteral("webPlugins/%1/themeInherit")
                                                     .arg(m_pluginId),
                                                 kDefaultThemeInherit)
                                          .toBool();
                                  QJsonObject theme;
                                  theme.insert(QStringLiteral("scheme"), schemeName());
                                  theme.insert(QStringLiteral("inheritHost"), inherit);
                                  theme.insert(QStringLiteral("colors"),
                                               inherit ? webPluginHostThemeColorsForPlatform()
                                                       : QJsonObject());
                                  okReply(theme)(reply);
                              });
    m_bridge->registerHandler(
        QStringLiteral("theme.setInherited"),
        [this, okReply](const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            const bool inherited = params.value(QStringLiteral("inherited")).toBool(true);
            // The actual inheritance is applied by the theme injector (T10);
            // persist the preference now so the next page load uses it.
            QSettings settings = SettingsUtil::makeSettings();
            settings.setValue(QStringLiteral("webPlugins/%1/themeInherit").arg(m_pluginId),
                              inherited);
            settings.sync();
            QJsonObject payload;
            payload.insert(QStringLiteral("inheritHost"), inherited);
            okReply(payload)(reply);
        });
    // Let a plugin whose page has its own theme switch drive the whole host window.
    // Requires an explicit manifest declaration (theme.controlHost).
    m_bridge->registerHandler(
        QStringLiteral("theme.setHostScheme"),
        [this, okReply, failReply](const QJsonObject &params,
                                   const XToolWebBridge::ReplyFn &reply) {
            if (!m_themeControlHost) {
                failReply(QStringLiteral("PERMISSION_DENIED"),
                          QStringLiteral("plugin.json must declare theme.controlHost"))(reply);
                return;
            }
            const QString scheme = params.value(QStringLiteral("scheme")).toString();
            if (scheme != QStringLiteral("dark") && scheme != QStringLiteral("light")) {
                failReply(QStringLiteral("INVALID_PARAMS"),
                          QStringLiteral("scheme must be 'dark' or 'light'"))(reply);
                return;
            }
            QSettings settings = SettingsUtil::makeSettings();
            settings.setValue(QStringLiteral("appearance/theme"), scheme);
            settings.sync();
            SettingsUtil::applyGlobalAppearance();
            QJsonObject payload;
            payload.insert(QStringLiteral("scheme"), scheme);
            payload.insert(QStringLiteral("hostScheme"), schemeName());
            okReply(payload)(reply);
        });
    // Recolor just this plugin window's native title bar to match the page
    // theme. Explicit opt-in per plugin (theme.controlFrame) so a page cannot
    // restyle arbitrary windows; the global host theme is never touched.
    m_bridge->registerHandler(
        QStringLiteral("theme.setWindowFrameDark"),
        [this, okReply, failReply](const QJsonObject &params,
                                   const XToolWebBridge::ReplyFn &reply) {
            if (!m_themeControlFrame) {
                failReply(QStringLiteral("PERMISSION_DENIED"),
                          QStringLiteral("plugin.json must declare theme.controlFrame"))(reply);
                return;
            }
            auto *panel = qobject_cast<QWidget *>(parent());
            QWidget *window = panel ? panel->window() : nullptr;
            if (!window) {
                failReply(QStringLiteral("PANEL_UNAVAILABLE"),
                          QStringLiteral("panel window is unavailable"))(reply);
                return;
            }
            const bool dark = params.value(QStringLiteral("dark")).toBool(false);
            setWindowCaptionDark(window, dark);
            QJsonObject payload;
            payload.insert(QStringLiteral("dark"), dark);
            okReply(payload)(reply);
        });

    // ---------- panel ----------
    m_bridge->registerHandler(QStringLiteral("panel.setSize"),
                              [this, okReply, failReply](const QJsonObject &params,
                                                         const XToolWebBridge::ReplyFn &reply) {
                                  auto *panel = qobject_cast<QWidget *>(parent());
                                  QWidget *window = panel ? panel->window() : nullptr;
                                  if (!window) {
                                      failReply(QStringLiteral("PANEL_UNAVAILABLE"),
                                                QStringLiteral("panel window is unavailable"))(reply);
                                      return;
                                  }
                                  const int width = qBound(kMinPanelWidth,
                                                           params.value(QStringLiteral("width")).toInt(),
                                                           kMaxPanelWidth);
                                  const int height = qBound(kMinPanelHeight,
                                                            params.value(QStringLiteral("height")).toInt(),
                                                            kMaxPanelHeight);
                                  window->resize(width, height);
                                  if (auto *panel = qobject_cast<WebPluginPanelWidget *>(parent())) {
                                      panel->refreshHostSurface();
                                  }
                                  okReply(QJsonObject())(reply);
                              });
    m_bridge->registerHandler(QStringLiteral("panel.hide"),
                              [this, okReply, failReply](const QJsonObject &,
                                                         const XToolWebBridge::ReplyFn &reply) {
                                  auto *panel = qobject_cast<QWidget *>(parent());
                                  QWidget *window = panel ? panel->window() : nullptr;
                                  if (!window) {
                                      failReply(QStringLiteral("PANEL_UNAVAILABLE"),
                                                QStringLiteral("panel window is unavailable"))(reply);
                                      return;
                                  }
                                  window->hide();
                                  okReply(QJsonObject())(reply);
                              });
    m_bridge->registerHandler(QStringLiteral("panel.focus"),
                              [this, okReply, failReply](const QJsonObject &,
                                                         const XToolWebBridge::ReplyFn &reply) {
                                  auto *panel = qobject_cast<QWidget *>(parent());
                                  QWidget *window = panel ? panel->window() : nullptr;
                                  if (!window) {
                                      failReply(QStringLiteral("PANEL_UNAVAILABLE"),
                                                QStringLiteral("panel window is unavailable"))(reply);
                                      return;
                                  }
                                  if (window->isMinimized()) {
                                      window->showNormal();
                                  } else if (!window->isVisible()) {
                                      window->show();
                                  }
                                  window->raise();
                                  window->activateWindow();
                                  okReply(QJsonObject())(reply);
                              });
    m_bridge->registerHandler(
        QStringLiteral("panel.setEscClosesWindow"),
        [this, okReply, failReply](const QJsonObject &params,
                                   const XToolWebBridge::ReplyFn &reply) {
            auto *panel = qobject_cast<QWidget *>(parent());
            if (!panel) {
                failReply(QStringLiteral("PANEL_UNAVAILABLE"),
                          QStringLiteral("panel is unavailable"))(reply);
                return;
            }
            // QShortcut does not work while a QWebEngineView owns focus (keys
            // go straight to the renderer), so the Esc interception lives in
            // the global (qApp) event filter instead.
            m_escClosesWindow = params.value(QStringLiteral("enabled")).toBool(false);
            qInfo() << "[web-plugin:" << m_pluginId << "] esc closes window:"
                    << m_escClosesWindow;
            okReply(QJsonObject())(reply);
        });
    m_bridge->registerHandler(
        QStringLiteral("panel.openDevTools"),
        [this, okReply, failReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            QWidget *view = m_bridge ? m_bridge->view() : nullptr;
            if (!view || !m_host || !m_host->openWebPluginDevTools(view)) {
                failReply(QStringLiteral("PANEL_UNAVAILABLE"),
                          QStringLiteral("developer tools are unavailable for this view"))(reply);
                return;
            }
            okReply(QJsonObject())(reply);
        });
    m_bridge->registerHandler(
        QStringLiteral("panel.closeDevTools"),
        [this, okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            QWidget *view = m_bridge ? m_bridge->view() : nullptr;
            if (view && m_host) {
                m_host->closeWebPluginDevTools(view);
            }
            okReply(QJsonObject())(reply);
        });

    // ---------- clipboard ----------
    m_bridge->registerHandler(
        QStringLiteral("clipboard.readText"),
        [okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            QJsonObject payload;
            payload.insert(QStringLiteral("text"), QGuiApplication::clipboard()->text());
            okReply(payload)(reply);
        });
    m_bridge->registerHandler(QStringLiteral("clipboard.writeText"),
                              [okReply, failReply](const QJsonObject &params,
                                                   const XToolWebBridge::ReplyFn &reply) {
                                  if (!params.contains(QStringLiteral("text"))) {
                                      failReply(QStringLiteral("CLIPBOARD_BAD_PARAMS"),
                                                QStringLiteral("text is required"))(reply);
                                      return;
                                  }
                                  QGuiApplication::clipboard()->setText(
                                      params.value(QStringLiteral("text")).toString());
                                  okReply(QJsonObject())(reply);
                              });
    m_bridge->registerHandler(
        QStringLiteral("clipboard.readImage"),
        [okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            const QImage image = QGuiApplication::clipboard()->image();
            QJsonObject payload;
            if (!image.isNull()) {
                QBuffer buffer;
                buffer.open(QIODevice::WriteOnly);
                image.save(&buffer, "PNG");
                payload.insert(QStringLiteral("base64"),
                               QString::fromLatin1(buffer.data().toBase64()));
                payload.insert(QStringLiteral("format"), QStringLiteral("png"));
                payload.insert(QStringLiteral("width"), image.width());
                payload.insert(QStringLiteral("height"), image.height());
            }
            okReply(payload)(reply);
        });
    m_bridge->registerHandler(QStringLiteral("clipboard.writeImage"),
                              [okReply, failReply](const QJsonObject &params,
                                                   const XToolWebBridge::ReplyFn &reply) {
                                  const QByteArray base64 =
                                      params.value(QStringLiteral("base64")).toString().toLatin1();
                                  QImage image;
                                  image.loadFromData(QByteArray::fromBase64(base64));
                                  if (image.isNull()) {
                                      failReply(QStringLiteral("CLIPBOARD_BAD_IMAGE"),
                                                QStringLiteral("base64 is not a valid image"))(reply);
                                      return;
                                  }
                                  QGuiApplication::clipboard()->setImage(image);
                                  okReply(QJsonObject())(reply);
                              });

    // ---------- storage ----------
    m_bridge->registerHandler(
        QStringLiteral("storage.get"),
        [this, okReply, failReply](const QJsonObject &params,
                                   const XToolWebBridge::ReplyFn &reply) {
            const QString key = params.value(QStringLiteral("key")).toString();
            if (key.isEmpty()) {
                failReply(QStringLiteral("STORAGE_BAD_PARAMS"),
                          QStringLiteral("key is required"))(reply);
                return;
            }
            QString path;
            storageFilePath(m_pluginId, &path);
            const QJsonObject store = loadStorage(path);
            QJsonObject payload;
            payload.insert(QStringLiteral("value"), store.value(key));
            okReply(payload)(reply);
        });
    m_bridge->registerHandler(QStringLiteral("storage.set"),
                              [this, okReply, failReply](const QJsonObject &params,
                                                         const XToolWebBridge::ReplyFn &reply) {
                                  const QString key = params.value(QStringLiteral("key")).toString();
                                  if (key.isEmpty()) {
                                      failReply(QStringLiteral("STORAGE_BAD_PARAMS"),
                                                QStringLiteral("key is required"))(reply);
                                      return;
                                  }
                                  QString path;
                                  storageFilePath(m_pluginId, &path);
                                  QJsonObject store = loadStorage(path);
                                  store.insert(key, params.value(QStringLiteral("value")));
                                  QString error;
                                  if (!saveStorage(path, store, &error)) {
                                      failReply(QStringLiteral("STORAGE_WRITE_FAILED"), error)(reply);
                                      return;
                                  }
                                  okReply(QJsonObject())(reply);
                              });
    m_bridge->registerHandler(QStringLiteral("storage.remove"),
                              [this, okReply, failReply](const QJsonObject &params,
                                                         const XToolWebBridge::ReplyFn &reply) {
                                  const QString key = params.value(QStringLiteral("key")).toString();
                                  if (key.isEmpty()) {
                                      failReply(QStringLiteral("STORAGE_BAD_PARAMS"),
                                                QStringLiteral("key is required"))(reply);
                                      return;
                                  }
                                  QString path;
                                  storageFilePath(m_pluginId, &path);
                                  QJsonObject store = loadStorage(path);
                                  store.remove(key);
                                  QString error;
                                  if (!saveStorage(path, store, &error)) {
                                      failReply(QStringLiteral("STORAGE_WRITE_FAILED"), error)(reply);
                                      return;
                                  }
                                  okReply(QJsonObject())(reply);
                              });
    m_bridge->registerHandler(
        QStringLiteral("storage.getAll"),
        [this, okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            QString path;
            storageFilePath(m_pluginId, &path);
            QJsonObject payload;
            payload.insert(QStringLiteral("values"), loadStorage(path));
            okReply(payload)(reply);
        });
    m_bridge->registerHandler(
        QStringLiteral("storage.clear"),
        [this, okReply, failReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            QString path;
            storageFilePath(m_pluginId, &path);
            QString error;
            if (!saveStorage(path, QJsonObject(), &error)) {
                failReply(QStringLiteral("STORAGE_WRITE_FAILED"), error)(reply);
                return;
            }
            okReply(QJsonObject())(reply);
        });

    // ---------- paths ----------
    m_bridge->registerHandler(
        QStringLiteral("paths.get"),
        [this, okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            QJsonObject payload;
            payload.insert(QStringLiteral("pluginData"),
                           xtool::paths::webPluginDataDirectory(m_pluginId));
            payload.insert(QStringLiteral("pluginTemp"),
                           xtool::paths::webPluginTempDirectory(m_pluginId));
            payload.insert(QStringLiteral("packageRoot"), m_packageRoot);
            okReply(payload)(reply);
        });

    // ---------- shell ----------
    m_bridge->registerHandler(QStringLiteral("shell.openPath"),
                              [okReply, failReply](const QJsonObject &params,
                                                   const XToolWebBridge::ReplyFn &reply) {
                                  QString path = params.value(QStringLiteral("path")).toString();
                                  const QString expanded = WebPluginManifestJson::expandTildePath(path);
                                  if (!expanded.isEmpty()) {
                                      path = expanded;
                                  }
                                  if (path.isEmpty() || !QFileInfo::exists(path)) {
                                      failReply(QStringLiteral("SHELL_PATH_NOT_FOUND"),
                                                QStringLiteral("path does not exist: %1").arg(path))(reply);
                                      return;
                                  }
                                  if (!QDesktopServices::openUrl(QUrl::fromLocalFile(path))) {
                                      failReply(QStringLiteral("SHELL_OPEN_FAILED"),
                                                QStringLiteral("no handler for %1").arg(path))(reply);
                                      return;
                                  }
                                  okReply(QJsonObject())(reply);
                              });
    m_bridge->registerHandler(QStringLiteral("shell.openExternal"),
                              [okReply, failReply](const QJsonObject &params,
                                                   const XToolWebBridge::ReplyFn &reply) {
                                  const QUrl url(params.value(QStringLiteral("url")).toString());
                                  if (!url.isValid()
                                      || (url.scheme() != QLatin1String("http")
                                          && url.scheme() != QLatin1String("https"))) {
                                      failReply(QStringLiteral("SHELL_INVALID_URL"),
                                                QStringLiteral("only http(s) URLs are allowed"))(reply);
                                      return;
                                  }
                                  QDesktopServices::openUrl(url);
                                  okReply(QJsonObject())(reply);
                              });

    // ---------- notify ----------
    m_bridge->registerHandler(QStringLiteral("notify"),
                              [okReply, failReply](const QJsonObject &params,
                                                   const XToolWebBridge::ReplyFn &reply) {
                                  const QString title = params.value(QStringLiteral("title")).toString();
                                  if (title.isEmpty()) {
                                      failReply(QStringLiteral("NOTIFY_BAD_PARAMS"),
                                                QStringLiteral("title is required"))(reply);
                                      return;
                                  }
#ifdef Q_OS_MAC
                                  const bool sent = MacPlatformSendSystemNotification(
                                      title, params.value(QStringLiteral("body")).toString(),
                                      params.value(QStringLiteral("tag")).toString());
#else
                                  const bool sent = false;
#endif
                                  if (!sent) {
                                      failReply(QStringLiteral("NOTIFY_UNAVAILABLE"),
                                                QStringLiteral("system notifications are unavailable"))(reply);
                                      return;
                                  }
                                  okReply(QJsonObject())(reply);
                              });

    // ---------- formatter（调用已安装的 Formatter 插件，不打开其窗口） ----------
    m_bridge->registerHandler(
        QStringLiteral("formatter.format"),
        [failReply, okReply](const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            if (!PluginToolLauncher::isPluginOperational(QStringLiteral("formatter"))) {
                failReply(QStringLiteral("FORMATTER_UNAVAILABLE"),
                          QStringLiteral("Formatter plugin is not installed or enabled"))(reply);
                return;
            }
            xtool::FormatterOpsRegistry *registry = xtool::formatterOpsRegistryOrNull();
            if (!registry || !registry->isAvailable()) {
                failReply(QStringLiteral("FORMATTER_UNAVAILABLE"),
                          QStringLiteral("Formatter plugin is not loaded"))(reply);
                return;
            }
            QJsonObject args;
            args.insert(QStringLiteral("text"), params.value(QStringLiteral("text")).toString());
            const QString language = params.value(QStringLiteral("language")).toString();
            if (!language.isEmpty()) {
                args.insert(QStringLiteral("language"), language);
            }
            std::string responseJson;
            std::string error;
            const bool ok = registry->invoke(
                "format",
                QJsonDocument(args).toJson(QJsonDocument::Compact).toStdString(),
                &responseJson,
                &error);
            if (!ok) {
                failReply(QStringLiteral("FORMATTER_ERROR"),
                          error.empty() ? QStringLiteral("Formatter call failed")
                                        : QString::fromStdString(error))(reply);
                return;
            }
            QJsonParseError parseError;
            const QJsonDocument doc =
                QJsonDocument::fromJson(QByteArray::fromStdString(responseJson), &parseError);
            if (parseError.error != QJsonParseError::NoError || !doc.isObject()) {
                failReply(QStringLiteral("FORMATTER_ERROR"),
                          QStringLiteral("Invalid formatter response"))(reply);
                return;
            }
            okReply(doc.object())(reply);
        });

    // ---------- formatter.highlight（调用已安装的 Formatter 插件做语法高亮） ----------
    // 返回 spans 数组，每个 span: { start, length, color?, bold?, italic? }
    // 失败/无 formatter 时 web 端应回退到本地正则高亮。
    m_bridge->registerHandler(
        QStringLiteral("formatter.highlight"),
        [failReply, okReply](const QJsonObject &params, const XToolWebBridge::ReplyFn &reply) {
            if (!PluginToolLauncher::isPluginOperational(QStringLiteral("formatter"))) {
                failReply(QStringLiteral("FORMATTER_UNAVAILABLE"),
                          QStringLiteral("Formatter plugin is not installed or enabled"))(reply);
                return;
            }
            xtool::FormatterOpsRegistry *registry = xtool::formatterOpsRegistryOrNull();
            if (!registry || !registry->isAvailable()) {
                failReply(QStringLiteral("FORMATTER_UNAVAILABLE"),
                          QStringLiteral("Formatter plugin is not loaded"))(reply);
                return;
            }
            QJsonObject args;
            args.insert(QStringLiteral("text"), params.value(QStringLiteral("text")).toString());
            // language 必须是整数（formatter 端用 QJsonValue::toInt 解析；
            // SQL = 3，详见 codeformatter.h 的 Language 枚举）
            args.insert(QStringLiteral("language"), params.value(QStringLiteral("language")));
            args.insert(QStringLiteral("dark"), params.value(QStringLiteral("dark")));
            std::string responseJson;
            std::string error;
            const bool ok = registry->invoke(
                "highlight",
                QJsonDocument(args).toJson(QJsonDocument::Compact).toStdString(),
                &responseJson,
                &error);
            if (!ok) {
                failReply(QStringLiteral("FORMATTER_ERROR"),
                          error.empty() ? QStringLiteral("Formatter call failed")
                                        : QString::fromStdString(error))(reply);
                return;
            }
            QJsonParseError parseError;
            const QJsonDocument doc =
                QJsonDocument::fromJson(QByteArray::fromStdString(responseJson), &parseError);
            if (parseError.error != QJsonParseError::NoError || !doc.isObject()) {
                failReply(QStringLiteral("FORMATTER_ERROR"),
                          QStringLiteral("Invalid formatter response"))(reply);
                return;
            }
            okReply(doc.object())(reply);
        });

    // ---------- mcp ----------
    m_bridge->registerHandler(
        QStringLiteral("mcp.registerTool"),
        [this, okReply, failReply](const QJsonObject &params,
                                   const XToolWebBridge::ReplyFn &reply) {
            const QString name = params.value(QStringLiteral("name")).toString();
            const QString description =
                params.value(QStringLiteral("description")).toString();
            const QJsonObject inputSchema =
                params.value(QStringLiteral("inputSchema")).toObject();
            if (name.isEmpty()) {
                failReply(QStringLiteral("MCP_BAD_PARAMS"),
                          QStringLiteral("name is required"))(reply);
                return;
            }
            const bool ok = WebPluginMcpRegistry::instance().registerTool(
                m_pluginId, name, description, inputSchema, m_bridge);
            if (!ok) {
                failReply(QStringLiteral("MCP_REGISTER_FAILED"),
                          QStringLiteral("failed to register tool"))(reply);
                return;
            }
            QJsonObject payload;
            payload.insert(QStringLiteral("qualifiedName"),
                           QStringLiteral("webplugin/%1/%2").arg(m_pluginId, name));
            okReply(payload)(reply);
        });

    m_bridge->registerHandler(
        QStringLiteral("mcp.unregisterTool"),
        [this, okReply, failReply](const QJsonObject &params,
                                   const XToolWebBridge::ReplyFn &reply) {
            const QString name = params.value(QStringLiteral("name")).toString();
            if (name.isEmpty()) {
                failReply(QStringLiteral("MCP_BAD_PARAMS"),
                          QStringLiteral("name is required"))(reply);
                return;
            }
            const bool ok =
                WebPluginMcpRegistry::instance().unregisterTool(m_pluginId, name);
            QJsonObject payload;
            payload.insert(QStringLiteral("removed"), ok);
            okReply(payload)(reply);
        });

    m_bridge->registerHandler(
        QStringLiteral("mcp.listMyTools"),
        [this, okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            QJsonArray tools;
            for (const auto &info :
                 WebPluginMcpRegistry::instance().toolsForPlugin(m_pluginId)) {
                QJsonObject t;
                t.insert(QStringLiteral("name"), info.name);
                t.insert(QStringLiteral("qualifiedName"), info.qualifiedName);
                t.insert(QStringLiteral("description"), info.description);
                t.insert(QStringLiteral("inputSchema"), info.inputSchema);
                tools.append(t);
            }
            QJsonObject payload;
            payload.insert(QStringLiteral("tools"), tools);
            okReply(payload)(reply);
        });

    // 清掉本插件之前注册的所有 MCP 工具，让 JS 侧 registerTool 变成幂等覆盖。
    // 每次插件 initMcp() 开头先调一次，避免 JS 改版本后旧工具残留在 WebPluginMcpRegistry。
    m_bridge->registerHandler(
        QStringLiteral("mcp.clearMyTools"),
        [this, okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            const int cleared = WebPluginMcpRegistry::instance().unregisterAllTools(m_pluginId);
            QJsonObject payload;
            payload.insert(QStringLiteral("cleared"), cleared);
            okReply(payload)(reply);
        });

    // 对外 MCP 服务的真实地址与鉴权信息，供 Web 插件复制「可粘贴到外部助手」的配置。
    // 端点由 plugin_ai 启动时写入 QSettings（端口占用顺延后的实际端口），Token 来自 config.properties。
    m_bridge->registerHandler(
        QStringLiteral("mcp.gatewayConfig"),
        [okReply](const QJsonObject &, const XToolWebBridge::ReplyFn &reply) {
            const QSettings settings = SettingsUtil::makeSettings();
            QString url = settings.value(QStringLiteral("ai_assistant/mcpEndpoint")).toString().trimmed();
            if (url.isEmpty()) url = QStringLiteral("http://127.0.0.1:18765/mcp");
            const QString token = readMcpGatewayToken();
            QJsonObject server;
            server.insert(QStringLiteral("url"), url);
            if (!token.isEmpty()) {
                QJsonObject headers;
                headers.insert(QStringLiteral("Authorization"), QStringLiteral("Bearer %1").arg(token));
                server.insert(QStringLiteral("headers"), headers);
            }
            QJsonObject payload;
            payload.insert(QStringLiteral("url"), url);
            payload.insert(QStringLiteral("server"), server);
            payload.insert(QStringLiteral("hasToken"), !token.isEmpty());
            okReply(payload)(reply);
        });

    m_bridge->registerHandler(
        QStringLiteral("mcp.reportResult"),
        [okReply, failReply](const QJsonObject &params,
                             const XToolWebBridge::ReplyFn &reply) {
            const QString callId = params.value(QStringLiteral("callId")).toString();
            if (callId.isEmpty()) {
                failReply(QStringLiteral("MCP_BAD_PARAMS"),
                          QStringLiteral("callId is required"))(reply);
                return;
            }
            const bool isError = params.value(QStringLiteral("isError")).toBool(false);
            const QJsonObject result = params.value(QStringLiteral("result")).toObject();
            WebPluginMcpRegistry::instance().reportResult(callId, isError, result);
            okReply(QJsonObject())(reply);
        });

    // ---------- http（绕过浏览器 CORS 限制，由 C++ 层发请求） ----------
    m_bridge->registerHandler(
        QStringLiteral("http.request"),
        [this, okReply, failReply](const QJsonObject &params,
                                   const XToolWebBridge::ReplyFn &reply) {
            const QString urlStr = params.value(QStringLiteral("url")).toString();
            const QString method =
                params.value(QStringLiteral("method")).toString(QStringLiteral("GET")).toUpper();
            const QJsonObject headersObj = params.value(QStringLiteral("headers")).toObject();
            const QString body = params.value(QStringLiteral("body")).toString();
            const int timeoutMs = params.value(QStringLiteral("timeout")).toInt(30000);
            // ES Dev Tools: optionally skip TLS verification (self-signed intranet certs)
            // and/or return the raw body for non-2xx responses (ES errors carry JSON details).
            const bool insecure = params.value(QStringLiteral("insecure")).toBool(false);
            const bool rawResponse = params.value(QStringLiteral("rawResponse")).toBool(false);

            if (urlStr.isEmpty()) {
                failReply(QStringLiteral("HTTP_BAD_PARAMS"),
                          QStringLiteral("url is required"))(reply);
                return;
            }
            const QUrl url(urlStr);
            if (!url.isValid() || (url.scheme() != QLatin1String("http") &&
                                   url.scheme() != QLatin1String("https"))) {
                failReply(QStringLiteral("HTTP_BAD_URL"),
                          QStringLiteral("only http(s) URLs are allowed"))(reply);
                return;
            }

            QNetworkRequest request(url);
            if (insecure && url.scheme() == QLatin1String("https")) {
                QSslConfiguration ssl = request.sslConfiguration();
                ssl.setPeerVerifyMode(QSslSocket::VerifyNone);
                request.setSslConfiguration(ssl);
            }
            // 设置请求头。Cookie / Referer 在浏览器 fetch 里是禁止头，插件只能经 bridge 传入。
            // CookieLoadControl=Manual：避免空 cookie jar 覆盖脚本显式传入的 Cookie。
            bool hasCookie = false;
            for (auto it = headersObj.constBegin(); it != headersObj.constEnd(); ++it) {
                if (it.key().compare(QLatin1String("cookie"), Qt::CaseInsensitive) == 0) {
                    hasCookie = true;
                }
                request.setRawHeader(it.key().toUtf8(), it.value().toString().toUtf8());
            }
            if (hasCookie) {
                request.setAttribute(QNetworkRequest::CookieLoadControlAttribute,
                                     static_cast<int>(QNetworkRequest::Manual));
                request.setAttribute(QNetworkRequest::CookieSaveControlAttribute,
                                     static_cast<int>(QNetworkRequest::Manual));
            }
            if (!headersObj.contains(QStringLiteral("Content-Type")) &&
                !body.isEmpty()) {
                request.setHeader(QNetworkRequest::ContentTypeHeader,
                                  QStringLiteral("application/json"));
            }

            QNetworkAccessManager *nam = new QNetworkAccessManager(this);
            QNetworkReply *netReply = nullptr;
            const QByteArray bodyData = body.toUtf8();

            if (method == QLatin1String("GET")) {
                netReply = nam->get(request);
            } else if (method == QLatin1String("POST")) {
                netReply = nam->post(request, bodyData);
            } else if (method == QLatin1String("PUT")) {
                netReply = nam->put(request, bodyData);
            } else if (method == QLatin1String("DELETE")) {
                netReply = nam->deleteResource(request);
            } else if (method == QLatin1String("PATCH")) {
                netReply = nam->sendCustomRequest(request, "PATCH", bodyData);
            } else {
                failReply(QStringLiteral("HTTP_BAD_METHOD"),
                          QStringLiteral("unsupported method: %1").arg(method))(reply);
                nam->deleteLater();
                return;
            }

            // 超时保护
            QTimer::singleShot(timeoutMs, netReply, [netReply]() {
                if (netReply->isRunning()) {
                    netReply->abort();
                }
            });

            connect(netReply, &QNetworkReply::finished, this,
                    [netReply, nam, okReply, failReply, reply, rawResponse]() {
                        nam->deleteLater();
                        const int status =
                            netReply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
                        const QByteArray data = netReply->readAll();

                        if (netReply->error() != QNetworkReply::NoError) {
                            // With rawResponse, an HTTP status error (server replied) is a valid
                            // result for ES Dev Tools — the error body carries the useful detail.
                            const bool httpStatusError =
                                netReply->error() == QNetworkReply::ContentNotFoundError
                                || (status >= 400 && status < 600);
                            if (rawResponse && status > 0 && httpStatusError) {
                                QJsonObject payload;
                                payload.insert(QStringLiteral("status"), status);
                                payload.insert(QStringLiteral("body"), QString::fromUtf8(data));
                                const QJsonDocument doc = QJsonDocument::fromJson(data);
                                if (doc.isObject()) payload.insert(QStringLiteral("json"), doc.object());
                                else if (doc.isArray()) payload.insert(QStringLiteral("json"), doc.array());
                                QJsonObject respHeaders;
                                for (const auto &pair : netReply->rawHeaderPairs()) {
                                    respHeaders.insert(QString::fromUtf8(pair.first), QString::fromUtf8(pair.second));
                                }
                                payload.insert(QStringLiteral("headers"), respHeaders);
                                okReply(payload)(reply);
                                netReply->deleteLater();
                                return;
                            }
                            failReply(
                                QStringLiteral("HTTP_ERROR"),
                                QStringLiteral("HTTP %1: %2").arg(status).arg(netReply->errorString()))(reply);
                            netReply->deleteLater();
                            return;
                        }

                        QJsonObject payload;
                        payload.insert(QStringLiteral("status"), status);
                        payload.insert(QStringLiteral("body"), QString::fromUtf8(data));
                        // 尝试解析 JSON
                        const QJsonDocument doc = QJsonDocument::fromJson(data);
                        if (doc.isObject()) {
                            payload.insert(QStringLiteral("json"), doc.object());
                        } else if (doc.isArray()) {
                            payload.insert(QStringLiteral("json"), doc.array());
                        }
                        // 响应头
                        QJsonObject respHeaders;
                        for (const auto &pair : netReply->rawHeaderPairs()) {
                            respHeaders.insert(QString::fromUtf8(pair.first),
                                               QString::fromUtf8(pair.second));
                        }
                        payload.insert(QStringLiteral("headers"), respHeaders);
                        okReply(payload)(reply);
                        netReply->deleteLater();
                    });
        });

    WebPluginMysql::registerHandlers(m_bridge, m_databaseAllowed);
    WebPluginDbClients::registerHandlers(m_bridge, m_databaseAllowed);
    WebPluginSqlite::registerHandlers(m_bridge, m_databaseAllowed, m_pluginId, m_packageRoot);
}

WebPluginApi::~WebPluginApi()
{
    auto &apis = exitGuardApis()[m_pluginId];
    for (int i = apis.size() - 1; i >= 0; --i) {
        if (apis.at(i).isNull() || apis.at(i).data() == this) {
            apis.removeAt(i);
        }
    }
    // 页面关闭 / 刷新时自动清理本插件注册的所有 MCP 工具
    WebPluginMcpRegistry::instance().unregisterAllTools(m_pluginId);
}

void WebPluginApi::stopExitGuardPage()
{
    if (!m_exitGuardActive) {
        return;
    }
    m_exitGuardActive = false;
    m_exitGuardMessage.clear();
    // 通知页面中断任务（页面自行保存/停止）
    m_bridge->emitEvent(QStringLiteral("app.exitGuardStop"), QJsonObject());
}

bool WebPluginApi::anyExitGuardActive(const QString &pluginId)
{
    const auto apis = exitGuardApis().value(pluginId);
    for (const QPointer<WebPluginApi> &api : apis) {
        if (api && api->hasExitGuard()) {
            return true;
        }
    }
    return false;
}

QString WebPluginApi::exitGuardMessageFor(const QString &pluginId)
{
    const auto apis = exitGuardApis().value(pluginId);
    for (const QPointer<WebPluginApi> &api : apis) {
        if (api && api->hasExitGuard() && !api->exitGuardMessage().isEmpty()) {
            return api->exitGuardMessage();
        }
    }
    return QStringLiteral("有任务正在运行，退出或关闭窗口会中断任务。是否继续？");
}

void WebPluginApi::stopExitGuards(const QString &pluginId)
{
    const auto apis = exitGuardApis().value(pluginId);
    for (const QPointer<WebPluginApi> &api : apis) {
        if (api) {
            api->stopExitGuardPage();
        }
    }
}

void WebPluginApi::notifyPanelEnter()
{
    if (m_panelVisible) {
        return;
    }
    m_panelVisible = true;
    QJsonObject payload;
    payload.insert(QStringLiteral("source"), QStringLiteral("list"));
    payload.insert(QStringLiteral("args"), QJsonObject());
    m_bridge->emitEvent(QStringLiteral("panel.onEnter"), payload);
}

void WebPluginApi::notifyPanelLeave()
{
    if (!m_panelVisible) {
        return;
    }
    m_panelVisible = false;
    m_bridge->emitEvent(QStringLiteral("panel.onLeave"), QJsonObject());
}

bool WebPluginApi::eventFilter(QObject *watched, QEvent *event)
{
    // 页面声明有任务在跑时，关闭插件窗口先确认（避免静默中断批量任务）。
    if (m_exitGuardActive && event && event->type() == QEvent::Close) {
        auto *panel = qobject_cast<QWidget *>(parent());
        auto *widget = qobject_cast<QWidget *>(watched);
        if (panel && widget && widget->window() == panel->window()) {
            const QString msg =
                m_exitGuardMessage.isEmpty()
                    ? tr("有任务正在运行，关闭窗口会中断任务。是否继续？")
                    : m_exitGuardMessage;
            const auto choice =
                QMessageBox::question(panel->window(), tr("xtool"), msg,
                                      QMessageBox::Yes | QMessageBox::No, QMessageBox::No);
            if (choice != QMessageBox::Yes) {
                event->ignore();
                return true;
            }
            qInfo() << "[web-plugin:" << m_pluginId << "] close confirmed, stopping task";
            stopExitGuardPage();
        }
    }
    // Global (qApp) filter. Esc-to-close must intercept key presses before the
    // focused QWebEngineView forwards them to the renderer.
    if (m_escClosesWindow && event && event->type() == QEvent::KeyPress) {
        auto *panel = qobject_cast<QWidget *>(parent());
        auto *widget = qobject_cast<QWidget *>(watched);
        if (panel && widget && widget->window() == panel->window()
            && static_cast<QKeyEvent *>(event)->key() == Qt::Key_Escape) {
            if (panel->window()->isFullScreen()) {
                qInfo() << "[web-plugin:" << m_pluginId
                        << "] esc intercepted, exiting fullscreen first";
                panel->window()->showNormal();
                return true;
            }
            qInfo() << "[web-plugin:" << m_pluginId << "] esc intercepted, closing window";
            panel->window()->close();
            return true;
        }
    }
    if (watched == qApp && event) {
        switch (event->type()) {
        case QEvent::ThemeChange:
        case QEvent::ApplicationPaletteChange: {
            QSettings settings = SettingsUtil::makeSettings();
#if defined(Q_OS_WIN)
            constexpr bool kDefaultThemeInherit = false;
#else
            constexpr bool kDefaultThemeInherit = true;
#endif
            const bool inherit =
                settings
                    .value(QStringLiteral("webPlugins/%1/themeInherit").arg(m_pluginId),
                            kDefaultThemeInherit)
                    .toBool();
            QJsonObject payload;
            payload.insert(QStringLiteral("scheme"), schemeName());
            payload.insert(QStringLiteral("inheritHost"), inherit);
            payload.insert(QStringLiteral("colors"),
                           inherit ? webPluginHostThemeColorsForPlatform() : QJsonObject());
            m_bridge->emitEvent(QStringLiteral("theme.onChanged"), payload);
            if (auto *panel = qobject_cast<WebPluginPanelWidget *>(parent())) {
                panel->refreshHostSurface();
            }
            break;
        }
        default:
            break;
        }
    }
    return QObject::eventFilter(watched, event);
}
