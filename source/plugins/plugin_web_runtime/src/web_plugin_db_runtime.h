#ifndef WEB_PLUGIN_DB_RUNTIME_H
#define WEB_PLUGIN_DB_RUNTIME_H

#include <QJsonObject>
#include <QString>

#include <functional>

class QObject;

/**
 * 为 DB Query 按需准备原生数据库内核。
 *
 * Windows 上：
 *   mysql    -> runtimes/web_db_mysql/   (libmariadb 原生 helper DLL)
 *   postgres -> runtimes/web_db_postgres/(libpq 原生 helper DLL)
 *   mongo    -> runtimes/web_db_mongosh/ (mongosh 便携包)
 *
 * 三个包都由主程序的 RuntimeInstaller 管理，只在首次真正需要时下载。
 */
namespace WebPluginDbRuntime {

/** Testing/diagnostics hook: XTOOL_DB_FORCE_NATIVE=1 skips system clients. */
bool preferNativeRuntime();

/** Check whether the engine's runtime package is ready; download it on demand. */
bool ensureEngineRuntime(const QString &engine, QString *errorMessage = nullptr);

/**
 * Locate a file in an installed engine runtime. Mongo uses this for mongosh.exe;
 * MySQL/PostgreSQL use it indirectly inside queryNativeAsync() for their helper DLL.
 */
QString findManagedClient(const QString &engine, QString *errorMessage = nullptr);

/**
 * Execute one native query for "mysql" or "postgres" in a worker thread.
 * @p done is invoked once on @p context's thread (unless context is destroyed first).
 */
void queryNativeAsync(const QString &engine,
                      const QJsonObject &params,
                      QObject *context,
                      std::function<void(bool, const QJsonObject &)> done);

} // namespace WebPluginDbRuntime

#endif // WEB_PLUGIN_DB_RUNTIME_H
