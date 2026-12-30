#include "web_plugin_panel.h"

#include "ixtool_host.h"
#include "ixtool_web_plugin_view.h"
#include "runtime_installer.h"
#include "web_plugin_api.h"
#include "web_plugin_bridge.h"
#include "web_plugin_fs.h"
#include "settings_util.h"
#include "xtool_data_paths.h"

#include <QApplication>
#include <QDir>
#include <QFileInfo>
#include <QHBoxLayout>
#include <QLabel>
#include <QPainter>
#include <QPaintEvent>
#include <QPointer>
#include <QProgressDialog>
#include <QSizePolicy>
#include <QTimer>
#include <QPushButton>
#include <QSettings>
#include <QStackedLayout>
#include <QUrl>
#include <QVBoxLayout>

namespace {

constexpr auto kWebEngineRuntimeId = "runtime_webengine";

/** Dev server is accepted from debug builds + developer mode, loopback only. */
QString effectiveDevUrl(const WebPluginManifest &manifest, IXToolHost *host)
{
#ifdef QT_NO_DEBUG
    return {};
#else
    if (manifest.devUrl.isEmpty()) {
        return {};
    }
    const QUrl url(manifest.devUrl);
    if (!url.isValid() || url.scheme() != QLatin1String("http")) {
        return {};
    }
    const QString hostName = url.host();
    if (hostName != QLatin1String("localhost") && hostName != QLatin1String("127.0.0.1")
        && hostName != QLatin1String("::1")) {
        return {};
    }
    bool enabled = qEnvironmentVariableIntValue("XTOOL_WEB_PLUGIN_DEV") == 1;
    if (!enabled && host && host->settings()) {
        enabled = host->settings()
                      ->value(QStringLiteral("webPlugins/developerMode"), false)
                      .toBool();
    }
    return enabled ? manifest.devUrl : QString();
#endif
}

/** Paints page backdrop behind transparent WebView2 (default page bg is black). */
class WebPluginHostBackdrop : public QWidget
{
public:
    WebPluginHostBackdrop(const QString &pluginId, const WebPluginManifest &manifest,
                          QWidget *parent = nullptr)
        : QWidget(parent)
        , m_pluginId(pluginId)
        , m_manifest(manifest)
    {
        setAttribute(Qt::WA_TransparentForMouseEvents, true);
        setAutoFillBackground(false);
    }

protected:
    void paintEvent(QPaintEvent *event) override
    {
        Q_UNUSED(event);
        QPainter painter(this);
#if defined(Q_OS_WIN)
        painter.fillRect(rect(), webPluginPanelBackdropColor(m_pluginId, m_manifest));
        return;
#endif
        if (!SettingsUtil::paintChromeWallpaper(&painter, rect())) {
            painter.fillRect(rect(), webPluginPanelBackdropColor(m_pluginId, m_manifest));
        }
    }

private:
    QString m_pluginId;
    WebPluginManifest m_manifest;
};

} // namespace

WebPluginPanelWidget::WebPluginPanelWidget(WebPluginPackageInfo info, IXToolHost *host,
                                           QWidget *parent)
    : QWidget(parent)
    , m_info(std::move(info))
    , m_host(host)
{
    setObjectName(QStringLiteral("xtoolWebPluginPanel"));
    setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Expanding);
#if defined(Q_OS_WIN)
    setAttribute(Qt::WA_TranslucentBackground);
    setAttribute(Qt::WA_NoSystemBackground, true);
    setAutoFillBackground(false);
#else
    setAttribute(Qt::WA_TranslucentBackground);
#endif

    m_hostBackdrop = new WebPluginHostBackdrop(m_info.manifest.id, m_info.manifest, this);
    m_hostBackdrop->lower();

    m_stack = new QStackedLayout(this);
    m_stack->setContentsMargins(0, 0, 0, 0);

    auto *holder = new QWidget(this);
    holder->setAttribute(Qt::WA_TranslucentBackground);
    holder->setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Expanding);
    auto *holderLayout = new QVBoxLayout(holder);
    holderLayout->setContentsMargins(0, 0, 0, 0);
    holderLayout->setSpacing(0);
    m_stack->addWidget(holder);

    auto *errorPage = new QWidget(this);
    errorPage->setObjectName(QStringLiteral("xtoolWebPluginRuntimeError"));
    auto *errorLayout = new QVBoxLayout(errorPage);
    auto *messageLabel = new QLabel(errorPage);
    messageLabel->setObjectName(QStringLiteral("xtoolWebPluginRuntimeMessage"));
    messageLabel->setAlignment(Qt::AlignCenter);
    messageLabel->setWordWrap(true);
    auto *buttonRow = new QHBoxLayout();
    buttonRow->addStretch(1);
    auto *installButton = new QPushButton(errorPage);
    installButton->setObjectName(QStringLiteral("xtoolWebPluginInstallRuntime"));
    installButton->setText(QObject::tr("Install / Update WebEngine Runtime"));
    buttonRow->addWidget(installButton);
    buttonRow->addStretch(1);
    errorLayout->addStretch(1);
    errorLayout->addWidget(messageLabel);
    errorLayout->addSpacing(12);
    errorLayout->addLayout(buttonRow);
    errorLayout->addStretch(1);
    m_stack->addWidget(errorPage);

    connect(installButton, &QPushButton::clicked, this, [this]() {
        QProgressDialog progress(QObject::tr("Downloading WebEngine runtime…"),
                                  QString(), 0, 0, this);
        progress.setWindowModality(Qt::WindowModal);
        progress.setCancelButton(nullptr);
        progress.setMinimumDuration(0);
        progress.show();
        QApplication::processEvents();

        QString error;
        const bool ok = RuntimeInstaller::install(
            QString::fromLatin1(kWebEngineRuntimeId), &error,
            [&progress](int percent, const QString &stage) {
                if (percent >= 0) {
                    progress.setLabelText(stage.isEmpty()
                                              ? QObject::tr("Downloading WebEngine runtime…")
                                              : stage);
                }
                QApplication::processEvents(QEventLoop::ExcludeUserInputEvents);
            });
        progress.close();
        if (!ok) {
            if (auto *label = findChild<QLabel *>(QStringLiteral("xtoolWebPluginRuntimeMessage"))) {
                label->setText(QObject::tr("WebEngine runtime unavailable.") + QStringLiteral("\n")
                               + error);
            }
            return;
        }
        rebuildView();
    });

    rebuildView();
}

void WebPluginPanelWidget::rebuildView()
{
    if (m_bridge) {
        m_bridge->setView(nullptr);
    }
    if (m_view) {
        delete m_view.data();
        m_view = nullptr;
    }

    m_devMode = false;
    m_entryUrl.clear();

    const QString devUrl = effectiveDevUrl(m_info.manifest, m_host);

    const QString dataDir = xtool::paths::webPluginDataDirectory(m_info.manifest.id);
    WebPluginViewOptions options;
    options.pluginId = m_info.manifest.id;
    options.packageRootPath = m_info.packageRoot;
    options.profileDataPath = QDir(dataDir).filePath(QStringLiteral("web-profile"));
    options.profileCachePath = QDir(dataDir).filePath(QStringLiteral("web-cache"));
    options.defaultWidth = m_info.manifest.window.width;
    options.defaultHeight = m_info.manifest.window.height;
    options.devUrl = devUrl;
    for (const auto &entry : m_info.manifest.permissions) {
        options.declaredPermissions.append(entry.id);
    }

    QWidget *view = m_host ? m_host->createWebPluginView(this, options) : nullptr;
    if (!view || m_host->webViewChannelScript().isEmpty()) {
        if (view) {
            delete view;
        }
        // Old runtimes ship view creation but no QWebChannel export.
        showRuntimeRequired(
            QObject::tr("This plugin requires the enhanced WebEngine runtime."));
        return;
    }

    auto *holder = m_stack->widget(0);
    if (auto *holderLayout = qobject_cast<QVBoxLayout *>(holder->layout())) {
        holderLayout->addWidget(view, 1);
    } else {
        holder->layout()->addWidget(view);
    }
    m_view = view;
    m_stack->setCurrentIndex(0);

    // Bridge wiring must happen before navigation: QWebChannel attaches to the
    // page and document-creation scripts run before any page script.
    if (!m_bridge) {
        m_bridge = new XToolWebBridge(m_info.manifest.id, m_host, this);
        m_api = new WebPluginApi(m_info.manifest.id, m_info.packageRoot, m_host, m_bridge,
                                 m_info.manifest.hasPermission(QStringLiteral("database")),
                                 m_info.manifest.themeControlHost, this);
        m_fs = new WebPluginFs(m_info.manifest, m_info.packageRoot, m_host, m_bridge, this);
    }
    m_bridge->setView(view);
    if (!m_host->webViewAttachBridge(view, QStringLiteral("xtool"), m_bridge)) {
        qWarning("[web-plugin:%s] failed to attach web channel bridge",
                 qUtf8Printable(m_info.manifest.id));
    }
    const QString injected = webPluginInjectedScript(m_host);
    if (!injected.isEmpty()) {
        m_host->webViewAddDocumentCreatedScript(view, injected);
    }
    const QString themeScript =
        webPluginHostThemeDocumentScript(m_info.manifest.id, m_info.manifest);
    if (!themeScript.isEmpty()) {
        m_host->webViewAddDocumentCreatedScript(view, themeScript);
    }

    if (!devUrl.isEmpty()) {
        m_devMode = true;
        m_entryUrl = devUrl;
    } else {
        const QString mainPath =
            QDir(m_info.packageRoot).filePath(m_info.manifest.mainPath);
        // The package may have been uninstalled while the record was still
        // listed; loading a missing file would only end in a blocked
        // navigation / renderer crash loop. Show the error page instead.
        if (!QFileInfo::exists(mainPath)) {
            qWarning("[web-plugin:%s] entry file missing, package removed?",
                     qUtf8Printable(m_info.manifest.id));
            showRuntimeRequired(
                QObject::tr("Plugin package files are missing. Reinstall the plugin."));
            return;
        }
        m_entryUrl = QUrl::fromLocalFile(mainPath).toString();
    }

    if (!m_entryUrl.isEmpty()) {
        m_host->webViewLoadUrl(m_view, QUrl(m_entryUrl));
    }
}

void WebPluginPanelWidget::showRuntimeRequired(const QString &message)
{
    if (auto *label = findChild<QLabel *>(QStringLiteral("xtoolWebPluginRuntimeMessage"))) {
        label->setText(message);
    }
    m_stack->setCurrentIndex(1);
}

void WebPluginPanelWidget::refreshHostSurface()
{
    if (m_hostBackdrop) {
        m_hostBackdrop->setGeometry(rect());
        m_hostBackdrop->update();
    }
    update();
    if (QWidget *frame = window()) {
        frame->update();
    }
}

void WebPluginPanelWidget::relayoutForHostResize()
{
    if (QWidget *outer = parentWidget()) {
        const QRect fill(QPoint(0, 0), outer->size());
        if (geometry() != fill) {
            setGeometry(fill);
        }
    }
    syncSubviewLayout();
    if (m_hostBackdrop) {
        m_hostBackdrop->setGeometry(rect());
    }
    refreshHostSurface();
    scheduleInPageHostSurfaceRefresh();
#if defined(Q_OS_WIN)
    if (m_view) {
        QMetaObject::invokeMethod(m_view, "syncHostGeometry", Qt::DirectConnection);
    }
#endif
}

void WebPluginPanelWidget::scheduleInPageHostSurfaceRefresh()
{
    if (!m_view || !m_host) {
        return;
    }
    QPointer<WebPluginPanelWidget> self(this);
    QPointer<QWidget> view = m_view;
    QTimer::singleShot(0, this, [self, view]() {
        if (!self || !view || !self->m_host) {
            return;
        }
        const int vw = view->width();
        const int vh = view->height();
        self->m_host->webViewRunJavaScript(
            view,
            QStringLiteral("window.__xtoolApplyHostSurface&&window.__xtoolApplyHostSurface("
                           "{viewportWidth:%1,viewportHeight:%2})")
                .arg(vw)
                .arg(vh));
    });
}

void WebPluginPanelWidget::syncSubviewLayout()
{
    if (layout()) {
        layout()->invalidate();
        layout()->activate();
    }
    if (QWidget *holder = m_stack ? m_stack->widget(0) : nullptr) {
        holder->resize(size());
    }
    if (m_view && m_view->parentWidget()) {
        m_view->setGeometry(m_view->parentWidget()->rect());
    }
}

void WebPluginPanelWidget::ensureTopLevelResizeFilter()
{
    Q_UNUSED(this);
    // Top-level resize sync is handled in WebView2WebPluginContainer (host).
}

bool WebPluginPanelWidget::eventFilter(QObject *watched, QEvent *event)
{
    Q_UNUSED(watched);
    Q_UNUSED(event);
    return QWidget::eventFilter(watched, event);
}

void WebPluginPanelWidget::paintEvent(QPaintEvent *event)
{
#if defined(Q_OS_WIN)
    // WebView2 is parented to the tool window HWND; opaque Qt wallpaper here covers the page.
    QWidget::paintEvent(event);
#else
    QPainter painter(this);
    painter.setCompositionMode(QPainter::CompositionMode_Source);
    if (!SettingsUtil::paintChromeWallpaper(&painter, rect())) {
        painter.fillRect(rect(), webPluginHostSurfaceBackgroundColor());
    }
    painter.setCompositionMode(QPainter::CompositionMode_SourceOver);
    QWidget::paintEvent(event);
#endif
}

void WebPluginPanelWidget::changeEvent(QEvent *event)
{
    if (event && event->type() == QEvent::WindowStateChange) {
        relayoutForHostResize();
    }
    QWidget::changeEvent(event);
}

void WebPluginPanelWidget::resizeEvent(QResizeEvent *event)
{
    QWidget::resizeEvent(event);
    syncSubviewLayout();
    if (m_hostBackdrop) {
        m_hostBackdrop->setGeometry(rect());
    }
    refreshHostSurface();
    scheduleInPageHostSurfaceRefresh();
#if defined(Q_OS_WIN)
    if (m_view) {
        QMetaObject::invokeMethod(m_view, "syncHostGeometry", Qt::DirectConnection);
    }
#endif
}

void WebPluginPanelWidget::showEvent(QShowEvent *event)
{
    QWidget::showEvent(event);
    ensureTopLevelResizeFilter();
    if (m_hostBackdrop) {
        m_hostBackdrop->setGeometry(rect());
    }
    refreshHostSurface();
    relayoutForHostResize();
    if (m_api) {
        m_api->notifyPanelEnter();
    }
}

void WebPluginPanelWidget::hideEvent(QHideEvent *event)
{
    if (m_topLevelResizeFilterTarget) {
        m_topLevelResizeFilterTarget->removeEventFilter(this);
        m_topLevelResizeFilterTarget.clear();
    }
    QWidget::hideEvent(event);
    if (m_api) {
        m_api->notifyPanelLeave();
    }
}
