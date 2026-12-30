#include <QApplication>
#include <QCoreApplication>
#include <QDebug>
#include <QElapsedTimer>
#include <QEventLoop>
#include <QIcon>
#include <QLocalServer>
#include <QLocalSocket>
#include <QLoggingCategory>
#include <QSettings>
#include <QThread>
#include <QTimer>
#include <cstdio>
#include <cstring>

#ifdef _WIN32
#include <windows.h>
#include <io.h>
#include <fcntl.h>
#endif

#if defined(Q_OS_LINUX)
#include <unistd.h>
#include <QFile>
#include <QFileInfo>
#include <QLibraryInfo>
#include <QStringList>
#endif

#if QT_VERSION >= QT_VERSION_CHECK(6, 5, 0)
#include <QGuiApplication>
#include <QStyleHints>
#endif
#include "mainwindow.h"
#include "file_association_util.h"
#include "pending_file_open.h"
#include "plugin_tool_launcher.h"
#include "platform_taskbar.h"
#if defined(Q_OS_MAC)
#include "macos_platform.h"
#endif
#if defined(Q_OS_WIN)
#include "windows_platform.h"
#endif
#include "app_update_ipc.h"
#include "plugin_manager.h"
#include "plugin_dev_mcp_server.h"
#include "settings_util.h"
#include "trial_license_service.hpp"
#include "xtool_data_paths.h"
#include "xtool_host_impl.h"
#include "upgrade_notice.h"
#if defined(XTOOL_USE_WEBENGINE) && XTOOL_USE_WEBENGINE
// 自定义 scheme（xtool-miruimi / xtool-md …）必须在 QtWebEngine::initialize() 之前注册，
// 否则 Chromium 会把它们当未知 scheme 直接拦掉，米瑞米 3D 场景的 three.js import 全失败。
#include "xtool_webengine_schemes.hpp"
#endif
#include "native_webview2_widget.h"
#include "xtool_diagnostic_log.h"
#if defined(XTOOL_STANDALONE_APP)
#include "common/app/standalone_app.h"
#endif

#ifdef XTOOL_USE_CPP_BACKEND
#include "xtool_backend.hpp"
#endif

#if defined(XTOOL_USE_QT_WEBVIEW) && XTOOL_USE_QT_WEBVIEW
#include <QtWebView/QtWebView>
#endif

#ifdef XTOOL_AI_CONSOLE_TRACE
static void qtConsoleMessageHandler(QtMsgType type, const QMessageLogContext &context, const QString &msg)
{
    const char *level = "INFO";
    switch (type) {
    case QtDebugMsg:
        level = "DEBUG";
        break;
    case QtWarningMsg:
        level = "WARN";
        break;
    case QtCriticalMsg:
        level = "CRIT";
        break;
    case QtFatalMsg:
        level = "FATAL";
        break;
    case QtInfoMsg:
    default:
        level = "INFO";
        break;
    }
    if (context.file) {
        std::fprintf(stderr, "[Qt/%s] %s (%s:%d)\n", level, msg.toUtf8().constData(), context.file, context.line);
    } else {
        std::fprintf(stderr, "[Qt/%s] %s\n", level, msg.toUtf8().constData());
    }
    std::fflush(stderr);
    if (type == QtFatalMsg) {
        abort();
    }
}
#endif

int main(int argc, char *argv[])
{
    // Suppress Qt warnings for unknown QSS properties (e.g., "cursor")
    QLoggingCategory::setFilterRules(QStringLiteral("qt.stylesheets.warning=false"));

    bool mcpStdioMode = false;
    for (int i = 1; i < argc; ++i) {
        if (std::strcmp(argv[i], "--mcp-stdio") == 0) {
            mcpStdioMode = true;
            break;
        }
    }

#ifdef _WIN32
    // Set console to UTF-8 mode for MSYS2/MinGW environments.
    // In MCP stdio mode stdout carries only JSON-RPC frames: keep it binary and
    // never switch stderr to _O_U8TEXT (our diagnostics already write UTF-8 bytes).
    const char *msystem = std::getenv("MSYSTEM");
    if (mcpStdioMode) {
        _setmode(_fileno(stdout), _O_BINARY);
    } else if (msystem) {
        _setmode(_fileno(stderr), _O_U8TEXT);
    }
    SetConsoleOutputCP(CP_UTF8);
    SetConsoleCP(CP_UTF8);
#endif
    (void)mcpStdioMode;

#if QT_VERSION < QT_VERSION_CHECK(6, 0, 0)
    QApplication::setAttribute(Qt::AA_EnableHighDpiScaling);
    QApplication::setAttribute(Qt::AA_UseHighDpiPixmaps);
#endif

#if defined(Q_OS_MAC) || defined(Q_OS_LINUX)
    // Must be set before QApplication when multiple QWebEngineView instances may exist.
    // Linux 上现在至少有 Markdown 预览 + 米瑞米 3D 场景 + 网页插件面板三类视图，
    // 不共享 GL 上下文时 Chromium 会在第二个 view 上抛 "context sharing" 错误。
    QCoreApplication::setAttribute(Qt::AA_ShareOpenGLContexts);
#endif

#if defined(Q_OS_LINUX)
    // QtWebEngine 的 Chromium 以 uid 0 运行时直接拒绝启动
    // （"Running as root without --no-sandbox is not supported"），而 WSL / 容器里
    // 默认就是 root。在 WebEngine 初始化前补上开关：用户显式设过
    // QTWEBENGINE_DISABLE_SANDBOX 就尊重用户的值，否则强制打开并提示一次。
    if (::geteuid() == 0 && qEnvironmentVariableIsEmpty("QTWEBENGINE_DISABLE_SANDBOX")) {
        qputenv("QTWEBENGINE_DISABLE_SANDBOX", "1");
        std::fprintf(stderr,
                     "[xtool] running as root: forced QTWEBENGINE_DISABLE_SANDBOX=1 "
                     "(Chromium sandbox cannot be used by uid 0)\n");
    }

    // WSL2 + Mesa ≥ 24.3 的驱动选择回归：/dev/dxg 在、nvidia-smi 也认得到卡，
    // 但 Mesa 不再自动挑 d3d12 Gallium 驱动，glxinfo 的 renderer 直接是
    // llvmpipe（CPU 软光栅）。米瑞米 3D 场景按硬件 GPU 配置（600+ mesh、
    // 阴影、DPR 2），在软光栅下每转一帧都要重画整屏，表现就是「旋转卡顿」。
    // Chromium 的 WebGL 走系统 EGL，同样受影响。
    // 这里只在 WSL 且驱动文件确实存在时补上后端；用户自己指定过就完全尊重，
    // 老版 Mesa 没有 d3d12_dri.so，硬指定反而会让 GL 上下文创建直接失败。
    if (qEnvironmentVariableIsEmpty("GALLIUM_DRIVER")
        && qEnvironmentVariableIsEmpty("MESA_LOADER_DRIVER_OVERRIDE")
        && qEnvironmentVariableIsEmpty("LIBGL_ALWAYS_SOFTWARE")
        && QFileInfo::exists(QStringLiteral("/dev/dxg"))) {
        QFile osRelease(QStringLiteral("/proc/sys/kernel/osrelease"));
        const bool isWsl = osRelease.open(QIODevice::ReadOnly)
            && QString::fromUtf8(osRelease.readAll())
                   .contains(QStringLiteral("microsoft"), Qt::CaseInsensitive);
        if (isWsl) {
            QStringList driDirs{QStringLiteral("/usr/lib/dri"), QStringLiteral("/usr/lib64/dri")};
            for (const QString &arch : {QStringLiteral("x86_64-linux-gnu"),
                                        QStringLiteral("aarch64-linux-gnu"),
                                        QStringLiteral("i386-linux-gnu")}) {
                driDirs << QStringLiteral("/usr/lib/%1/dri").arg(arch);
            }
            for (const QString &dir : driDirs) {
                if (!QFileInfo::exists(dir + QStringLiteral("/d3d12_dri.so"))) {
                    continue;
                }
                qputenv("GALLIUM_DRIVER", "d3d12");
                std::fprintf(stderr,
                             "[xtool] WSL2 + Mesa: forcing GALLIUM_DRIVER=d3d12 "
                             "(default would be llvmpipe software rendering)\n");
                break;
            }
        }
    }

    // WSLg 的会话默认是 Wayland（WAYLAND_DISPLAY=wayland-0），QPA 也就落到 wayland
    // 插件上。但全局热键只有 xcb 平台做得到：热键靠 XGrabKey 抢 X root window，按键
    // 事件从 Qt 的 xcb 事件流（xcb_generic_event_t）里取；Wayland 会话下这条事件流
    // 根本不存在，于是 HotkeyManager 直接放弃注册（Alt+Q / Alt+Y / Alt+F 全失效）。
    // WSLg 自带 XWayland（DISPLAY=:0），把 QPA 换成 xcb 就能恢复热键；渲染仍是
    // EGL → d3d12（glxinfo 在 X11 下同样是 D3D12），不影响硬件加速。
    // 只在 WSL + 确实存在 xcb 平台插件时才切：缺插件会让 Qt 起不来；
    // 用户自己设了 QT_QPA_PLATFORM（想留在原生 Wayland）就完全尊重。
    if (qEnvironmentVariableIsEmpty("QT_QPA_PLATFORM")
        && qEnvironmentVariableIsEmpty("QT_QPA_PLATFORM_PLUGIN_PATH")
        && !qEnvironmentVariableIsEmpty("WAYLAND_DISPLAY")
        && !qEnvironmentVariableIsEmpty("DISPLAY")) {
        QFile osRelease(QStringLiteral("/proc/sys/kernel/osrelease"));
        const bool isWsl = osRelease.open(QIODevice::ReadOnly)
            && QString::fromUtf8(osRelease.readAll())
                   .contains(QStringLiteral("microsoft"), Qt::CaseInsensitive);
        if (isWsl) {
            QStringList qxcbs{
                QLibraryInfo::path(QLibraryInfo::PluginsPath)
                    + QStringLiteral("/platforms/libqxcb.so")};
            for (const QString &arch : {QStringLiteral("x86_64-linux-gnu"),
                                        QStringLiteral("aarch64-linux-gnu"),
                                        QStringLiteral("i386-linux-gnu")}) {
                qxcbs << QStringLiteral("/usr/lib/%1/qt6/plugins/platforms/libqxcb.so").arg(arch);
            }
            qxcbs << QStringLiteral("/usr/lib/qt6/plugins/platforms/libqxcb.so")
                  << QStringLiteral("/usr/lib64/qt6/plugins/platforms/libqxcb.so");

            // Qt 6.5 起 xcb 平台插件强依赖 libxcb-cursor（缺了 Qt 会在启动时直接
            // 报 "could not load the Qt platform plugin xcb" 然后退出），而 WSL 的
            // 最小镜像经常没装。宁可不切，也不能把原本能跑的 Wayland 会话搞崩。
#if QT_VERSION >= QT_VERSION_CHECK(6, 5, 0)
            const auto hasXcbCursor = []() {
                const QStringList dirs{
                    QStringLiteral("/usr/lib/x86_64-linux-gnu"),
                    QStringLiteral("/usr/lib/aarch64-linux-gnu"),
                    QStringLiteral("/usr/lib/i386-linux-gnu"),
                    QStringLiteral("/usr/lib64"),
                    QStringLiteral("/usr/lib"),
                    QStringLiteral("/lib/x86_64-linux-gnu"),
                };
                for (const QString &dir : dirs) {
                    if (QFileInfo::exists(dir + QStringLiteral("/libxcb-cursor.so.0"))) {
                        return true;
                    }
                }
                return false;
            };
            if (!hasXcbCursor()) {
                std::fprintf(stderr,
                             "[xtool] WSLg: global hotkeys need the xcb platform, but "
                             "libxcb-cursor is missing; staying on Wayland.\n"
                             "[xtool]   install it with: apt install libxcb-cursor0\n");
                qxcbs.clear();
            }
#endif
            for (const QString &plugin : qxcbs) {
                if (!QFileInfo::exists(plugin)) {
                    continue;
                }
                qputenv("QT_QPA_PLATFORM", "xcb");
                std::fprintf(stderr,
                             "[xtool] WSLg: switching Qt platform to xcb (%s) so global hotkeys "
                             "work; set QT_QPA_PLATFORM=wayland to stay on native Wayland\n",
                             qPrintable(plugin));
                break;
            }
        }
    }
#endif

    QApplication app(argc, argv);

    // 先确定应用身份：下面从插件 ABI 读取 manifest 声明的 scheme 时需要解析
    // 用户插件目录（QStandardPaths 依赖 organization/application name）。
#if defined(XTOOL_STANDALONE_APP)
    app.setApplicationName(xtool::standalone::profileAppName());
    app.setOrganizationName(xtool::standalone::profileOrgName());
#else
    app.setApplicationName("xtool");
#if defined(Q_OS_MAC)
    app.setOrganizationName("x_tool");
#else
    app.setOrganizationName("xtool");
#endif
#endif
    app.setApplicationVersion("1.7.62");

#if defined(XTOOL_USE_WEBENGINE) && XTOOL_USE_WEBENGINE
    // 早注册：任何 QWebEngineView（Markdown 预览 / 网页插件 / 插件 3D 场景）创建前完成。
    // 插件自己的 scheme 来自其 manifest（ABI），不再写死在宿主的 scheme 表里。
    registerXtoolWebEngineUrlSchemes(PluginManager::declaredWebSchemes());
#endif

#if defined(XTOOL_USE_QT_WEBVIEW) && XTOOL_USE_QT_WEBVIEW
    QtWebView::initialize();
#endif

    // Capture QFileOpenEvent before MainWindow exists (common on macOS Finder open).
    PendingFileOpen::installEarlyCapture(&app);
    PendingFileOpen::setDeliverHandler([](const QString &path) {
        PluginToolLauncher::openDocument(path);
    });

    const QIcon appIcon(QStringLiteral(":/icon"));
    if (!appIcon.isNull()) {
        QApplication::setWindowIcon(appIcon);
    }

#ifdef XTOOL_AI_CONSOLE_TRACE
    qInstallMessageHandler(qtConsoleMessageHandler);
    std::fprintf(stderr, "[xtool_qt] console trace build - tool/SSE logs go to stderr\n");
    std::fflush(stderr);
#endif

#ifdef XTOOL_USE_CPP_BACKEND
    xtool::XtoolBackend::initialize(
        std::filesystem::path(QCoreApplication::applicationDirPath().toStdString()));
    QObject::connect(&app, &QApplication::aboutToQuit, []() {
        xtool::XtoolBackend::shutdown();
    });
#endif

#if defined(Q_OS_MAC)
    MacPlatformInit();
#elif defined(Q_OS_WIN)
    WindowsPlatformInit();
#endif
    QApplication::setQuitOnLastWindowClosed(false);

#if defined(Q_OS_MAC)
    xtool::paths::ensureUserDataLayout();
#else
    xtool::paths::ensureI18nDefaultsSeeded();
#endif

    xtool::diag::installQtMessageHandler();
    xtool::diag::installCrashHandlers();

    // 从「日志可用」开始计时：插件管理器自己的 [startup] 分段是从它 initialize()
    // 才算起的，这一段（语言 / 外观 / 单实例探测 / 授权）以前没有数字可看。
    QElapsedTimer bootClock;
    bootClock.start();

    // 升级说明的“旧版本”基线必须在首次写入 language 等默认设置之前判定。
    UpgradeNotice::captureStartupBaseline();
    SettingsUtil::applyLanguage();
    SettingsUtil::applyGlobalAppearance();

#if QT_VERSION >= QT_VERSION_CHECK(6, 5, 0)
    QObject::connect(QGuiApplication::styleHints(), &QStyleHints::colorSchemeChanged, &app,
                     [](Qt::ColorScheme) {
                         const QSettings settings = SettingsUtil::makeSettings();
                         const QString theme =
                             settings.value(QStringLiteral("appearance/theme"),
                                            SettingsUtil::defaultAppearanceTheme())
                                 .toString();
                         if (theme == QStringLiteral("system")) {
                             SettingsUtil::applyGlobalAppearance();
                         }
                     });
#endif

#if defined(XTOOL_STANDALONE_APP)
    // Standalone build: the profile plugin is the whole application. No shell
    // window, marketplace auto-update or trial license flow is initialized.
    return xtool::standalone::runStandaloneApp(app);
#endif

    const QString instanceServerName = QStringLiteral("xtool-qt-single-instance");
    {
        QLocalSocket probe;
        probe.connectToServer(instanceServerName);
        if (probe.waitForConnected(400)) {
            // macOS often delivers the document via QFileOpenEvent, not argv.
            for (int i = 0; i < 25 && PendingFileOpen::queuedCount() == 0; ++i) {
                app.processEvents(QEventLoop::AllEvents, 40);
                if (PendingFileOpen::queuedCount() > 0) {
                    break;
                }
                QThread::msleep(20);
            }
            QStringList args = QCoreApplication::arguments();
            for (const QString &path : PendingFileOpen::takeQueuedPaths()) {
                if (!args.contains(path)) {
                    args.append(path);
                }
            }
            const QByteArray payload = args.join(QChar(0)).toUtf8();
            probe.write(payload);
            probe.flush();
            probe.waitForBytesWritten(800);
#ifndef Q_OS_WIN
            // 第二个实例只负责把参数转发给已运行的实例。若旧实例还是升级前的版本
            // （不认识新参数），这里会静默退出、界面毫无反应——在没有托盘的环境里
            // 极易被误判成"程序坏了"。所以明确提示一句。
            std::fprintf(stderr,
                         "[xtool] forwarded to the running instance. "
                         "If no window appeared, the running instance is stale; "
                         "run: pkill -9 xtool  then start again.\n");
            std::fflush(stderr);
#endif
            return 0;
        }
    }

    // 试用授权检查以前是「同步打两个 HTTPS」，排在 PluginManager / MainWindow 之前，
    // 整段启动都在等网络（超时 20s×2）。现在换成异步：后台线程评估，主线程立刻继续，
    // 只有确实过期才排队回 GUI 线程弹窗。启动路径上不再有任何网络等待。
    QTimer::singleShot(600, &app, []() {
        xtool::TrialLicenseService::ensureAccessOrWarnAsync();
    });

    qInfo().noquote() << QStringLiteral("[startup] preInit: %1 ms").arg(bootClock.elapsed());

    PluginManager::instance().initialize(&XToolHostImpl::instance());

    MainWindow mainWindow;

    // Local MCP server for plugin developers (settings: devTools/pluginMcpPort, 0 = off).
    {
        const QSettings devSettings = SettingsUtil::makeSettings();
        quint16 mcpPort = quint16(devSettings
                                      .value(QStringLiteral("devTools/pluginMcpPort"),
                                             int(PluginDevMcpServer::kDefaultPort))
                                      .toInt());
        if (mcpPort != 0) {
            PluginDevMcpServer::instance().setOpenPluginHandler(
                [&mainWindow](const QString &pluginId) { mainWindow.openPluginTool(pluginId); });
            PluginDevMcpServer::instance().start(mcpPort);
        }
    }

    AppUpdateIpcServer::instance().start(&mainWindow);
    // 不再登记「打开方式」，也不调用 SHChangeNotify。只在首次启动撤掉以前写入的关联。
    FileAssociation::registerWithOperatingSystem();
    mainWindow.handleExternalCommand(QCoreApplication::arguments());
    PendingFileOpen::setDeliveryReady();

    QLocalServer::removeServer(instanceServerName);
    auto *instanceServer = new QLocalServer(&app);
    if (instanceServer->listen(instanceServerName)) {
        QObject::connect(instanceServer, &QLocalServer::newConnection, &app, [instanceServer, &mainWindow]() {
            while (QLocalSocket *socket = instanceServer->nextPendingConnection()) {
                if (socket->bytesAvailable() > 0 || socket->waitForReadyRead(1000)) {
                    QByteArray raw = socket->readAll();
                    // 对端可能还在写；读到断开为止，避免半截参数把请求文件路径截断。
                    while (socket->state() == QLocalSocket::ConnectedState
                           && socket->waitForReadyRead(200)) {
                        raw += socket->readAll();
                    }
                    raw += socket->readAll();
                    const QStringList args =
                        QString::fromUtf8(raw).split(QChar(0), Qt::SkipEmptyParts);
                    mainWindow.handleExternalCommand(args);
                }
                socket->disconnectFromServer();
                socket->deleteLater();
            }
        });
    }

    const int exitCode = app.exec();
    // aboutToQuit 已卸插件。这里再收一次 WebView2，避免事件循环结束后子进程仍占着 DLL。
    NativeWebView2Widget::shutdownAll();
    AppUpdateIpcServer::instance().stop();
    return exitCode;
}
