#ifndef WEB_PLUGIN_MCP_REGISTRY_H
#define WEB_PLUGIN_MCP_REGISTRY_H

#include <QEventLoop>
#include <QHash>
#include <QJsonObject>
#include <QObject>
#include <QPointer>
#include <QSettings>
#include <QString>
#include <QStringList>

class XToolWebBridge;

/**
 * 进程级单例：管理所有 web 插件向 MCP 网关注册的工具。
 *
 * 工具 qualified name 格式: "webplugin/<pluginId>/<toolName>"
 * 与 MCP 网关的 "plugin/<pluginId>/<method>" 前缀区分开，避免路由冲突。
 *
 * 调用模型（同步等待 JS 异步结果）:
 *   invokeTool() → emitEvent("mcp.toolCall", {callId, name, args}) → JS handler
 *   → JS 调 mcp.reportResult({callId, result, isError}) → reportResult() 唤醒事件循环
 *
 * 线程安全: 所有方法必须在 UI 线程调用（emitEvent / evaluateJavaScript 要求）。
 */
class WebPluginMcpRegistry : public QObject
{
    Q_OBJECT

public:
    static WebPluginMcpRegistry &instance();

    /** 单个工具的描述信息（供 MCP tools/list 使用）。 */
    struct ToolInfo {
        QString pluginId;
        QString name;         // 短名（不含前缀）
        QString qualifiedName; // webplugin/<pluginId>/<name>
        QString description;
        QJsonObject inputSchema;
    };

    // ---------- 启用 / 禁用（助手上下文设置面板调用） ----------

    struct PluginSummary {
        QString pluginId;
        QString displayName;
        int liveToolCount = 0;
    };

    /** 设置插件是否向助手暴露其 MCP 工具（写入 plugins/<id>/exposeToAssistant）。 */
    static void setPluginEnabled(const QString &pluginId, bool enabled);

    /** 查询插件是否已启用（默认 true）。 */
    static bool isPluginEnabled(const QString &pluginId);

    /** 列出当前仍挂着工具的插件 ID。 */
    QStringList registeredPluginIds() const;

    /**
     * 曾经成功注册过 MCP 工具的 web 插件（页面关掉后仍保留，便于设置页勾选）。
     * 已卸载的包会从目录里剔除。
     */
    QList<PluginSummary> pluginSummaries() const;

    // ---------- 注册 / 注销（由 WebPluginApi 调用） ----------

    /** 注册工具。bridge 用于后续 emitEvent 推送调用请求。同名覆盖。 */
    bool registerTool(const QString &pluginId, const QString &name,
                      const QString &description, const QJsonObject &inputSchema,
                      XToolWebBridge *bridge);

    /** 注销指定工具。 */
    bool unregisterTool(const QString &pluginId, const QString &name);

    /** 注销某插件的全部工具（页面关闭 / 插件卸载时调用）。 */
    int unregisterAllTools(const QString &pluginId);

    /** 列出某插件已注册的工具。 */
    QList<ToolInfo> toolsForPlugin(const QString &pluginId) const;

    /** 列出全部已注册工具（跨插件）。 */
    QList<ToolInfo> allTools() const;

    /**
     * 持久化目录中的全部工具条目（含面板已关闭插件的副本）。
     * 每项: {pluginId, name, description, inputSchema}，已过滤包不存在/未启用插件。
     * 供 webmcp.listTools 合并，保证 tools/list 在面板关闭时仍可见（调用时自动拉起）。
     */
    static QJsonArray persistedCatalogTools();

    // ---------- MCP 网关调用入口 ----------

    /** qualifiedName 是否为已注册的 web 插件工具。 */
    bool hasTool(const QString &qualifiedName) const;

    /**
     * 同步调用工具。挂起当前事件循环直到 JS 返回或超时（默认 30s）。
     * 返回 MCP tools/call result 对象: {"content":[{"type":"text","text":...}], "isError":bool}
     */
    QJsonObject invokeTool(const QString &qualifiedName, const QJsonObject &args,
                           int timeoutMs = 30000);

    /** JS 侧 mcp.reportResult handler 调用：回传结果并唤醒 invokeTool。 */
    void reportResult(const QString &callId, bool isError, const QJsonObject &result);

private:
    explicit WebPluginMcpRegistry(QObject *parent = nullptr);

    struct Entry {
        QString pluginId;
        QString name;
        QString description;
        QJsonObject inputSchema;
        QPointer<XToolWebBridge> bridge; // 页面销毁后自动置空
    };

    struct PendingCall {
        QEventLoop *loop = nullptr;
        QJsonObject result;
        bool isError = false;
        bool finished = false;
    };

    static QString makeQualifiedName(const QString &pluginId, const QString &name);

    QHash<QString, Entry> m_tools;           // key = qualifiedName
    QHash<QString, PendingCall *> m_pending; // key = callId
    quint64 m_nextCallId = 1;
};

#endif // WEB_PLUGIN_MCP_REGISTRY_H
