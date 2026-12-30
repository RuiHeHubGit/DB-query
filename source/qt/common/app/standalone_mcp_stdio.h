#ifndef XTOOL_STANDALONE_MCP_STDIO_H
#define XTOOL_STANDALONE_MCP_STDIO_H

#if defined(XTOOL_STANDALONE_APP)

#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <QString>
#include <atomic>
#include <thread>

namespace xtool {
namespace standalone {

/**
 * Native MCP (JSON-RPC 2.0) over stdio server for db-query.exe --mcp-stdio.
 *
 * No WebView and no JavaScript: all tool definitions, SQL safety checks and
 * database execution live in C++ (dbq_mcp/* + plugin_web_runtime.dll C ABI).
 * stdin is read on a dedicated thread; requests are dispatched on the Qt GUI
 * thread so the native async query tasks have a running event loop.
 */
class StandaloneMcpStdio : public QObject
{
    Q_OBJECT

public:
    explicit StandaloneMcpStdio(QObject *parent = nullptr);
    ~StandaloneMcpStdio() override;

    bool start();
    void stop();

private:
    void onLine(const QByteArray &line);
    void onStdinEof();
    void handleMessage(const QJsonObject &msg);
    void respond(const QJsonValue &id, const QJsonObject &result);
    void respondError(const QJsonValue &id, int code, const QString &message);
    void writeStdout(const QByteArray &line);

    std::atomic<bool> m_stop{false};
    std::thread m_reader;
};

} // namespace standalone
} // namespace xtool

#endif // XTOOL_STANDALONE_APP
#endif // XTOOL_STANDALONE_MCP_STDIO_H
