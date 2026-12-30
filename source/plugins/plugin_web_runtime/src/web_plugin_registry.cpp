#include "web_plugin_registry.h"

#include "xtool_data_paths.h"

#include <QDebug>
#include <QDir>
#include <QFileInfo>
#include <QKeySequence>

QVector<WebPluginPackageInfo> WebPluginRegistry::rescan()
{
    m_packages.clear();
    m_order.clear();

    const QString root = xtool::paths::webPluginsDirectory();
    QDir rootDir(root);
    if (!rootDir.exists()) {
        return {};
    }

    const QStringList entries =
        rootDir.entryList(QDir::Dirs | QDir::NoDotAndDotDot | QDir::Readable, QDir::Name);
    for (const QString &id : entries) {
        const QString packageRoot = QDir(root).filePath(id);
        if (!QFileInfo::exists(packageRoot + QStringLiteral("/plugin.json"))) {
            continue;
        }

        WebPluginManifest manifest;
        QString error;
        if (!WebPluginManifestJson::loadFromPackage(packageRoot, &manifest, &error)) {
            qWarning() << "Ignoring invalid web plugin package" << packageRoot << ":" << error;
            continue;
        }

        WebPluginPackageInfo info;
        info.manifest = std::move(manifest);
        info.packageRoot = QFileInfo(packageRoot).canonicalFilePath();

        if (info.manifest.id != id) {
            qWarning() << "Ignoring web plugin: directory name" << id
                       << "does not match plugin.json id" << info.manifest.id;
            continue;
        }

        m_order.append(id);
        m_packages.insert(id, std::move(info));
    }

    return packages();
}

QVector<WebPluginPackageInfo> WebPluginRegistry::packages() const
{
    QVector<WebPluginPackageInfo> result;
    result.reserve(m_order.size());
    for (const QString &id : m_order) {
        const auto it = m_packages.constFind(id);
        if (it != m_packages.constEnd()) {
            result.append(it.value());
        }
    }
    return result;
}

const WebPluginPackageInfo *WebPluginRegistry::find(const QString &id) const
{
    const auto it = m_packages.constFind(id);
    return it == m_packages.constEnd() ? nullptr : &it.value();
}

PluginMeta WebPluginRegistry::toMeta(const WebPluginPackageInfo &info)
{
    const WebPluginManifest &m = info.manifest;

    PluginMeta meta;
    meta.id = m.id;
    meta.name = m.name;
    meta.version = m.version;
    meta.minHostVersion = m.minHostVersion;
    meta.permissions = m.permissions;
    meta.builtIn = false;
    meta.marketplaceOnly = false;
    // Web panels need the optional WebEngine runtime; scanning/import never does.
    meta.optionalDepRuntimes = {QStringLiteral("runtime_webengine")};

    if (m.hasFeature(QStringLiteral("hotkey")) && !m.hotkeySequence.isEmpty()) {
        meta.supportsGlobalHotkey = true;
        meta.hotkeyActionName = m.hotkeyActionName.isEmpty() ? m.id : m.hotkeyActionName;
        meta.defaultHotkey = QKeySequence(m.hotkeySequence);
        meta.defaultHotkeyEnabled = m.hotkeyDefaultEnabled;
    }

    if (!m.icon.isEmpty()) {
        meta.icon = QDir(info.packageRoot).filePath(m.icon);
    }
    return meta;
}
