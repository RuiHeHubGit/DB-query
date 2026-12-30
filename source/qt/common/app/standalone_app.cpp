#include "common/app/standalone_app.h"

#if defined(XTOOL_STANDALONE_APP)

#include "native_webview2_widget.h"
#include "platform_menu.h"
#include "plugin_icon_util.h"
#include "standalone_mcp_stdio.h"
#include "plugin_manager.h"
#include "plugin_permission.h"
#include "plugin_tool_launcher.h"
#include "settings_util.h"
#include "shutdown_hook_service.h"
#include "tool_window.h"
#include "xtool_data_paths.h"
#include "xtool_diagnostic_log.h"
#include "xtool_host_impl.h"

#include <QApplication>
#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QLocalServer>
#include <QLocalSocket>
#include <QMessageBox>
#include <QTimer>
#include <QWidget>
#include <cstdio>

namespace xtool {
namespace standalone {
namespace {

struct ProfileInfo {
    const char *id;
    const char *appName;
    const char *displayName;
    const char *pluginId;
    const char *bundledWebPackage; // directory name under <app>/plugins-web
};

ProfileInfo profileInfo()
{
#if defined(XTOOL_STANDALONE_APP_MIRUIMI)
    return {"miruimi", "miruimi", "米瑞米", "miruimi", ""};
#elif defined(XTOOL_STANDALONE_APP_DBQUERY)
    return {"db-query", "db-query", "DB Query", "db-query-web", "db-query-web"};
#else
    return {"standalone", "standalone", "Standalone", "", ""};
#endif
}

bool writeFileAtomically(const QString &destPath, const QByteArray &data)
{
    QFile out(destPath);
    if (!out.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        return false;
    }
    const qint64 written = out.write(data);
    out.close();
    return written == data.size();
}

/** Copy files recursively, skipping unchanged content and plugin runtime data dirs. */
void syncDirectory(const QString &sourceDir, const QString &destDir)
{
    QDir().mkpath(destDir);
    const QDir src(sourceDir);
    const QFileInfoList files =
        src.entryInfoList(QDir::Files | QDir::NoDotAndDotDot, QDir::Name);
    for (const QFileInfo &fi : files) {
        QFile in(fi.absoluteFilePath());
        if (!in.open(QIODevice::ReadOnly)) {
            continue;
        }
        const QByteArray data = in.readAll();
        in.close();
        const QString destPath = QDir(destDir).filePath(fi.fileName());
        bool same = false;
        QFile existing(destPath);
        if (existing.open(QIODevice::ReadOnly)) {
            same = existing.readAll() == data;
            existing.close();
        }
        if (!same) {
            writeFileAtomically(destPath, data);
        }
    }
    const QFileInfoList dirs =
        src.entryInfoList(QDir::Dirs | QDir::NoDotAndDotDot, QDir::Name);
    for (const QFileInfo &di : dirs) {
        // 插件私有数据/临时目录归用户所有，重打包时不能覆盖。
        if (di.fileName() == QLatin1String("data")
            || di.fileName() == QLatin1String("temp")) {
            continue;
        }
        syncDirectory(di.absoluteFilePath(), QDir(destDir).filePath(di.fileName()));
    }
}

/**
 * Web plugin packages are normally installed under the user data directory.
 * A standalone build ships the package next to the executable under
 * <app>/plugins-web/<id>/; copy it into the user package dir on startup so
 * WebPluginRegistry discovers it without any marketplace install step.
 */
void seedBundledWebPackages()
{
    const QString bundleRoot = QCoreApplication::applicationDirPath()
                               + QStringLiteral("/plugins-web");
    const QDir bundleDir(bundleRoot);
    if (!bundleDir.exists()) {
        return;
    }
    const QFileInfoList packages =
        bundleDir.entryInfoList(QDir::Dirs | QDir::NoDotAndDotDot, QDir::Name);
    for (const QFileInfo &pkg : packages) {
        if (!QFileInfo::exists(pkg.absoluteFilePath() + QStringLiteral("/plugin.json"))) {
            continue;
        }
        const QString dest = QDir(xtool::paths::webPluginsDirectory()).filePath(pkg.fileName());
        syncDirectory(pkg.absoluteFilePath(), dest);
    }
}

} // namespace

QString profileAppName()
{
    return QString::fromUtf8(profileInfo().appName);
}

QString profileOrgName()
{
#if defined(Q_OS_MAC)
    return QStringLiteral("x_tool");
#else
    return QStringLiteral("xtool");
#endif
}

QString profileDisplayName()
{
    return QString::fromUtf8(profileInfo().displayName);
}

int runStandaloneApp(QApplication &app)
{
    const ProfileInfo info = profileInfo();
    const QString pluginId = QString::fromUtf8(info.pluginId);
    const QString displayName = QString::fromUtf8(info.displayName);
    const bool mcpStdio = QCoreApplication::arguments().contains(QStringLiteral("--mcp-stdio"));

#if !defined(XTOOL_STANDALONE_APP_DBQUERY)
    if (mcpStdio) {
        std::fprintf(stderr, "--mcp-stdio is only supported by the db-query standalone build\n");
        return 2;
    }
#endif

    QApplication::setQuitOnLastWindowClosed(false);

    // Single instance per standalone app id. MCP stdio processes are per-client
    // and must bypass the lock, otherwise WorkBuddy's launch exits immediately.
    const QString serverName =
        QStringLiteral("xtool-standalone-%1-single-instance").arg(QLatin1String(info.id));
    if (!mcpStdio) {
        QLocalSocket probe;
        probe.connectToServer(serverName);
        if (probe.waitForConnected(400)) {
            probe.write("activate");
            probe.flush();
            probe.waitForBytesWritten(600);
            return 0;
        }
    }

    seedBundledWebPackages();

    auto failStartup = [mcpStdio, &displayName](const QString &message) {
        if (mcpStdio) {
            const QByteArray bytes = message.toUtf8();
            std::fwrite(bytes.constData(), 1, bytes.size(), stderr);
            std::fputc('\n', stderr);
            std::fflush(stderr);
        } else {
            QMessageBox::critical(nullptr, displayName, message);
        }
    };

    PluginManager::instance().initialize(&XToolHostImpl::instance());

    const PluginRecord record = PluginManager::instance().findById(pluginId);
    if (record.meta.id.isEmpty()) {
        failStartup(QStringLiteral("找不到插件 %1。请确认程序目录完整（plugins 文件夹未被删除），"
                                   "然后重新启动。").arg(pluginId));
        return 1;
    }

    // Native MCP stdio mode: no GUI, no WebView, no JS. Core database
    // operations and MCP protocol are implemented entirely in C++.
    if (mcpStdio) {
        StandaloneMcpStdio bridge(&app);
        if (!bridge.start()) {
            failStartup(QStringLiteral("启动 MCP stdio 服务失败。"));
            return 1;
        }
        const int exitCode = app.exec();
        bridge.stop();
        NativeWebView2Widget::shutdownAll();
        return exitCode;
    }

    // 独立软件自带并信任该插件，首次启动不再弹权限确认框。
    PluginPermission::grant(pluginId, record.meta.permissions);

    const QIcon pluginIcon = PluginIconUtil::iconForPluginId(pluginId);
    if (!pluginIcon.isNull()) {
        QApplication::setWindowIcon(pluginIcon);
    }

    // Keep a hidden host window so ToolWindowManager behaves like the main shell.
    QWidget hostWindow;
    hostWindow.setWindowFlags(Qt::Tool | Qt::FramelessWindowHint);
    hostWindow.resize(1, 1);
    hostWindow.move(-10000, -10000);
    ToolWindowManager::instance()->setHostWindow(&hostWindow);

    QString error;
    if (!PluginToolLauncher::openPlugin(pluginId, &error)) {
        const QString detail = error.isEmpty() ? QStringLiteral("未知错误") : error;
        failStartup(QStringLiteral("打开 %1 失败：\n%2").arg(displayName, detail));
        return 1;
    }

    ToolFrameWindow *mainWindow = ToolWindowManager::instance()->findTool(pluginId);
    if (!mainWindow) {
        failStartup(QStringLiteral("%1 窗口创建失败。").arg(displayName));
        return 1;
    }

    auto *server = new QLocalServer(&app);
    if (server->listen(serverName)) {
        QObject::connect(server, &QLocalServer::newConnection, &app, [pluginId, server]() {
            while (QLocalSocket *socket = server->nextPendingConnection()) {
                socket->disconnectFromServer();
                socket->deleteLater();
            }
            if (ToolFrameWindow *window = ToolWindowManager::instance()->findTool(pluginId)) {
                if (window->isMinimized()) {
                    window->showNormal();
                }
                window->show();
                window->raise();
                window->activateWindow();
                platformBringWindowToFront(window);
            }
        });
    }

    QObject::connect(mainWindow, &QObject::destroyed, &app, []() {
        ShutdownHookService::requestApplicationQuit();
    });

    const int exitCode = app.exec();
    NativeWebView2Widget::shutdownAll();
    return exitCode;
}

} // namespace standalone
} // namespace xtool

#endif // XTOOL_STANDALONE_APP
