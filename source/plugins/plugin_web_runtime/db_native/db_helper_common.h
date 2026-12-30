#ifndef XTOOL_DB_HELPER_COMMON_H
#define XTOOL_DB_HELPER_COMMON_H

#include "cJSON.h"

#include <cstdlib>
#include <string>

#if defined(_WIN32)
#define XTOOL_DB_EXPORT extern "C" __declspec(dllexport)
#else
#define XTOOL_DB_EXPORT extern "C" __attribute__((visibility("default")))
#endif

struct XtoolDbRequest {
    std::string host;
    std::string username;
    std::string password;
    std::string database;
    std::string sql;
    int port = 0;
    int timeoutMs = 120000;
};

inline std::string xtoolJsonString(const cJSON *root, const char *key)
{
    const cJSON *item = cJSON_GetObjectItemCaseSensitive(root, key);
    if (cJSON_IsString(item) && item->valuestring) {
        return std::string(item->valuestring);
    }
    return std::string();
}

inline int xtoolJsonInt(const cJSON *root, const char *key, int fallback)
{
    const cJSON *item = cJSON_GetObjectItemCaseSensitive(root, key);
    if (cJSON_IsNumber(item)) {
        return static_cast<int>(item->valuedouble);
    }
    if (cJSON_IsString(item) && item->valuestring) {
        char *end = nullptr;
        const long value = std::strtol(item->valuestring, &end, 10);
        if (end != item->valuestring) {
            return static_cast<int>(value);
        }
    }
    return fallback;
}

inline bool xtoolReadRequest(const char *json, XtoolDbRequest *request,
                             std::string *error, int defaultPort)
{
    if (!json || !request) {
        if (error) {
            *error = "缺少请求参数";
        }
        return false;
    }
    cJSON *root = cJSON_Parse(json);
    if (!root) {
        if (error) {
            *error = "请求不是合法 JSON";
        }
        return false;
    }
    request->host = xtoolJsonString(root, "host");
    request->username = xtoolJsonString(root, "username");
    request->password = xtoolJsonString(root, "password");
    request->database = xtoolJsonString(root, "database");
    request->sql = xtoolJsonString(root, "sql");
    request->port = xtoolJsonInt(root, "port", defaultPort);
    request->timeoutMs = xtoolJsonInt(root, "timeoutMs", 120000);
    cJSON_Delete(root);

    if (request->host.empty() || request->username.empty() || request->sql.empty()) {
        if (error) {
            *error = "host, username and sql are required";
        }
        return false;
    }
    if (request->port < 1 || request->port > 65535) {
        if (error) {
            *error = "port must be between 1 and 65535";
        }
        return false;
    }
    if (request->timeoutMs < 1000) {
        request->timeoutMs = 1000;
    } else if (request->timeoutMs > 600000) {
        request->timeoutMs = 600000;
    }
    return true;
}

inline char *xtoolPrintJson(cJSON *root)
{
    if (!root) {
        return nullptr;
    }
    char *json = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    return json;
}

inline char *xtoolErrorJson(const std::string &code, const std::string &message)
{
    cJSON *root = cJSON_CreateObject();
    if (!root) {
        return nullptr;
    }
    cJSON_AddBoolToObject(root, "success", 0);
    cJSON *err = cJSON_AddObjectToObject(root, "error");
    cJSON_AddStringToObject(err, "code", code.c_str());
    cJSON_AddStringToObject(err, "message", message.c_str());
    return xtoolPrintJson(root);
}

inline char *xtoolSuccessJson(cJSON *resultSets, const std::string &message)
{
    cJSON *root = cJSON_CreateObject();
    if (!root) {
        return nullptr;
    }
    cJSON_AddBoolToObject(root, "success", 1);
    cJSON_AddItemToObject(root, "resultSets", resultSets ? resultSets : cJSON_CreateArray());
    cJSON_AddStringToObject(root, "warnings", "");
    cJSON_AddStringToObject(root, "message", message.c_str());
    return xtoolPrintJson(root);
}

#endif // XTOOL_DB_HELPER_COMMON_H
