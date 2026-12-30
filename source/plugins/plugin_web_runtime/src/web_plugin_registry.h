#ifndef WEB_PLUGIN_REGISTRY_H
#define WEB_PLUGIN_REGISTRY_H

#include "web_plugin_manifest.h"

#include <QHash>
#include <QString>
#include <QVector>

struct WebPluginPackageInfo {
    WebPluginManifest manifest;
    /** Canonical absolute package root (plugins-web/<id>). */
    QString packageRoot;
};

/** Scans the plugins-web directory and caches valid package manifests. */
class WebPluginRegistry
{
public:
    WebPluginRegistry() = default;

    /** Re-scan disk and replace the cache. Invalid packages are skipped. */
    QVector<WebPluginPackageInfo> rescan();

    /** Current cached packages, in id order. */
    QVector<WebPluginPackageInfo> packages() const;
    const WebPluginPackageInfo *find(const QString &id) const;

    /** Convert a parsed manifest into the host PluginMeta used for virtual records. */
    static PluginMeta toMeta(const WebPluginPackageInfo &info);

private:
    QHash<QString, WebPluginPackageInfo> m_packages;
    QStringList m_order;
};

#endif // WEB_PLUGIN_REGISTRY_H
