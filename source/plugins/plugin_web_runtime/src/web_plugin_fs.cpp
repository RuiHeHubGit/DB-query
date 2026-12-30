#include "web_plugin_fs.h"

#include "ixtool_host.h"
#include "settings_util.h"
#include "xtool_data_paths.h"

#include <QComboBox>
#include <QDialog>
#include <QDialogButtonBox>
#include <QDir>
#include <QEventLoop>
#include <QFile>
#include <QFileDialog>
#include <QFileInfo>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLabel>
#include <QMessageBox>
#include <QPushButton>
#include <QSet>
#include <QSettings>
#include <QVBoxLayout>

#include <algorithm>

namespace {

QHash<QString, QVector<WebPluginFs::Grant>> &sessionGrantStore()
{
    static QHash<QString, QVector<WebPluginFs::Grant>> store;
    return store;
}

/** Canonical paths the user already approved for overwrite this session. */
QSet<QString> &overwriteApprovedStore()
{
    static QSet<QString> approved;
    return approved;
}

QString grantsSettingsKey(const QString &pluginId)
{
    return QStringLiteral("webFsGrants/%1").arg(pluginId);
}

QJsonObject grantToJson(const WebPluginFs::Grant &grant)
{
    QJsonObject object;
    object.insert(QStringLiteral("path"), grant.path);
    object.insert(QStringLiteral("mode"), grant.mode);
    object.insert(QStringLiteral("recursive"), grant.recursive);
    object.insert(QStringLiteral("scope"), grant.scope);
    return object;
}

WebPluginFs::Grant grantFromJson(const QJsonObject &object)
{
    WebPluginFs::Grant grant;
    grant.path = QDir::cleanPath(object.value(QStringLiteral("path")).toString());
    grant.mode = object.value(QStringLiteral("mode")).toString(QStringLiteral("r"));
    grant.recursive = object.value(QStringLiteral("recursive")).toBool(true);
    grant.scope = object.value(QStringLiteral("scope")).toString(QStringLiteral("permanent"));
    return grant;
}

bool isDirectChild(const QString &dir, const QString &candidate)
{
    const QString relative = QDir(dir).relativeFilePath(QDir::cleanPath(candidate));
    return !relative.isEmpty() && relative != QLatin1String(".")
           && !relative.startsWith(QStringLiteral("..")) && !relative.contains(QLatin1Char('/'));
}

/** Directory containment via QDir relation (never startsWith). */
bool containsPath(const QString &dir, const QString &candidate)
{
    return WebPluginManifestJson::isPathContained(dir, candidate);
}

/**
 * Native out-of-scope access warning. Returns the chosen scope
 * ("once"/"session"/"permanent") or an empty string when rejected.
 * The reject button is the default and holds initial focus.
 */
QString requestAccessScopeChoice(QWidget *parent, const QString &pluginName,
                                 const QString &path, const QString &mode)
{
    QDialog dialog(parent);
    dialog.setWindowTitle(QObject::tr("文件访问申请"));
    dialog.setModal(true);

    auto *layout = new QVBoxLayout(&dialog);
    layout->setSpacing(10);

    auto *title = new QLabel(QObject::tr("插件「%1」申请访问范围外路径：").arg(pluginName), &dialog);
    title->setWordWrap(true);
    auto *pathLabel = new QLabel(path, &dialog);
    pathLabel->setTextInteractionFlags(Qt::TextSelectableByMouse);
    pathLabel->setWordWrap(true);
    const QString modeText = mode == QLatin1String("rw") ? QObject::tr("读写")
                                                         : QObject::tr("只读");
    auto *modeLabel = new QLabel(QObject::tr("访问模式：%1").arg(modeText), &dialog);
    auto *warning = new QLabel(
        QObject::tr("该路径在插件声明的访问范围之外（范围外访问）。授权前请确认你信任此插件。"),
        &dialog);
    warning->setWordWrap(true);

    auto *scopeRow = new QHBoxLayout();
    scopeRow->addWidget(new QLabel(QObject::tr("授权有效期："), &dialog));
    auto *scope = new QComboBox(&dialog);
    scope->addItem(QObject::tr("仅本次操作"), QStringLiteral("once"));
    scope->addItem(QObject::tr("本次运行内有效"), QStringLiteral("session"));
    scope->addItem(QObject::tr("永久记住"), QStringLiteral("permanent"));
    scopeRow->addWidget(scope, 1);
    scopeRow->addStretch(1);

    auto *buttons = new QDialogButtonBox(&dialog);
    auto *deny = new QPushButton(QObject::tr("拒绝"), &dialog);
    buttons->addButton(deny, QDialogButtonBox::RejectRole);
    buttons->addButton(new QPushButton(QObject::tr("允许"), &dialog),
                       QDialogButtonBox::AcceptRole);
    deny->setDefault(true);
    deny->setFocus();

    QObject::connect(buttons, &QDialogButtonBox::accepted, &dialog, &QDialog::accept);
    QObject::connect(buttons, &QDialogButtonBox::rejected, &dialog, &QDialog::reject);

    layout->addWidget(title);
    layout->addWidget(pathLabel);
    layout->addWidget(modeLabel);
    layout->addWidget(warning);
    layout->addLayout(scopeRow);
    layout->addWidget(buttons);

    return dialog.exec() == QDialog::Accepted ? scope->currentData().toString() : QString();
}

} // namespace

// ---------------------------------------------------------------------------
// Path scope policy
// ---------------------------------------------------------------------------

QString WebPluginFs::canonicalizePath(const QString &path)
{
    // '~/Documents' and the other well-known folders follow the platform
    // standard location (not a literal join onto the home directory).
    const QString expanded = WebPluginManifestJson::expandTildePath(path);
    const QString cleaned = expanded.isEmpty()
                                ? QDir::cleanPath(QDir::fromNativeSeparators(path.trimmed()))
                                : expanded;
    if (cleaned.isEmpty() || !QDir::isAbsolutePath(cleaned)) {
        return {};
    }
    const QString canonical = QFileInfo(cleaned).canonicalFilePath();
    if (!canonical.isEmpty()) {
        return canonical;
    }
    // Path (partly) missing: canonicalise the deepest existing ancestor and
    // append the unresolved remainder verbatim.
    const QStringList segments = cleaned.split(QLatin1Char('/'), Qt::SkipEmptyParts);
    if (segments.isEmpty()) {
        return {};
    }
    // Candidate roots must stay platform-valid: a Win32 drive path ("C:/…")
    // grows no leading "/" (Win32 resolves "/C:/…" against the current drive
    // root, so such candidates never exist), POSIX roots keep "/", and UNC
    // paths keep "//".
    QString root = QStringLiteral("/");
    int skip = 0; // leading segments consumed by the root prefix
#ifdef Q_OS_WIN
    if (segments.size() >= 2 && segments.constFirst().size() == 2
        && segments.constFirst().at(1) == QLatin1Char(':')
        && segments.constFirst().at(0).isLetter()) {
        root = segments.constFirst() + QLatin1Char('/');
        skip = 1;
    } else if (segments.size() >= 2 && cleaned.startsWith(QLatin1String("//"))) {
        root = QStringLiteral("//");
    }
#endif
    QString existing;
    int cut = 0;
    for (int i = segments.size(); i >= skip + 1; --i) {
        const QString candidate =
            root + segments.mid(skip, i - skip).join(QLatin1Char('/'));
        if (QFileInfo::exists(candidate)) {
            existing = QFileInfo(candidate).canonicalFilePath();
            if (existing.isEmpty()) {
                existing = candidate;
            }
            cut = i;
            break;
        }
    }
    if (cut == 0) {
        return {};
    }
    const QString tail = segments.mid(cut).join(QLatin1Char('/'));
    if (tail.isEmpty()) {
        return QDir::cleanPath(existing);
    }
    return QDir::cleanPath(existing + QLatin1Char('/') + tail);
}

bool WebPluginFs::isSensitivePath(const QString &canonicalPath)
{
    if (canonicalPath.isEmpty()) {
        return true;
    }
    QStringList roots = {
        QStringLiteral("/etc"),
        QStringLiteral("/private/etc"),
        QStringLiteral("/usr"),
        QStringLiteral("/bin"),
        QStringLiteral("/sbin"),
        QStringLiteral("/System"),
        QStringLiteral("/Library/Keychains"),
        QStringLiteral("/private/var/root"),
        QStringLiteral("/var/root"),
        QStringLiteral("/private/var/db"),
    };
    const QString home = QDir::homePath();
    roots << home + QStringLiteral("/.ssh")
          << home + QStringLiteral("/.gnupg")
          << home + QStringLiteral("/.aws")
          << home + QStringLiteral("/.config/gcloud")
          << home + QStringLiteral("/Library/Keychains")
          << home + QStringLiteral("/Library/Containers")
          << home + QStringLiteral("/Library/Group Containers")
          << home + QStringLiteral("/Library/Cookies")
          << home + QStringLiteral("/Library/Mail")
          << home + QStringLiteral("/Library/Messages");
#ifdef Q_OS_WIN
    roots << QStringLiteral("C:/Windows")
          << QStringLiteral("C:/Program Files")
          << QStringLiteral("C:/Program Files (x86)");
#endif
    for (const QString &root : roots) {
        if (containsPath(root, canonicalPath)) {
            return true;
        }
    }
    return false;
}

WebPluginFs::Access WebPluginFs::checkAccess(const WebPluginManifest &manifest,
                                             const QString &packageRoot,
                                             const QString &rawPath, bool wantWrite)
{
    Access out;
    QString effectivePath = rawPath;
    const QString trimmedRaw = rawPath.trimmed();
    const QString normalizedRaw = QDir::fromNativeSeparators(trimmedRaw);
    const bool tildePath = normalizedRaw == QLatin1String("~")
                           || normalizedRaw.startsWith(QLatin1String("~/"));
    // Relative paths (including ".") anchor to the plugin-private data sandbox,
    // which is implicitly writable — never to the host process working directory.
    // "../" escapes fall through the containment check below and stay denied.
    // '~' / '~/' (either separator) expand later inside canonicalizePath.
    if (!trimmedRaw.isEmpty() && !tildePath
        && !QDir::isAbsolutePath(QDir::cleanPath(normalizedRaw))) {
        const QString sandbox = xtool::paths::webPluginDataDirectory(manifest.id);
        if (!sandbox.isEmpty()) {
            effectivePath = QDir::cleanPath(sandbox + QLatin1Char('/')
                                            + QDir::fromNativeSeparators(trimmedRaw));
        }
    }
    out.resolvedPath = canonicalizePath(effectivePath);
    if (out.resolvedPath.isEmpty()) {
        return out;
    }
    if (isSensitivePath(out.resolvedPath)) {
        out.decision = Decision::SensitiveDenied;
        return out;
    }

    const QString pluginId = manifest.id;
    const QString dataDir = xtool::paths::webPluginDataDirectory(pluginId);
    if (!dataDir.isEmpty() && containsPath(dataDir, out.resolvedPath)) {
        out.decision = Decision::Allow;
        out.canWrite = true;
        out.source = QStringLiteral("private");
        return out;
    }
    const QString tempDir = xtool::paths::webPluginTempDirectory(pluginId);
    if (!tempDir.isEmpty() && containsPath(tempDir, out.resolvedPath)) {
        out.decision = Decision::Allow;
        out.canWrite = true;
        out.source = QStringLiteral("private");
        return out;
    }

    bool readAllowed = false;
    QString source;
    // Consider a scope layer; returns true when the decision is final.
    auto consider = [&](bool layerWrite, const QString &src) {
        if (!wantWrite) {
            readAllowed = true;
            if (source.isEmpty()) {
                source = src;
            }
            return true;
        }
        if (layerWrite) {
            out.canWrite = true;
            out.decision = Decision::Allow;
            out.source = src;
            return true;
        }
        return false;
    };
    auto layerAllows = [](const QString &rootPath, const QString &mode, bool recursive,
                          const QString &candidate) {
        // 文件选择器授予的是单个文件（recursive=false），必须允许该文件本身。
        if (rootPath == candidate) {
            return true;
        }
        if (!containsPath(rootPath, candidate)) {
            return false;
        }
        return recursive || isDirectChild(rootPath, candidate);
    };

    if (!packageRoot.isEmpty()
        && layerAllows(canonicalizePath(packageRoot), QStringLiteral("r"), true,
                       out.resolvedPath)) {
        // Package root is implicit read-only.
        if (consider(false, QStringLiteral("package"))) {
            out.decision = Decision::Allow;
            out.source = QStringLiteral("package");
            return out;
        }
    }

    for (const WebPluginManifest::FsRoot &root : manifest.fsRoots) {
        const QString rootPath = canonicalizePath(
            WebPluginManifestJson::resolveFsRootPath(root.path));
        if (rootPath.isEmpty()) {
            continue;
        }
        if (!layerAllows(rootPath, root.mode, root.recursive, out.resolvedPath)) {
            continue;
        }
        const bool rw = root.mode == QLatin1String("rw");
        if (consider(rw, QStringLiteral("root"))) {
            if (out.decision != Decision::Allow) {
                out.decision = Decision::Allow;
                out.source = QStringLiteral("root");
            }
            return out;
        }
        // r-only root with write requested: runtime grants may still allow.
    }

    QVector<Grant> grants = sessionGrants(pluginId);
    const QVector<Grant> permanent = loadPermanentGrants(pluginId);
    for (const Grant &grant : permanent) {
        grants.append(grant);
    }
    for (const Grant &grant : grants) {
        const bool rw = grant.mode == QLatin1String("rw");
        if (!layerAllows(grant.path, grant.mode, grant.recursive, out.resolvedPath)) {
            continue;
        }
        if (consider(rw, grant.scope)) {
            if (out.decision != Decision::Allow) {
                out.decision = Decision::Allow;
                out.source = grant.scope;
            }
            return out;
        }
    }

    if (readAllowed) {
        out.decision = Decision::Allow;
        out.source = source;
    }
    return out;
}

// ---------------------------------------------------------------------------
// Grant storage
// ---------------------------------------------------------------------------

QVector<WebPluginFs::Grant> WebPluginFs::loadPermanentGrants(const QString &pluginId)
{
    QSettings settings = SettingsUtil::makeSettings();
    const QJsonDocument doc = QJsonDocument::fromJson(
        settings.value(grantsSettingsKey(pluginId)).toString().toUtf8());
    QVector<Grant> grants;
    if (!doc.isArray()) {
        return grants;
    }
    for (const QJsonValue &value : doc.array()) {
        const Grant grant = grantFromJson(value.toObject());
        if (!grant.path.isEmpty()) {
            grants.append(grant);
        }
    }
    return grants;
}

void WebPluginFs::savePermanentGrants(const QString &pluginId, const QVector<Grant> &grants)
{
    QJsonArray array;
    for (const Grant &grant : grants) {
        if (grant.scope == QLatin1String("permanent") && !grant.path.isEmpty()) {
            array.append(grantToJson(grant));
        }
    }
    QSettings settings = SettingsUtil::makeSettings();
    settings.setValue(grantsSettingsKey(pluginId),
                      QString::fromUtf8(QJsonDocument(array).toJson(QJsonDocument::Compact)));
    settings.sync();
}

QVector<WebPluginFs::Grant> WebPluginFs::sessionGrants(const QString &pluginId)
{
    return sessionGrantStore().value(pluginId);
}

void WebPluginFs::addSessionGrant(const QString &pluginId, const Grant &grant)
{
    if (grant.path.isEmpty() || grant.scope == QLatin1String("permanent")) {
        return;
    }
    auto &grants = sessionGrantStore()[pluginId];
    for (const Grant &existing : grants) {
        if (existing.path == grant.path && existing.mode == grant.mode) {
            return;
        }
    }
    grants.append(grant);
}

bool WebPluginFs::removeGrant(const QString &pluginId, const QString &canonicalPath)
{
    bool removed = false;
    auto &session = sessionGrantStore()[pluginId];
    for (int i = session.size() - 1; i >= 0; --i) {
        if (session[i].path == canonicalPath) {
            session.removeAt(i);
            removed = true;
        }
    }
    QVector<Grant> permanent = loadPermanentGrants(pluginId);
    const int before = permanent.size();
    permanent.erase(std::remove_if(permanent.begin(), permanent.end(),
                                   [&canonicalPath](const Grant &g) {
                                       return g.path == canonicalPath;
                                   }),
                    permanent.end());
    if (permanent.size() != before) {
        savePermanentGrants(pluginId, permanent);
        removed = true;
    }
    return removed;
}

void WebPluginFs::consumeOnceGrant(const QString &pluginId, const QString &canonicalPath)
{
    auto &session = sessionGrantStore()[pluginId];
    session.erase(std::remove_if(session.begin(), session.end(),
                                 [&canonicalPath](const Grant &g) {
                                     return g.scope == QLatin1String("once")
                                            && g.path == canonicalPath;
                                 }),
                  session.end());
}

void WebPluginFs::clearSessionGrants(const QString &pluginId)
{
    sessionGrantStore().remove(pluginId);
}

// ---------------------------------------------------------------------------
// Bridge handlers
// ---------------------------------------------------------------------------

WebPluginFs::WebPluginFs(const WebPluginManifest &manifest, const QString &packageRoot,
                         IXToolHost *host, XToolWebBridge *bridge, QObject *parent)
    : QObject(parent)
    , m_manifest(manifest)
    , m_packageRoot(packageRoot)
    , m_host(host)
    , m_bridge(bridge)
{
    registerHandlers();
}

QWidget *WebPluginFs::dialogParent() const
{
    if (auto *widget = qobject_cast<QWidget *>(parent())) {
        return widget->window();
    }
    return nullptr;
}

void WebPluginFs::registerHandlers()
{
    using ReplyFn = XToolWebBridge::ReplyFn;

    auto failWith = [](const ReplyFn &reply, const QString &code, const QString &message,
                       const QString &permission = QString()) {
        QJsonObject payload;
        payload.insert(QStringLiteral("code"), code);
        payload.insert(QStringLiteral("message"), message);
        if (!permission.isEmpty()) {
            payload.insert(QStringLiteral("permission"), permission);
        }
        reply(false, payload);
    };

    auto requirePermission = [this, failWith](const ReplyFn &reply) -> bool {
        if (m_manifest.hasPermission(QStringLiteral("filesystem"))) {
            return true;
        }
        failWith(reply, QStringLiteral("FS_PERMISSION_REQUIRED"),
                 QStringLiteral("此 API 需要在 plugin.json 中声明 \"filesystem\" 权限"),
                 QStringLiteral("filesystem"));
        return false;
    };

    // Resolve params.path through the scope policy; replies and returns false
    // on any failure. `wantWrite` selects rw layers.
    auto resolve = [this, failWith](const QJsonObject &params, bool wantWrite,
                                    const ReplyFn &reply, Access *out) -> bool {
        const QString raw = params.value(QStringLiteral("path")).toString();
        if (raw.trimmed().isEmpty()) {
            failWith(reply, QStringLiteral("FS_BAD_PARAMS"),
                     QStringLiteral("path is required"));
            return false;
        }
        *out = checkAccess(m_manifest, m_packageRoot, raw, wantWrite);
        if (out->decision == Decision::SensitiveDenied) {
            failWith(reply, QStringLiteral("FS_SENSITIVE_DENIED"),
                     QStringLiteral("路径位于系统敏感目录，不允许插件访问"));
            return false;
        }
        if (out->decision == Decision::OutOfScope) {
            failWith(reply, QStringLiteral("FS_OUT_OF_SCOPE"),
                     QStringLiteral("路径在授权范围之外，可调用 fs.requestAccess 申请"));
            return false;
        }
        return true;
    };

    auto *self = this;

    // ---------- fs.readFile ----------
    m_bridge->registerHandler(
        QStringLiteral("fs.readFile"),
        [self, requirePermission, resolve, failWith](const QJsonObject &params,
                                                     const ReplyFn &reply) {
            if (!requirePermission(reply)) {
                return;
            }
            Access access;
            if (!resolve(params, false, reply, &access)) {
                return;
            }
            QFile file(access.resolvedPath);
            if (!file.open(QIODevice::ReadOnly)) {
                failWith(reply, QStringLiteral("FS_IO_FAILED"),
                         QStringLiteral("cannot open %1").arg(access.resolvedPath));
                return;
            }
            // Optional byte range for large binary files: a multi-MB base64
            // reply over QWebChannel gets truncated, so callers read in chunks
            // (offset/length are raw file bytes, before base64 encoding).
            const qlonglong offset = qlonglong(params.value(QStringLiteral("offset")).toDouble(0));
            const qlonglong length = qlonglong(params.value(QStringLiteral("length")).toDouble(-1));
            if (offset > 0) {
                file.seek(offset);
            }
            const QByteArray data = length >= 0 ? file.read(qint64(length)) : file.readAll();
            consumeOnceGrant(self->m_manifest.id, access.resolvedPath);
            QJsonObject payload;
            if (params.value(QStringLiteral("encoding")).toString()
                == QLatin1String("base64")) {
                payload.insert(QStringLiteral("encoding"), QStringLiteral("base64"));
                payload.insert(QStringLiteral("base64"),
                               QString::fromLatin1(data.toBase64()));
            } else {
                payload.insert(QStringLiteral("encoding"), QStringLiteral("utf8"));
                payload.insert(QStringLiteral("content"), QString::fromUtf8(data));
            }
            reply(true, payload);
        });

    // ---------- fs.writeFile ----------
    m_bridge->registerHandler(
        QStringLiteral("fs.writeFile"),
        [self, requirePermission, resolve, failWith](const QJsonObject &params,
                                                     const ReplyFn &reply) {
            if (!requirePermission(reply)) {
                return;
            }
            Access access;
            if (!resolve(params, true, reply, &access)) {
                return;
            }
            // Dangerous write: overwriting an existing file asks for a second
            // confirmation (once per path per session).
            if (QFileInfo(access.resolvedPath).isFile()
                && !overwriteApprovedStore().contains(access.resolvedPath)) {
                QMessageBox box(self->dialogParent());
                box.setWindowTitle(QObject::tr("覆盖文件确认"));
                box.setIcon(QMessageBox::Warning);
                box.setText(QObject::tr("插件「%1」要覆盖已存在的文件：")
                                .arg(self->m_manifest.name));
                box.setInformativeText(access.resolvedPath);
                box.addButton(QObject::tr("覆盖"), QMessageBox::DestructiveRole);
                auto *cancel = box.addButton(QMessageBox::Cancel);
                cancel->setDefault(true);
                cancel->setFocus();
                box.setWindowModality(Qt::ApplicationModal);
                box.exec();
                if (box.clickedButton() == cancel) {
                    failWith(reply, QStringLiteral("FS_OVERWRITE_CANCELLED"),
                             QStringLiteral("用户取消了覆盖写入"));
                    return;
                }
                overwriteApprovedStore().insert(access.resolvedPath);
            }
            QByteArray data;
            if (params.value(QStringLiteral("encoding")).toString() == QLatin1String("base64")) {
                data = QByteArray::fromBase64(
                    params.value(QStringLiteral("data")).toString().toLatin1());
            } else {
                data = params.value(QStringLiteral("data")).toString().toUtf8();
            }
            // Create missing parent directories (first save into a declared
            // fs root that has never been used). The resolved path already
            // passed every scope layer above, so only ancestors inside the
            // authorized layer can be created.
            if (!QDir().mkpath(QFileInfo(access.resolvedPath).absolutePath())) {
                failWith(reply, QStringLiteral("FS_IO_FAILED"),
                         QStringLiteral("cannot create parent directory of %1")
                             .arg(access.resolvedPath));
                return;
            }
            QFile file(access.resolvedPath);
            QIODevice::OpenMode mode = QIODevice::WriteOnly;
            if (params.value(QStringLiteral("append")).toBool(false)) {
                mode |= QIODevice::Append;
            } else {
                mode |= QIODevice::Truncate;
            }
            if (!file.open(mode) || file.write(data) != data.size()) {
                failWith(reply, QStringLiteral("FS_IO_FAILED"),
                         QStringLiteral("cannot write %1").arg(access.resolvedPath));
                return;
            }
            consumeOnceGrant(self->m_manifest.id, access.resolvedPath);
            reply(true, QJsonObject());
        });

    // ---------- fs.stat ----------
    m_bridge->registerHandler(
        QStringLiteral("fs.stat"),
        [self, requirePermission, resolve](const QJsonObject &params, const ReplyFn &reply) {
            if (!requirePermission(reply)) {
                return;
            }
            Access access;
            if (!resolve(params, false, reply, &access)) {
                return;
            }
            const QFileInfo info(access.resolvedPath);
            consumeOnceGrant(self->m_manifest.id, access.resolvedPath);
            QJsonObject payload;
            payload.insert(QStringLiteral("exists"), info.exists());
            payload.insert(QStringLiteral("isDir"), info.isDir());
            payload.insert(QStringLiteral("isFile"), info.isFile());
            payload.insert(QStringLiteral("size"), static_cast<double>(info.size()));
            payload.insert(QStringLiteral("mtimeMs"),
                           static_cast<double>(info.lastModified().toMSecsSinceEpoch()));
            reply(true, payload);
        });

    // ---------- fs.list ----------
    m_bridge->registerHandler(
        QStringLiteral("fs.list"),
        [self, requirePermission, resolve, failWith](const QJsonObject &params,
                                                     const ReplyFn &reply) {
            if (!requirePermission(reply)) {
                return;
            }
            Access access;
            if (!resolve(params, false, reply, &access)) {
                return;
            }
            QFileInfo info(access.resolvedPath);
            if (!info.isDir()) {
                failWith(reply, QStringLiteral("FS_BAD_PARAMS"),
                         QStringLiteral("not a directory: %1").arg(access.resolvedPath));
                return;
            }
            QJsonArray entries;
            const QFileInfoList children =
                QDir(access.resolvedPath)
                    .entryInfoList(QDir::AllEntries | QDir::NoDotAndDotDot,
                                   QDir::Name | QDir::DirsFirst);
            for (const QFileInfo &child : children) {
                QJsonObject entry;
                entry.insert(QStringLiteral("name"), child.fileName());
                entry.insert(QStringLiteral("path"), child.absoluteFilePath());
                entry.insert(QStringLiteral("isDir"), child.isDir());
                entry.insert(QStringLiteral("size"), static_cast<double>(child.size()));
                entries.append(entry);
            }
            consumeOnceGrant(self->m_manifest.id, access.resolvedPath);
            QJsonObject payload;
            payload.insert(QStringLiteral("entries"), entries);
            reply(true, payload);
        });

    // ---------- fs.mkdir ----------
    m_bridge->registerHandler(
        QStringLiteral("fs.mkdir"),
        [this, requirePermission, resolve, failWith](const QJsonObject &params,
                                                     const ReplyFn &reply) {
            if (!requirePermission(reply)) {
                return;
            }
            Access access;
            if (!resolve(params, true, reply, &access)) {
                return;
            }
            if (!QDir().mkpath(access.resolvedPath)) {
                failWith(reply, QStringLiteral("FS_IO_FAILED"),
                         QStringLiteral("cannot create %1").arg(access.resolvedPath));
                return;
            }
            reply(true, QJsonObject());
        });

    // ---------- fs.remove ----------
    m_bridge->registerHandler(
        QStringLiteral("fs.remove"),
        [self, requirePermission, resolve, failWith](const QJsonObject &params,
                                                     const ReplyFn &reply) {
            if (!requirePermission(reply)) {
                return;
            }
            Access access;
            if (!resolve(params, true, reply, &access)) {
                return;
            }
            QFileInfo info(access.resolvedPath);
            bool ok = false;
            if (info.isDir()) {
                if (params.value(QStringLiteral("recursive")).toBool(false)) {
                    ok = QDir(access.resolvedPath).removeRecursively();
                } else {
                    ok = QDir(access.resolvedPath).rmdir(access.resolvedPath);
                }
            } else {
                ok = QFile::remove(access.resolvedPath);
            }
            if (!ok) {
                failWith(reply, QStringLiteral("FS_IO_FAILED"),
                         QStringLiteral("cannot remove %1").arg(access.resolvedPath));
                return;
            }
            consumeOnceGrant(self->m_manifest.id, access.resolvedPath);
            reply(true, QJsonObject());
        });

    // ---------- fs.requestAccess ----------
    m_bridge->registerHandler(
        QStringLiteral("fs.requestAccess"),
        [self, requirePermission, failWith](const QJsonObject &params, const ReplyFn &reply) {
            if (!requirePermission(reply)) {
                return;
            }
            const QString raw = params.value(QStringLiteral("path")).toString();
            const QString mode = params.value(QStringLiteral("mode")).toString(
                                     QStringLiteral("r")) == QLatin1String("rw")
                                     ? QStringLiteral("rw")
                                     : QStringLiteral("r");
            const QString canonical = canonicalizePath(raw);
            if (canonical.isEmpty()) {
                failWith(reply, QStringLiteral("FS_BAD_PARAMS"),
                         QStringLiteral("path is required"));
                return;
            }
            if (isSensitivePath(canonical)) {
                failWith(reply, QStringLiteral("FS_SENSITIVE_DENIED"),
                         QStringLiteral("路径位于系统敏感目录，不允许插件访问"));
                return;
            }
            const QString pluginId = self->m_manifest.id;
            const Access existing =
                checkAccess(self->m_manifest, self->m_packageRoot, canonical,
                            mode == QLatin1String("rw"));
            if (existing.decision == Decision::Allow) {
                QJsonObject payload;
                payload.insert(QStringLiteral("granted"), true);
                payload.insert(QStringLiteral("path"), canonical);
                payload.insert(QStringLiteral("mode"), mode);
                payload.insert(QStringLiteral("scope"), existing.source);
                reply(true, payload);
                return;
            }
            const QString scope = requestAccessScopeChoice(
                self->dialogParent(), self->m_manifest.name, canonical, mode);
            if (scope.isEmpty()) {
                failWith(reply, QStringLiteral("FS_ACCESS_DENIED"),
                         QStringLiteral("用户拒绝授权访问 %1").arg(canonical));
                return;
            }
            Grant grant;
            grant.path = canonical;
            grant.mode = mode;
            grant.recursive = true;
            grant.scope = scope;
            if (scope == QLatin1String("permanent")) {
                QVector<Grant> permanent = loadPermanentGrants(pluginId);
                permanent.append(grant);
                savePermanentGrants(pluginId, permanent);
            } else {
                addSessionGrant(pluginId, grant);
            }
            QJsonObject payload;
            payload.insert(QStringLiteral("granted"), true);
            payload.insert(QStringLiteral("path"), canonical);
            payload.insert(QStringLiteral("mode"), mode);
            payload.insert(QStringLiteral("scope"), scope);
            reply(true, payload);
        });

    // ---------- fs.pickFile / fs.pickDirectory ----------
    auto pickHandler = [self, requirePermission, failWith](bool directory) {
        return [self, requirePermission, failWith, directory](const QJsonObject &params,
                                                              const ReplyFn &reply) {
            if (!requirePermission(reply)) {
                return;
            }
            QString selected;
            if (directory) {
                selected = QFileDialog::getExistingDirectory(
                    self->dialogParent(),
                    params.value(QStringLiteral("title")).toString(QString()));
            } else {
                selected = QFileDialog::getOpenFileName(
                    self->dialogParent(),
                    params.value(QStringLiteral("title")).toString(QString()));
            }
            QJsonObject payload;
            if (selected.isEmpty()) {
                payload.insert(QStringLiteral("path"), QString());
                reply(true, payload);
                return;
            }
            const QString canonical = canonicalizePath(selected);
            Grant grant;
            grant.path = canonical;
            grant.mode = QStringLiteral("rw");
            grant.recursive = directory;
            grant.scope = params.value(QStringLiteral("persist")).toString(
                QStringLiteral("session"));
            if (grant.scope != QLatin1String("once")
                && grant.scope != QLatin1String("session")
                && grant.scope != QLatin1String("permanent")) {
                grant.scope = QStringLiteral("session");
            }
            if (grant.scope == QLatin1String("permanent")) {
                QVector<Grant> permanent = loadPermanentGrants(self->m_manifest.id);
                permanent.append(grant);
                savePermanentGrants(self->m_manifest.id, permanent);
            } else {
                addSessionGrant(self->m_manifest.id, grant);
            }
            payload.insert(QStringLiteral("path"), canonical);
            payload.insert(QStringLiteral("scope"), grant.scope);
            reply(true, payload);
        };
    };
    m_bridge->registerHandler(QStringLiteral("fs.pickFile"), pickHandler(false));
    m_bridge->registerHandler(QStringLiteral("fs.pickDirectory"), pickHandler(true));

    // ---------- fs.listGrants / fs.relinquish ----------
    m_bridge->registerHandler(
        QStringLiteral("fs.listGrants"),
        [self](const QJsonObject &, const ReplyFn &reply) {
            QJsonArray grants;
            const QString pluginId = self->m_manifest.id;
            for (const Grant &grant : sessionGrants(pluginId)) {
                grants.append(grantToJson(grant));
            }
            for (const Grant &grant : loadPermanentGrants(pluginId)) {
                grants.append(grantToJson(grant));
            }
            QJsonObject payload;
            payload.insert(QStringLiteral("grants"), grants);
            reply(true, payload);
        });
    m_bridge->registerHandler(
        QStringLiteral("fs.relinquish"),
        [self, failWith](const QJsonObject &params, const ReplyFn &reply) {
            const QString canonical = canonicalizePath(
                params.value(QStringLiteral("path")).toString());
            if (canonical.isEmpty()) {
                failWith(reply, QStringLiteral("FS_BAD_PARAMS"),
                         QStringLiteral("path is required"));
                return;
            }
            QJsonObject payload;
            payload.insert(QStringLiteral("removed"),
                           removeGrant(self->m_manifest.id, canonical));
            reply(true, payload);
        });
}
