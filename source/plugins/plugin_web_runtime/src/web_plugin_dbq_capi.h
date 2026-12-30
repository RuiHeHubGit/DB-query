#ifndef WEB_PLUGIN_DBQ_CAPI_H
#define WEB_PLUGIN_DBQ_CAPI_H

/**
 * Headless database C ABI for db-query.exe --mcp-stdio.
 *
 * Exposes the existing native database bridges (mysql/postgres/sqlite/redis/
 * mongo) without any WebView or JavaScript runtime. Call on the Qt GUI thread:
 * the underlying query tasks use QProcess/QThread and need a live event loop.
 *
 * Buffer protocol: pass (nullptr, 0) to query the required size; a negative
 * return value is -requiredSize (including the terminating NUL). A non-negative
 * return value is the number of UTF-8 bytes written (excluding NUL).
 */
#if defined(_WIN32) && defined(XTOOL_BUILDING_PLUGIN)
#define XTOOL_DBQ_API extern "C" __declspec(dllexport)
#else
#define XTOOL_DBQ_API extern "C"
#endif

/** method: "mysql.query" / "postgres.query" / "sqlite.query" /
 *  "redis.command" / "mongo.command". paramsJson: JSON object.
 *  Returns {"ok": bool, "payload": {...}} (or {"ok":false,"error":...} on timeout).
 */
XTOOL_DBQ_API int xtool_dbq_invoke(const char *method, const char *paramsJson,
                                   char *buf, int cap, int timeoutMs);

#endif // WEB_PLUGIN_DBQ_CAPI_H
