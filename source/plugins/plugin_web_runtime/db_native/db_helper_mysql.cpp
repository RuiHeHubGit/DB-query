#include "db_helper_common.h"

#include <mysql.h>

#include <cstring>
#include <exception>
#include <mutex>
#include <string>

namespace {

std::once_flag g_mysqlInitOnce;
int g_mysqlInitResult = -1;

bool ensureMysqlLibraryInit(std::string *error)
{
    std::call_once(g_mysqlInitOnce, []() {
        g_mysqlInitResult = mysql_library_init(0, nullptr, nullptr);
    });
    if (g_mysqlInitResult != 0) {
        if (error) {
            *error = "mysql_library_init failed";
        }
        return false;
    }
    return true;
}

void addRowValue(cJSON *row, const char *value, unsigned long length)
{
    if (!value) {
        cJSON_AddItemToArray(row, cJSON_CreateNull());
        return;
    }
    const std::string text(value, length);
    cJSON_AddItemToArray(row, cJSON_CreateString(text.c_str()));
}

} // namespace

XTOOL_DB_EXPORT const char *xtool_db_query(const char *requestJson)
{
    XtoolDbRequest request;
    std::string error;
    if (!xtoolReadRequest(requestJson, &request, &error, 3306)) {
        return xtoolErrorJson("MYSQL_BAD_PARAMS", error);
    }
    try {
        if (!ensureMysqlLibraryInit(&error)) {
            return xtoolErrorJson("MYSQL_INIT_FAILED", error);
        }
        if (mysql_thread_init() != 0) {
            return xtoolErrorJson("MYSQL_INIT_FAILED", "mysql_thread_init failed");
        }

        MYSQL *conn = mysql_init(nullptr);
        if (!conn) {
            mysql_thread_end();
            return xtoolErrorJson("MYSQL_INIT_FAILED", "mysql_init failed");
        }

        const unsigned int timeoutSeconds =
            static_cast<unsigned int>((request.timeoutMs + 999) / 1000);
        mysql_options(conn, MYSQL_OPT_CONNECT_TIMEOUT, &timeoutSeconds);
        mysql_options(conn, MYSQL_OPT_READ_TIMEOUT, &timeoutSeconds);
        mysql_options(conn, MYSQL_OPT_WRITE_TIMEOUT, &timeoutSeconds);
        // MySQL CLI defaults to ssl-mode=PREFERRED.  Connector/C 3.4 may enforce
        // TLS on its own; clearing the enforce flag keeps local/no-TLS servers usable
        // while the connector still negotiates TLS when the server supports it.
        my_bool sslEnforce = 0;
        mysql_options(conn, MYSQL_OPT_SSL_ENFORCE, &sslEnforce);
        mysql_options(conn, MYSQL_SET_CHARSET_NAME, "utf8mb4");

        unsigned long clientFlags = CLIENT_MULTI_STATEMENTS | CLIENT_MULTI_RESULTS;
        MYSQL *connected = mysql_real_connect(
            conn, request.host.c_str(), request.username.c_str(),
            request.password.empty() ? nullptr : request.password.c_str(),
            request.database.empty() ? nullptr : request.database.c_str(),
            static_cast<unsigned int>(request.port), nullptr, clientFlags);
        if (!connected) {
            const std::string message =
                std::string("MySQL 连接失败：") + mysql_error(conn);
            mysql_close(conn);
            mysql_thread_end();
            return xtoolErrorJson("MYSQL_CONNECT_FAILED", message);
        }

        if (mysql_real_query(conn, request.sql.c_str(),
                             static_cast<unsigned long>(request.sql.size())) != 0) {
            const std::string message =
                std::string("MySQL 查询失败：") + mysql_error(conn);
            mysql_close(conn);
            mysql_thread_end();
            return xtoolErrorJson("MYSQL_QUERY_FAILED", message);
        }

        cJSON *resultSets = cJSON_CreateArray();
        std::string message;
        for (;;) {
            MYSQL_RES *result = mysql_store_result(conn);
            if (result) {
                cJSON *set = cJSON_CreateObject();
                cJSON_AddStringToObject(set, "statement", request.sql.c_str());
                const unsigned int fieldCount = mysql_num_fields(result);
                MYSQL_FIELD *fields = mysql_fetch_fields(result);
                cJSON *columns = cJSON_CreateArray();
                for (unsigned int i = 0; i < fieldCount; ++i) {
                    cJSON_AddItemToArray(columns,
                                         cJSON_CreateString(fields && fields[i].name
                                                                ? fields[i].name
                                                                : ""));
                }
                cJSON_AddItemToObject(set, "columns", columns);
                cJSON *rows = cJSON_CreateArray();
                MYSQL_ROW row = nullptr;
                while ((row = mysql_fetch_row(result))) {
                    const unsigned long *lengths = mysql_fetch_lengths(result);
                    cJSON *jsonRow = cJSON_CreateArray();
                    for (unsigned int i = 0; i < fieldCount; ++i) {
                        addRowValue(jsonRow, row[i], lengths ? lengths[i] : 0);
                    }
                    cJSON_AddItemToArray(rows, jsonRow);
                }
                cJSON_AddItemToObject(set, "rows", rows);
                cJSON_AddItemToArray(resultSets, set);
                mysql_free_result(result);
            } else if (mysql_field_count(conn) != 0) {
                const std::string queryError =
                    std::string("MySQL 读取结果失败：") + mysql_error(conn);
                cJSON_Delete(resultSets);
                mysql_close(conn);
                mysql_thread_end();
                return xtoolErrorJson("MYSQL_QUERY_FAILED", queryError);
            } else {
                const char *info = mysql_info(conn);
                if (info && *info) {
                    if (!message.empty()) {
                        message += '\n';
                    }
                    message += info;
                } else {
                    const my_ulonglong affected = mysql_affected_rows(conn);
                    if (affected != static_cast<my_ulonglong>(-1)) {
                        if (!message.empty()) {
                            message += '\n';
                        }
                        message += "Query OK; affected rows: " + std::to_string(affected);
                    }
                }
            }

            const int next = mysql_next_result(conn);
            if (next > 0) {
                const std::string nextError =
                    std::string("MySQL 查询失败：") + mysql_error(conn);
                cJSON_Delete(resultSets);
                mysql_close(conn);
                mysql_thread_end();
                return xtoolErrorJson("MYSQL_QUERY_FAILED", nextError);
            }
            if (next < 0) {
                break;
            }
        }

        char *output = xtoolSuccessJson(resultSets, message);
        mysql_close(conn);
        mysql_thread_end();
        if (!output) {
            return xtoolErrorJson("MYSQL_OUTPUT_FAILED", "无法序列化 MySQL 结果");
        }
        return output;
    } catch (const std::exception &e) {
        return xtoolErrorJson("MYSQL_INTERNAL_ERROR", e.what());
    } catch (...) {
        return xtoolErrorJson("MYSQL_INTERNAL_ERROR", "unknown MySQL error");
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
