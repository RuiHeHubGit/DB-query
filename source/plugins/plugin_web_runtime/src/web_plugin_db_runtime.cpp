#include "web_plugin_db_runtime.h"

#include "runtime_installer.h"
#include "runtimes_catalog.h"
#include "xtool_data_paths.h"

#include <QApplication>
#include <QCoreApplication>
#include <QDir>
#include <QDirIterator>
#include <QEventLoop>
#include <QFileInfo>
#include <QHash>
#include <QJsonDocument>
#include <QJsonParseError>
#include <QJsonValue>
#include <QLibrary>
#include <QMutex>
#include <QMutexLocker>
#include <QProgressDialog>
#include <QScopeGuard>
#include <QSet>
#include <QThread>
#include <QWidget>

#include <functional>
#include <memory>

#if defined(Q_OS_WIN)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

namespace {

struct EngineSpec {
    const char *engine;
    const char *runtimeId;
    const char *fileName;
    const char *displayName;
    bool native;
};

const EngineSpec kEngineSpecs[] = {
    {"mysql", "web_db_mysql", "xtool_db_mysql.dll", "MySQL 原生驱动", true},
    {"postgres", "web_db_postgres", "xtool_db_postgres.dll", "PostgreSQL 原生驱动", true},
    {"mongo", "web_db_mongosh", "mongosh.exe", "MongoDB Shell", false},
};

const EngineSpec *specFor(const QString &engine)
{
    for (const EngineSpec &spec : kEngineSpecs) {
        if (engine == QLatin1String(spec.engine)) {
            return &spec;
        }
    }
    return nullptr;
}

QString findFileUnder(const QString &root, const QString &fileName)
{
    if (!QDir(root).exists()) {
        return QString();
    }
    QDirIterator it(root, QDir::Files, QDirIterator::Subdirectories);
    while (it.hasNext()) {
        const QString candidate = it.next();
        if (QFileInfo(candidate).fileName().compare(fileName, Qt::CaseInsensitive) == 0) {
            return QDir::cleanPath(candidate);
        }
    }
    return QString();
}

QString findRuntimeFile(const EngineSpec &spec)
{
    const QStringList candidates =
        xtool::paths::runtimeDirectoryCandidates(QString::fromLatin1(spec.runtimeId));
    for (const QString &root : candidates) {
        if (!QDir(root).exists()) {
            continue;
        }
        // The installer writes this marker before extraction. A file that is already
        // present in a half-extracted directory must not be treated as usable.
        if (QFileInfo(QDir(root).filePath(QStringLiteral(".xtool-installing"))).exists()) {
            continue;
        }
        const QString file = findFileUnder(root, QString::fromLatin1(spec.fileName));
        if (!file.isEmpty()) {
            return file;
        }
    }
    return QString();
}

QJsonObject makeError(const QString &code, const QString &message)
{
    QJsonObject error;
    error.insert(QStringLiteral("code"), code);
    error.insert(QStringLiteral("message"), message);
    return error;
}

QString formatMegabytes(qint64 bytes)
{
    if (bytes <= 0) {
        return QString();
    }
    return QString::number(bytes / (1024.0 * 1024.0), 'f', 1);
}

struct HelperApi {
    QLibrary *library = nullptr;
    const char *(*query)(const char *) = nullptr;
    void (*freeResult)(const char *) = nullptr;
};

QMutex &helperMutex()
{
    static QMutex mutex;
    return mutex;
}

QHash<QString, std::shared_ptr<HelperApi>> &helperCache()
{
    static QHash<QString, std::shared_ptr<HelperApi>> cache;
    return cache;
}

bool loadLibraryWithDependencies(const QString &path, QLibrary *library, QString *error)
{
#if defined(Q_OS_WIN)
    const QString directory = QFileInfo(path).absolutePath();
    wchar_t previous[4096];
    const DWORD previousLength = GetDllDirectoryW(4096, previous);
    SetDllDirectoryW(QDir(directory).absolutePath().toStdWString().c_str());
    const bool loaded = library->load();
    SetDllDirectoryW(previousLength > 0 ? previous : nullptr);
    if (!loaded) {
        if (error) {
            *error = library->errorString();
        }
        return false;
    }
    return true;
#else
    if (!library->load()) {
        if (error) {
            *error = library->errorString();
        }
        return false;
    }
    return true;
#endif
}

std::shared_ptr<HelperApi> helperFor(const EngineSpec &spec, const QString &path,
                                     QString *error)
{
    QMutexLocker locker(&helperMutex());
    auto it = helperCache().find(QString::fromLatin1(spec.engine));
    if (it != helperCache().end()) {
        return it.value();
    }

    auto helper = std::make_shared<HelperApi>();
    helper->library = new QLibrary(path);
    QString loadError;
    if (!loadLibraryWithDependencies(path, helper->library, &loadError)) {
        if (error) {
            *error = QStringLiteral("无法加载 %1 原生驱动（%2）：%3")
                         .arg(QString::fromLatin1(spec.displayName), path, loadError);
        }
        delete helper->library;
        helper->library = nullptr;
        return nullptr;
    }
    helper->query = reinterpret_cast<const char *(*)(const char *)>(
        helper->library->resolve("xtool_db_query"));
    helper->freeResult = reinterpret_cast<void (*)(const char *)>(
        helper->library->resolve("xtool_db_free"));
    if (!helper->query || !helper->freeResult) {
        if (error) {
            *error = QStringLiteral("原生驱动缺少所需入口：%1").arg(path);
        }
        delete helper->library;
        helper->library = nullptr;
        return nullptr;
    }
    helperCache().insert(QString::fromLatin1(spec.engine), helper);
    return helper;
}

void finishNativeResult(const QByteArray &raw, const QString &engine,
                        const std::function<void(bool, const QJsonObject &)> &done)
{
    if (raw.isEmpty()) {
        done(false, makeError(engine.toUpper() + QStringLiteral("_NATIVE_FAILED"),
                              QStringLiteral("原生数据库驱动没有返回结果")));
        return;
    }
    QJsonParseError parseError;
    const QJsonDocument document = QJsonDocument::fromJson(raw, &parseError);
    if (parseError.error != QJsonParseError::NoError || !document.isObject()) {
        done(false, makeError(engine.toUpper() + QStringLiteral("_NATIVE_FAILED"),
                              QStringLiteral("原生数据库驱动返回了无效结果：%1")
                                  .arg(parseError.errorString())));
        return;
    }
    const QJsonObject result = document.object();
    if (result.contains(QStringLiteral("success"))
        && !result.value(QStringLiteral("success")).toBool()) {
        QJsonObject error = result.value(QStringLiteral("error")).toObject();
        if (!error.contains(QStringLiteral("code"))) {
            error.insert(QStringLiteral("code"),
                         engine.toUpper() + QStringLiteral("_NATIVE_FAILED"));
        }
        if (!error.contains(QStringLiteral("message"))) {
            error.insert(QStringLiteral("message"), QStringLiteral("数据库执行失败"));
        }
        done(false, error);
        return;
    }
    done(true, result);
}

} // namespace

namespace WebPluginDbRuntime {

bool preferNativeRuntime()
{
    const QString value = qEnvironmentVariable("XTOOL_DB_FORCE_NATIVE");
    return value == QLatin1String("1")
           || value.compare(QStringLiteral("true"), Qt::CaseInsensitive) == 0;
}

bool ensureEngineRuntime(const QString &engine, QString *errorMessage)
{
    const EngineSpec *spec = specFor(engine);
    if (!spec) {
        if (errorMessage) {
            *errorMessage = QStringLiteral("未知数据库驱动类型：%1").arg(engine);
        }
        return false;
    }
#if !defined(Q_OS_WIN)
    if (errorMessage) {
        *errorMessage = QStringLiteral("当前平台暂不支持自动准备数据库原生驱动。");
    }
    return false;
#else
    if (!findRuntimeFile(*spec).isEmpty()) {
        return true;
    }

    static QMutex installMutex;
    static QSet<QString> installing;
    const QString runtimeId = QString::fromLatin1(spec->runtimeId);
    {
        QMutexLocker locker(&installMutex);
        if (installing.contains(runtimeId)) {
            if (errorMessage) {
                *errorMessage = QStringLiteral("%1 正在下载，请稍后重试。")
                                    .arg(QString::fromLatin1(spec->displayName));
            }
            return false;
        }
        if (!findRuntimeFile(*spec).isEmpty()) {
            return true;
        }
        installing.insert(runtimeId);
    }
    const auto cleanup = qScopeGuard([runtimeId]() {
        QMutexLocker locker(&installMutex);
        installing.remove(runtimeId);
    });

    // The installed runtime directory may contain a previous incomplete package
    // without the file we need (older packages / interrupted installs).  The host
    // installer treats any non-empty directory as installed, so clear that specific
    // runtime first and let it reinstall from the catalog.
    const QString installDir =
        QDir(xtool::paths::installedRuntimesDirectory()).filePath(runtimeId);
    if (QDir(installDir).exists() && !QDir(installDir).removeRecursively()) {
        if (errorMessage) {
            *errorMessage = QStringLiteral("无法清理不完整的驱动运行时：%1").arg(installDir);
        }
        return false;
    }

    if (RuntimesCatalog::instance().findById(runtimeId).id.isEmpty()) {
        RuntimesCatalog::instance().loadDefaultRemote(nullptr);
    }
    const RuntimeMeta meta = RuntimesCatalog::instance().findById(runtimeId);
    if (meta.id.isEmpty()) {
        if (errorMessage) {
            *errorMessage = QStringLiteral("没有找到 %1 的运行时配置，请检查能否连接插件清单。")
                                .arg(QString::fromLatin1(spec->displayName));
        }
        return false;
    }

    QProgressDialog progress(QApplication::activeWindow());
    progress.setWindowTitle(QStringLiteral("下载数据库驱动"));
    progress.setWindowModality(Qt::ApplicationModal);
    progress.setMinimumDuration(0);
    progress.setAutoClose(false);
    progress.setAutoReset(false);
    progress.setCancelButton(nullptr);
    progress.setRange(0, 100);
    progress.setValue(0);
    QString label = QStringLiteral("首次使用 %1，正在下载 %2")
                        .arg(QString::fromLatin1(spec->displayName), meta.name);
    const QString sizeText = formatMegabytes(meta.size);
    if (!sizeText.isEmpty()) {
        label += QStringLiteral("（约 %1 MB）").arg(sizeText);
    }
    label += QStringLiteral("…");
    progress.setLabelText(label);
    progress.show();
    QCoreApplication::processEvents(QEventLoop::ExcludeUserInputEvents);

    QString installError;
    const bool installed = RuntimeInstaller::install(
        runtimeId, &installError,
        [&progress](int percent, const QString &stage) {
            progress.setValue(qBound(0, percent, 100));
            if (!stage.isEmpty()) {
                progress.setLabelText(stage);
            }
            QCoreApplication::processEvents(QEventLoop::ExcludeUserInputEvents);
        });
    progress.close();

    if (!installed) {
        if (errorMessage) {
            *errorMessage = QStringLiteral("下载 %1 失败：%2")
                                .arg(QString::fromLatin1(spec->displayName), installError);
        }
        return false;
    }
    if (findRuntimeFile(*spec).isEmpty()) {
        if (errorMessage) {
            *errorMessage = QStringLiteral("安装完成后没有找到 %1 驱动文件：%2")
                                .arg(QString::fromLatin1(spec->displayName),
                                     QString::fromLatin1(spec->fileName));
        }
        return false;
    }
    return true;
#endif
}

QString findManagedClient(const QString &engine, QString *errorMessage)
{
    const EngineSpec *spec = specFor(engine);
    if (!spec) {
        if (errorMessage) {
            *errorMessage = QStringLiteral("未知数据库驱动类型：%1").arg(engine);
        }
        return QString();
    }
    const QString path = findRuntimeFile(*spec);
    if (path.isEmpty() && errorMessage) {
        *errorMessage = QStringLiteral("没有找到 %1 的已安装运行时文件。")
                            .arg(QString::fromLatin1(spec->displayName));
    }
    return path;
}

void queryNativeAsync(const QString &engine,
                      const QJsonObject &params,
                      QObject *context,
                      std::function<void(bool, const QJsonObject &)> done)
{
    const EngineSpec *spec = specFor(engine);
    if (!spec || !spec->native) {
        done(false, makeError(QStringLiteral("DB_NATIVE_UNSUPPORTED"),
                              QStringLiteral("当前连接类型没有原生驱动实现")));
        return;
    }
#if !defined(Q_OS_WIN)
    done(false, makeError(engine.toUpper() + QStringLiteral("_NATIVE_UNSUPPORTED"),
                          QStringLiteral("当前平台暂不支持数据库原生驱动")));
    return;
#else
    if (!context) {
        done(false, makeError(QStringLiteral("DB_NATIVE_NO_CONTEXT"),
                              QStringLiteral("原生查询缺少回调上下文")));
        return;
    }
    const QString helperPath = findRuntimeFile(*spec);
    if (helperPath.isEmpty()) {
        done(false, makeError(engine.toUpper() + QStringLiteral("_NATIVE_NOT_READY"),
                              QStringLiteral("原生驱动运行时尚未安装")));
        return;
    }
    QString loadError;
    const std::shared_ptr<HelperApi> helper = helperFor(*spec, helperPath, &loadError);
    if (!helper) {
        done(false, makeError(engine.toUpper() + QStringLiteral("_NATIVE_LOAD_FAILED"),
                              loadError));
        return;
    }

    const QByteArray requestJson =
        QJsonDocument(params).toJson(QJsonDocument::Compact);
    auto raw = std::make_shared<QByteArray>();
    QThread *thread = QThread::create([helper, requestJson, raw]() {
        const char *reply = helper->query(requestJson.constData());
        if (reply) {
            *raw = QByteArray(reply);
            helper->freeResult(reply);
        }
    });
    if (!thread) {
        done(false, makeError(engine.toUpper() + QStringLiteral("_NATIVE_FAILED"),
                              QStringLiteral("无法启动原生查询线程")));
        return;
    }
    QObject::connect(thread, &QThread::finished, thread, &QObject::deleteLater);
    QObject::connect(thread, &QThread::finished, context,
                     [engine, raw, done]() {
                         finishNativeResult(*raw, engine, done);
                     },
                     Qt::QueuedConnection);
    thread->start();
#endif
}

} // namespace WebPluginDbRuntime
