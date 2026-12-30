#include "dbq_mcp_sql.h"

#include <QRegularExpression>

namespace dbq {
namespace {

const QStringList kReadKeywords{
    QStringLiteral("SELECT"), QStringLiteral("SHOW"), QStringLiteral("DESCRIBE"),
    QStringLiteral("DESC"), QStringLiteral("EXPLAIN"), QStringLiteral("WITH"),
    QStringLiteral("VALUES"), QStringLiteral("TABLE"), QStringLiteral("USE")
};
const QStringList kDmlKeywords{
    QStringLiteral("INSERT"), QStringLiteral("UPDATE"),
    QStringLiteral("DELETE"), QStringLiteral("REPLACE")
};
const QStringList kDdlKeywords{
    QStringLiteral("CREATE"), QStringLiteral("ALTER"), QStringLiteral("DROP"),
    QStringLiteral("TRUNCATE"), QStringLiteral("RENAME"), QStringLiteral("GRANT"),
    QStringLiteral("REVOKE"), QStringLiteral("SET"), QStringLiteral("CALL")
};

const QRegularExpression kWildcardWrite(
    QStringLiteral("\\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|TRUNCATE|RENAME|GRANT|REVOKE)\\b"),
    QRegularExpression::CaseInsensitiveOption);
const QRegularExpression kDmlWrite(
    QStringLiteral("\\b(INSERT|UPDATE|DELETE|REPLACE)\\b"),
    QRegularExpression::CaseInsensitiveOption);
const QRegularExpression kEsReadOnlyPath(
    QStringLiteral("(?:^|/)_(?:search|count|mget|msearch|validate/query|field_caps|terms_enum)(?:/|$)"),
    QRegularExpression::CaseInsensitiveOption);

} // namespace

QString stripSqlLiterals(const QString &sql)
{
    QString out;
    out.reserve(sql.size());
    const int n = sql.size();
    QChar quote;
    int i = 0;
    while (i < n) {
        const QChar ch = sql.at(i);
        const QChar next = i + 1 < n ? sql.at(i + 1) : QChar();
        if (!quote.isNull()) {
            if (ch == QLatin1Char('\\') && quote != QLatin1Char('"')) {
                out.append(QLatin1Char(' '));
                out.append(QLatin1Char(' '));
                i += 2;
                continue;
            }
            if (ch == quote) {
                if (next == quote) {
                    out.append(QLatin1Char(' '));
                    out.append(QLatin1Char(' '));
                    i += 2;
                    continue;
                }
                quote = QChar();
            }
            out.append(QLatin1Char(' '));
            ++i;
            continue;
        }
        if (ch == QLatin1Char('\'') || ch == QLatin1Char('"') || ch == QLatin1Char('`')) {
            quote = ch;
            out.append(QLatin1Char(' '));
            ++i;
            continue;
        }
        if (ch == QLatin1Char('-') && next == QLatin1Char('-')) {
            i += 2;
            while (i < n && sql.at(i) != QLatin1Char('\n')) {
                out.append(QLatin1Char(' '));
                ++i;
            }
            continue;
        }
        if (ch == QLatin1Char('#')) {
            while (i < n && sql.at(i) != QLatin1Char('\n')) {
                out.append(QLatin1Char(' '));
                ++i;
            }
            continue;
        }
        if (ch == QLatin1Char('/') && next == QLatin1Char('*')) {
            out.append(QLatin1Char(' '));
            out.append(QLatin1Char(' '));
            i += 2;
            while (i < n && !(sql.at(i) == QLatin1Char('*')
                              && i + 1 < n && sql.at(i + 1) == QLatin1Char('/'))) {
                out.append(QLatin1Char(' '));
                ++i;
            }
            if (i < n) {
                out.append(QLatin1Char(' '));
                out.append(QLatin1Char(' '));
                i += 2;
            }
            continue;
        }
        out.append(ch);
        ++i;
    }
    return out;
}

QStringList splitSqlStatements(const QString &sql)
{
    QStringList out;
    const int n = sql.size();
    int start = 0;
    QChar quote;
    int i = 0;
    while (i < n) {
        const QChar ch = sql.at(i);
        const QChar next = i + 1 < n ? sql.at(i + 1) : QChar();
        if (!quote.isNull()) {
            if (ch == QLatin1Char('\\') && quote != QLatin1Char('"')) {
                i += 2;
                continue;
            }
            if (ch == quote) {
                if (next == quote) {
                    i += 2;
                    continue;
                }
                quote = QChar();
            }
            ++i;
            continue;
        }
        if (ch == QLatin1Char('\'') || ch == QLatin1Char('"') || ch == QLatin1Char('`')) {
            quote = ch;
            ++i;
            continue;
        }
        if (ch == QLatin1Char('-') && next == QLatin1Char('-')) {
            i += 2;
            while (i < n && sql.at(i) != QLatin1Char('\n')) {
                ++i;
            }
            continue;
        }
        if (ch == QLatin1Char('#')) {
            while (i < n && sql.at(i) != QLatin1Char('\n')) {
                ++i;
            }
            continue;
        }
        if (ch == QLatin1Char('/') && next == QLatin1Char('*')) {
            i += 2;
            while (i < n && !(sql.at(i) == QLatin1Char('*')
                              && i + 1 < n && sql.at(i + 1) == QLatin1Char('/'))) {
                ++i;
            }
            i = qMin(n, i + 2);
            continue;
        }
        if (ch == QLatin1Char(';')) {
            const QString part = sql.mid(start, i - start).trimmed();
            if (!part.isEmpty()) {
                out.append(part);
            }
            start = i + 1;
        }
        ++i;
    }
    const QString tail = sql.mid(start).trimmed();
    if (!tail.isEmpty()) {
        out.append(tail);
    }
    return out;
}

QString firstKeyword(const QString &sql)
{
    const QString clean = stripSqlLiterals(sql).trimmed();
    const QRegularExpression re(QStringLiteral("^([A-Za-z]+)"));
    const QRegularExpressionMatch m = re.match(clean);
    return m.hasMatch() ? m.captured(1).toUpper() : QString();
}

QString classifyStatement(const QString &sql)
{
    const QString first = firstKeyword(sql);
    if (first.isEmpty()) {
        return QStringLiteral("other");
    }
    if (kDmlKeywords.contains(first)) {
        return QStringLiteral("dml");
    }
    if (kDdlKeywords.contains(first)) {
        return QStringLiteral("ddl");
    }
    if (kReadKeywords.contains(first)) {
        if (first == QLatin1String("WITH")) {
            const QString clean = stripSqlLiterals(sql).toUpper();
            if (kWildcardWrite.match(clean).hasMatch()) {
                return kDmlWrite.match(clean).hasMatch()
                           ? QStringLiteral("dml") : QStringLiteral("ddl");
            }
        }
        return QStringLiteral("read");
    }
    return QStringLiteral("other");
}

bool isReadOnlySql(const QString &sql)
{
    const QStringList statements = splitSqlStatements(sql);
    if (statements.isEmpty()) {
        return true;
    }
    for (const QString &stmt : statements) {
        if (classifyStatement(stmt) != QLatin1String("read")) {
            return false;
        }
    }
    return true;
}

bool isReadOnlyEsRequest(const QString &method, const QString &path)
{
    const QString m = method.toUpper();
    if (m == QLatin1String("GET") || m == QLatin1String("HEAD")) {
        return true;
    }
    if (m != QLatin1String("POST")) {
        return false;
    }
    const QString cleanPath = path.split(QLatin1Char('?')).first().toLower();
    return kEsReadOnlyPath.match(cleanPath).hasMatch();
}

} // namespace dbq
