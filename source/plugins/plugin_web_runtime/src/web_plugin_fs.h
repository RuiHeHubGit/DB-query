#ifndef WEB_PLUGIN_FS_H
#define WEB_PLUGIN_FS_H

#include "web_plugin_bridge.h"
#include "web_plugin_manifest.h"

#include <QObject>
#include <QString>
#include <QVector>

class IXToolHost;

/**
 * Filesystem bridge for web plugins: path-scope policy (PDP) plus fs.* bridge
 * handlers.
 *
 * Scope layers, in evaluation order:
 *   1. sensitive system locations — always denied, never prompts;
 *   2. plugin-private data/temp dirs — implicit rw;
 *   3. package root — implicit read-only;
 *   4. manifest fs.roots[] — mode "r"/"rw", recursive or direct-children;
 *   5. runtime grants — picker results and approved requestAccess calls
 *      (scope once/session/permanent; permanent persisted per plugin).
 *
 * All decisions run on canonical paths (symlinks resolved through the nearest
 * existing ancestor) with directory containment (never startsWith).
 */
class WebPluginFs : public QObject
{
    Q_OBJECT

public:
    struct Grant {
        QString path;      // canonical absolute path
        QString mode;      // "r" or "rw"
        bool recursive = true;
        QString scope;     // "once" | "session" | "permanent"
    };

    enum class Decision { Allow, OutOfScope, SensitiveDenied };

    struct Access {
        Decision decision = Decision::OutOfScope;
        QString resolvedPath;  // canonical absolute path
        bool canWrite = false;
        /** "private" | "package" | "root" | "once" | "session" | "permanent" */
        QString source;
    };

    WebPluginFs(const WebPluginManifest &manifest, const QString &packageRoot,
                IXToolHost *host, XToolWebBridge *bridge, QObject *parent = nullptr);

    /** Drop in-memory session/once grants (plugin disabled/uninstalled). */
    static void clearSessionGrants(const QString &pluginId);

    // ---- path scope policy (exposed for tests) ----

    /**
     * Expand '~' (known folders via the platform standard location), then
     * cleanPath. An unresolved tail is appended to the nearest existing
     * canonical ancestor.
     */
    static QString canonicalizePath(const QString &path);

    /** True when the canonical path is a host-declared sensitive system location. */
    static bool isSensitivePath(const QString &canonicalPath);

    /** Evaluate raw user-supplied path against all scope layers. */
    static Access checkAccess(const WebPluginManifest &manifest, const QString &packageRoot,
                              const QString &rawPath, bool wantWrite);

    /** Persisted (permanent) grants for a plugin. */
    static QVector<Grant> loadPermanentGrants(const QString &pluginId);
    static void savePermanentGrants(const QString &pluginId, const QVector<Grant> &grants);

    /** session/once grants held for the current app run. */
    static QVector<Grant> sessionGrants(const QString &pluginId);
    static void addSessionGrant(const QString &pluginId, const Grant &grant);
    /** Remove one grant (any scope) whose canonical path matches; true when removed. */
    static bool removeGrant(const QString &pluginId, const QString &canonicalPath);
    /** Remove a matching once-grant after it has been used. */
    static void consumeOnceGrant(const QString &pluginId, const QString &canonicalPath);

private:
    void registerHandlers();

    /** Top-level widget used as parent for native dialogs (picker/warnings). */
    QWidget *dialogParent() const;

    WebPluginManifest m_manifest;
    QString m_packageRoot;
    IXToolHost *m_host = nullptr;
    XToolWebBridge *m_bridge = nullptr;
};

#endif // WEB_PLUGIN_FS_H
