#include "standalone_mcp_stdio.h"

#include "dbq_mcp_tools.h"

#include <QCoreApplication>
#include <QJsonDocument>
#include <QJsonValue>
#include <QPointer>
#include <cstdio>
#include <iostream>
#include <string>

namespace xtool {
namespace standalone {
namespace {

constexpr const char *kProtocolVersion = "2024-11-05";
constexpr const char *kServerVersion = "2.13.0";

void logStderr(const QString &message)
{
    const QByteArray bytes = message.toUtf8();
    std::fwrite(bytes.constData(), 1, bytes.size(), stderr);
    std::fputc('\n', stderr);
    std::fflush(stderr);
}

} // namespace

StandaloneMcpStdio::StandaloneMcpStdio(QObject *parent)
    : QObject(parent)
{
}

StandaloneMcpStdio::~StandaloneMcpStdio()
{
    stop();
    if (m_reader.joinable()) {
        m_reader.detach();
    }
}

bool StandaloneMcpStdio::start()
{
    QPointer<StandaloneMcpStdio> guard(this);
    m_reader = std::thread([guard]() {
        std::string line;
        while (std::getline(std::cin, line)) {
            if (!guard) {
                break;
            }
            const QByteArray bytes = QByteArray::fromStdString(line);
            QMetaObject::invokeMethod(guard.data(), [guard, bytes]() {
                if (guard) {
                    guard->onLine(bytes);
                }
            }, Qt::QueuedConnection);
        }
        if (guard) {
            QMetaObject::invokeMethod(guard.data(), [guard]() {
                if (guard) {
                    guard->onStdinEof();
                }
            }, Qt::QueuedConnection);
        }
    });
    logStderr(QStringLiteral("[db-query-mcp] native stdio server ready"));
    return true;
}

void StandaloneMcpStdio::stop()
{
    m_stop = true;
}

void StandaloneMcpStdio::writeStdout(const QByteArray &line)
{
    QByteArray out = line;
    out.append('\n');
    std::fwrite(out.constData(), 1, out.size(), stdout);
    std::fflush(stdout);
}

void StandaloneMcpStdio::onLine(const QByteArray &line)
{
    const QByteArray trimmed = line.trimmed();
    if (trimmed.isEmpty()) {
        return;
    }
    const QJsonDocument doc = QJsonDocument::fromJson(trimmed);
    if (!doc.isObject()) {
        respondError(QJsonValue(), -32700, QStringLiteral("Parse error"));
        return;
    }
    handleMessage(doc.object());
}

void StandaloneMcpStdio::onStdinEof()
{
    logStderr(QStringLiteral("[db-query-mcp] stdin closed, shutting down"));
    QCoreApplication::quit();
}

void StandaloneMcpStdio::respond(const QJsonValue &id, const QJsonObject &result)
{
    QJsonObject msg;
    msg.insert(QStringLiteral("jsonrpc"), QStringLiteral("2.0"));
    msg.insert(QStringLiteral("id"), id);
    msg.insert(QStringLiteral("result"), result);
    writeStdout(QJsonDocument(msg).toJson(QJsonDocument::Compact));
}

void StandaloneMcpStdio::respondError(const QJsonValue &id, int code, const QString &message)
{
    QJsonObject err;
    err.insert(QStringLiteral("code"), code);
    err.insert(QStringLiteral("message"), message);
    QJsonObject msg;
    msg.insert(QStringLiteral("jsonrpc"), QStringLiteral("2.0"));
    msg.insert(QStringLiteral("id"), id.isUndefined() ? QJsonValue(QJsonValue::Null) : id);
    msg.insert(QStringLiteral("error"), err);
    writeStdout(QJsonDocument(msg).toJson(QJsonDocument::Compact));
}

void StandaloneMcpStdio::handleMessage(const QJsonObject &msg)
{
    const QString method = msg.value(QStringLiteral("method")).toString();
    const QJsonValue id = msg.value(QStringLiteral("id"));
    const QJsonObject params = msg.value(QStringLiteral("params")).toObject();

    if (method.startsWith(QLatin1String("notifications/"))) {
        return;
    }
    if (method == QLatin1String("initialize")) {
        const QString clientVersion =
            params.value(QStringLiteral("protocolVersion")).toString(kProtocolVersion);
        QJsonObject capabilities;
        capabilities.insert(QStringLiteral("tools"),
                            QJsonObject{{QStringLiteral("listChanged"), false}});
        QJsonObject info;
        info.insert(QStringLiteral("name"), QStringLiteral("db-query-mcp"));
        info.insert(QStringLiteral("version"), QString::fromLatin1(kServerVersion));
        QJsonObject result;
        result.insert(QStringLiteral("protocolVersion"), clientVersion);
        result.insert(QStringLiteral("capabilities"), capabilities);
        result.insert(QStringLiteral("serverInfo"), info);
        respond(id, result);
        return;
    }
    if (method == QLatin1String("ping")) {
        respond(id, QJsonObject());
        return;
    }
    if (method == QLatin1String("tools/list")) {
        const dbq::McpTools tools;
        respond(id, QJsonObject{{QStringLiteral("tools"), tools.tools()}});
        return;
    }
    if (method == QLatin1String("tools/call")) {
        const QString name = params.value(QStringLiteral("name")).toString();
        const dbq::McpTools tools;
        if (!tools.hasTool(name)) {
            respondError(id, -32602, QStringLiteral("Unknown tool: %1").arg(name));
            return;
        }
        respond(id, tools.call(name, params.value(QStringLiteral("arguments")).toObject()));
        return;
    }
    respondError(id, -32601, QStringLiteral("Method not found: %1").arg(method));
}

} // namespace standalone
} // namespace xtool
