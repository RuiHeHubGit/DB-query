#ifndef DBQ_MCP_SQL_H
#define DBQ_MCP_SQL_H

#include <QString>
#include <QStringList>

namespace dbq {

/** Split SQL on top-level semicolons, skipping quoted literals and comments. */
QStringList splitSqlStatements(const QString &sql);

/** First keyword after stripping comments and literals (uppercase). */
QString firstKeyword(const QString &sql);

/** "read" | "dml" | "ddl" | "other". */
QString classifyStatement(const QString &sql);

/** True when every statement in sql is classified as "read". */
bool isReadOnlySql(const QString &sql);

/** Elasticsearch Dev Tools POST endpoints that are read-only. */
bool isReadOnlyEsRequest(const QString &method, const QString &path);

/** Strip comments and replace string/identifier literals with spaces. */
QString stripSqlLiterals(const QString &sql);

} // namespace dbq

#endif // DBQ_MCP_SQL_H
