#include "db_helper_common.h"

#include <libpq-fe.h>

#include <algorithm>
#include <exception>
#include <string>
#include <vector>

namespace {

std::string fieldValue(const char *value, int length)
{
    return value ? std::string(value, static_cast<size_t>(length)) : std::string();
}

char *queryPostgres(const XtoolDbRequest &request)
{
    const std::string port = std::to_string(request.port);
    const std::string connectTimeout =
        std::to_string(std::max(1, (request.timeoutMs + 999) / 1000));
    const std::string statementTimeout =
        std::string("-c statement_timeout=") + std::to_string(request.timeoutMs);

    std::vector<const char *> keywords;
    std::vector<const char *> values;
    const auto add = [&](const char *key, const char *value) {
        keywords.push_back(key);
        values.push_back(value);
    };
    add("host", request.host.c_str());
    add("port", port.c_str());
    add("user", request.username.c_str());
    if (!request.password.empty()) {
        add("password", request.password.c_str());
    }
    if (!request.database.empty()) {
        add("dbname", request.database.c_str());
    }
    add("connect_timeout", connectTimeout.c_str());
    add("client_encoding", "UTF8");
    add("application_name", "xtool");
    add("options", statementTimeout.c_str());
    keywords.push_back(nullptr);
    values.push_back(nullptr);

    PGconn *conn = PQconnectdbParams(keywords.data(), values.data(), 0);
    if (!conn) {
        return xtoolErrorJson("POSTGRES_CONNECT_FAILED", "PostgreSQL 连接失败");
    }
    if (PQstatus(conn) != CONNECTION_OK) {
        const std::string message =
            std::string("PostgreSQL 连接失败：") + PQerrorMessage(conn);
        PQfinish(conn);
        return xtoolErrorJson("POSTGRES_CONNECT_FAILED", message);
    }

    if (PQsendQuery(conn, request.sql.c_str()) == 0) {
        const std::string message =
            std::string("PostgreSQL 查询失败：") + PQerrorMessage(conn);
        PQfinish(conn);
        return xtoolErrorJson("POSTGRES_QUERY_FAILED", message);
    }

    cJSON *resultSets = cJSON_CreateArray();
    std::string message;
    bool failed = false;
    std::string failure;
    for (;;) {
        PGresult *result = PQgetResult(conn);
        if (!result) {
            break;
        }
        const ExecStatusType status = PQresultStatus(result);
        if (status == PGRES_TUPLES_OK) {
            cJSON *set = cJSON_CreateObject();
            cJSON_AddStringToObject(set, "statement", request.sql.c_str());
            const int fieldCount = PQnfields(result);
            cJSON *columns = cJSON_CreateArray();
            for (int i = 0; i < fieldCount; ++i) {
                const char *name = PQfname(result, i);
                cJSON_AddItemToArray(columns, cJSON_CreateString(name ? name : ""));
            }
            cJSON_AddItemToObject(set, "columns", columns);
            cJSON *rows = cJSON_CreateArray();
            const int rowCount = PQntuples(result);
            for (int rowIndex = 0; rowIndex < rowCount; ++rowIndex) {
                cJSON *row = cJSON_CreateArray();
                for (int col = 0; col < fieldCount; ++col) {
                    if (PQgetisnull(result, rowIndex, col)) {
                        cJSON_AddItemToArray(row, cJSON_CreateNull());
                    } else {
                        const std::string value =
                            fieldValue(PQgetvalue(result, rowIndex, col),
                                       PQgetlength(result, rowIndex, col));
                        cJSON_AddItemToArray(row, cJSON_CreateString(value.c_str()));
                    }
                }
                cJSON_AddItemToArray(rows, row);
            }
            cJSON_AddItemToObject(set, "rows", rows);
            cJSON_AddItemToArray(resultSets, set);
        } else if (status == PGRES_COMMAND_OK) {
            const char *cmd = PQcmdStatus(result);
            if (cmd && *cmd) {
                if (!message.empty()) {
                    message += '\n';
                }
                message += cmd;
            }
        } else if (status == PGRES_EMPTY_QUERY) {
            // Nothing to return for an empty statement.
        } else if (status == PGRES_COPY_IN || status == PGRES_COPY_OUT
                   || status == PGRES_COPY_BOTH) {
            failure = "PostgreSQL COPY 协议暂不支持通过 DB Query 执行";
            failed = true;
        } else {
            const char *error = PQresultErrorMessage(result);
            if (!error || !*error) {
                error = PQerrorMessage(conn);
            }
            failure = std::string("PostgreSQL 查询失败：") + (error ? error : "");
            failed = true;
        }
        const bool copyResult = status == PGRES_COPY_IN || status == PGRES_COPY_OUT
                                || status == PGRES_COPY_BOTH;
        PQclear(result);
        if (failed) {
            while (PGresult *rest = PQgetResult(conn)) {
                PQclear(rest);
            }
            break;
        }
        (void)copyResult;
    }

    if (failed || PQstatus(conn) != CONNECTION_OK) {
        if (failure.empty()) {
            failure = std::string("PostgreSQL 查询失败：") + PQerrorMessage(conn);
        }
        cJSON_Delete(resultSets);
        PQfinish(conn);
        return xtoolErrorJson("POSTGRES_QUERY_FAILED", failure);
    }

    char *output = xtoolSuccessJson(resultSets, message);
    PQfinish(conn);
    if (!output) {
        return xtoolErrorJson("POSTGRES_OUTPUT_FAILED", "无法序列化 PostgreSQL 结果");
    }
    return output;
}

} // namespace

XTOOL_DB_EXPORT const char *xtool_db_query(const char *requestJson)
{
    XtoolDbRequest request;
    std::string error;
    if (!xtoolReadRequest(requestJson, &request, &error, 5432)) {
        return xtoolErrorJson("POSTGRES_BAD_PARAMS", error);
    }
    try {
        return queryPostgres(request);
    } catch (const std::exception &e) {
        return xtoolErrorJson("POSTGRES_INTERNAL_ERROR", e.what());
    } catch (...) {
        return xtoolErrorJson("POSTGRES_INTERNAL_ERROR", "unknown PostgreSQL error");
    }
}

XTOOL_DB_EXPORT void xtool_db_free(const char *json)
{
    std::free(const_cast<char *>(json));
}

XTOOL_DB_EXPORT int xtool_db_api_version()
{
    return 1;
}
