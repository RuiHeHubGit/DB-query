#include "web_plugin_mcp_registry.h"

#include "plugin_assistant_expose.h"
#include "web_plugin_bridge.h"
#include "xtool_data_paths.h"

#include <QCoreApplication>
#include <QDebug>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSettings>
#include <QTimer>
#include <QUuid>

WebPluginMcpRegistry::WebPluginMcpRegistry(QObject *parent)
    : QObject(parent)
{
}

WebPluginMcpRegistry &WebPluginMcpRegistry::instance()
{
    static WebPluginMcpRegistry inst;
    return inst;
}

// ── 启用 / 禁用 ──

namespace {

QString webPluginDisplayName(const QString &pluginId)
{
    const QString path =
        QDir(xtool::paths::webPluginDirectory(pluginId)).filePath(QStringLiteral("plugin.json"));
    QFile file(path);
    if (file.open(QIODevice::ReadOnly)) {
        const QJsonDocument doc = QJsonDocument::fromJson(file.readAll());
        const QString name = doc.object().value(QStringLiteral("name")).toString().trimmed();
        if (!name.isEmpty()) {
            return name;
        }
    }
    return pluginId;
}

bool webPluginPackageExists(const QString &pluginId)
{
    return QFileInfo::exists(
        QDir(xtool::paths::webPluginDirectory(pluginId)).filePath(QStringLiteral("plugin.json")));
}

QJsonArray loadMcpCatalogJson()
{
    QSettings settings = SettingsUtil::makeSettings();
    const QVariant raw = settings.value(QStringLiteral("webPlugins/mcpCatalog"));
    const QByteArray json = raw.typeId() == QMetaType::QByteArray
                                ? raw.toByteArray()
                                : raw.toString().toUtf8();
    return QJsonDocument::fromJson(json).array();
}

void saveMcpCatalogJson(const QJsonArray &arr)
{
    QSettings settings = SettingsUtil::makeSettings();
    settings.setValue(QStringLiteral("webPlugins/mcpCatalog"),
                      QJsonDocument(arr).toJson(QJsonDocument::Compact));
    settings.sync();
}

QList<QPair<QString, QString>> loadMcpCatalog()
{
    QList<QPair<QString, QString>> out;
    for (const QJsonValue &item : loadMcpCatalogJson()) {
        const QJsonObject obj = item.toObject();
        const QString id = obj.value(QStringLiteral("id")).toString().trimmed();
        if (id.isEmpty() || !webPluginPackageExists(id)) {
            continue;
        }
        QString name = obj.value(QStringLiteral("name")).toString().trimmed();
        if (name.isEmpty()) {
            name = webPluginDisplayName(id);
        }
        out.append({id, name});
    }
    return out;
}

// 工具级持久化：注册时 upsert 工具条目（含描述与 schema），
// 页面关闭后副本保留，tools/list 仍可见，调用时由网关自动拉起面板。
// 插件卸载后 webPluginPackageExists 过滤使条目自动失效。
void rememberMcpCatalogTool(const QString &pluginId, const QString &toolName,
                            const QString &description, const QJsonObject &inputSchema)
{
    if (pluginId.isEmpty() || !webPluginPackageExists(pluginId)) {
        return;
    }
    QJsonArray arr = loadMcpCatalogJson();
    int idx = -1;
    for (int i = 0; i < arr.size(); ++i) {
        if (arr[i].toObject().value(QStringLiteral("id")).toString() == pluginId) {
            idx = i;
            break;
        }
    }
    QJsonObject entry = idx >= 0 ? arr[idx].toObject() : QJsonObject();
    entry.insert(QStringLiteral("id"), pluginId);
    entry.insert(QStringLiteral("name"), webPluginDisplayName(pluginId));
    QJsonArray tools = entry.value(QStringLiteral("tools")).toArray();
    bool found = false;
    for (int i = 0; i < tools.size(); ++i) {
        QJsonObject t = tools[i].toObject();
        if (t.value(QStringLiteral("name")).toString() == toolName) {
            t.insert(QStringLiteral("description"), description);
            t.insert(QStringLiteral("inputSchema"), inputSchema);
            tools.replace(i, t);
            found = true;
            break;
        }
    }
    if (!found) {
        QJsonObject t;
        t.insert(QStringLiteral("name"), toolName);
        t.insert(QStringLiteral("description"), description);
        t.insert(QStringLiteral("inputSchema"), inputSchema);
        tools.append(t);
    }
    entry.insert(QStringLiteral("tools"), tools);
    if (idx >= 0) {
        arr.replace(idx, entry);
    } else {
        arr.append(entry);
    }
    saveMcpCatalogJson(arr);
}

} // namespace

QJsonArray WebPluginMcpRegistry::persistedCatalogTools()
{
    QJsonArray out;
    for (const QJsonValue &item : loadMcpCatalogJson()) {
        const QJsonObject obj = item.toObject();
        const QString id = obj.value(QStringLiteral("id")).toString().trimmed();
        if (id.isEmpty() || !webPluginPackageExists(id) || !isPluginEnabled(id)) {
            continue;
        }
        for (const QJsonValue &tv : obj.value(QStringLiteral("tools")).toArray()) {
            QJsonObject t = tv.toObject();
            t.insert(QStringLiteral("pluginId"), id);
            out.append(t);
        }
    }
    return out;
}

void WebPluginMcpRegistry::setPluginEnabled(const QString &pluginId, bool enabled)
{
    setPluginExposesToAssistant(pluginId, enabled);
}

bool WebPluginMcpRegistry::isPluginEnabled(const QString &pluginId)
{
    return pluginExposesToAssistant(pluginId);
}

QStringList WebPluginMcpRegistry::registeredPluginIds() const
{
    QStringList ids;
    for (auto it = m_tools.constBegin(); it != m_tools.constEnd(); ++it) {
        const QString id = it.value().pluginId;
        if (!ids.contains(id)) {
            ids.append(id);
        }
    }
    return ids;
}

QList<WebPluginMcpRegistry::PluginSummary> WebPluginMcpRegistry::pluginSummaries() const
{
    QList<PluginSummary> out;
    QStringList seen;
    const auto catalog = loadMcpCatalog();
    for (const auto &entry : catalog) {
        PluginSummary s;
        s.pluginId = entry.first;
        s.displayName = entry.second;
        s.liveToolCount = toolsForPlugin(entry.first).size();
        out.append(s);
        seen.append(entry.first);
    }
    for (const QString &id : registeredPluginIds()) {
        if (seen.contains(id) || !webPluginPackageExists(id)) {
            continue;
        }
        PluginSummary s;
        s.pluginId = id;
        s.displayName = webPluginDisplayName(id);
        s.liveToolCount = toolsForPlugin(id).size();
        out.append(s);
    }
    return out;
}

QString WebPluginMcpRegistry::makeQualifiedName(const QString &pluginId, const QString &name)
{
    return QStringLiteral("webplugin/%1/%2").arg(pluginId, name);
}

bool WebPluginMcpRegistry::registerTool(const QString &pluginId, const QString &name,
                                        const QString &description,
                                        const QJsonObject &inputSchema,
                                        XToolWebBridge *bridge)
{
    if (pluginId.isEmpty() || name.isEmpty() || !bridge) {
        qWarning() << "[WebPluginMcp] registerTool rejected: empty pluginId/name or null bridge";
        return false;
    }
    // 名字不允许含分隔符，避免破坏 qualified name 结构
    if (name.contains(QLatin1Char('/'))) {
        qWarning() << "[WebPluginMcp] registerTool rejected: name contains '/':" << name;
        return false;
    }

    Entry e;
    e.pluginId = pluginId;
    e.name = name;
    e.description = description;
    e.inputSchema = inputSchema;
    e.bridge = bridge;

    const QString qn = makeQualifiedName(pluginId, name);
    const bool overwrite = m_tools.contains(qn);
    m_tools.insert(qn, e);
    rememberMcpCatalogTool(pluginId, name, description, inputSchema);
    qInfo() << "[WebPluginMcp] tool registered:" << qn << (overwrite ? "(overwritten)" : "");
    return true;
}

bool WebPluginMcpRegistry::unregisterTool(const QString &pluginId, const QString &name)
{
    const QString qn = makeQualifiedName(pluginId, name);
    const int removed = m_tools.remove(qn);
    if (removed > 0) {
        qInfo() << "[WebPluginMcp] tool unregistered:" << qn;
    }
    return removed > 0;
}

int WebPluginMcpRegistry::unregisterAllTools(const QString &pluginId)
{
    int count = 0;
    auto it = m_tools.begin();
    while (it != m_tools.end()) {
        if (it.value().pluginId == pluginId) {
            it = m_tools.erase(it);
            ++count;
        } else {
            ++it;
        }
    }
    if (count > 0) {
        qInfo() << "[WebPluginMcp] unregistered" << count << "tools for plugin:" << pluginId;
    }
    return count;
}

QList<WebPluginMcpRegistry::ToolInfo> WebPluginMcpRegistry::toolsForPlugin(
    const QString &pluginId) const
{
    QList<ToolInfo> out;
    for (auto it = m_tools.constBegin(); it != m_tools.constEnd(); ++it) {
        if (it.value().pluginId != pluginId) {
            continue;
        }
        ToolInfo info;
        info.pluginId = it.value().pluginId;
        info.name = it.value().name;
        info.qualifiedName = it.key();
        info.description = it.value().description;
        info.inputSchema = it.value().inputSchema;
        out.append(info);
    }
    return out;
}

QList<WebPluginMcpRegistry::ToolInfo> WebPluginMcpRegistry::allTools() const
{
    QList<ToolInfo> out;
    out.reserve(m_tools.size());
    for (auto it = m_tools.constBegin(); it != m_tools.constEnd(); ++it) {
        ToolInfo info;
        info.pluginId = it.value().pluginId;
        info.name = it.value().name;
        info.qualifiedName = it.key();
        info.description = it.value().description;
        info.inputSchema = it.value().inputSchema;
        out.append(info);
    }
    return out;
}

bool WebPluginMcpRegistry::hasTool(const QString &qualifiedName) const
{
    return m_tools.contains(qualifiedName);
}

QJsonObject WebPluginMcpRegistry::invokeTool(const QString &qualifiedName,
                                             const QJsonObject &args,
                                             int timeoutMs)
{
    const auto it = m_tools.constFind(qualifiedName);
    if (it == m_tools.constEnd()) {
        QJsonObject err;
        err.insert(QStringLiteral("isError"), true);
        QJsonArray content;
        QJsonObject textItem;
        textItem.insert(QStringLiteral("type"), QStringLiteral("text"));
        textItem.insert(QStringLiteral("text"),
                        QStringLiteral("web plugin tool not found: %1").arg(qualifiedName));
        content.append(textItem);
        err.insert(QStringLiteral("content"), content);
        return err;
    }

    // 检查插件是否被禁用
    if (!isPluginEnabled(it.value().pluginId)) {
        QJsonObject err;
        err.insert(QStringLiteral("isError"), true);
        QJsonArray content;
        QJsonObject textItem;
        textItem.insert(QStringLiteral("type"), QStringLiteral("text"));
        textItem.insert(QStringLiteral("text"),
                        QStringLiteral("web plugin tool disabled: %1 (plugin %2 is disabled in assistant context settings)")
                            .arg(qualifiedName, it.value().pluginId));
        content.append(textItem);
        err.insert(QStringLiteral("content"), content);
        return err;
    }

    XToolWebBridge *bridge = it.value().bridge.data();
    if (!bridge || !bridge->hasView()) {
        QJsonObject err;
        err.insert(QStringLiteral("isError"), true);
        QJsonArray content;
        QJsonObject textItem;
        textItem.insert(QStringLiteral("type"), QStringLiteral("text"));
        textItem.insert(QStringLiteral("text"),
                        QStringLiteral("web plugin page not available: %1").arg(qualifiedName));
        content.append(textItem);
        err.insert(QStringLiteral("content"), content);
        return err;
    }

    // 生成 callId 并注册 pending
    const QString callId =
        QStringLiteral("%1-%2").arg(m_nextCallId++).arg(QUuid::createUuid().toString(QUuid::WithoutBraces).left(8));

    PendingCall pending;
    QEventLoop loop;
    pending.loop = &loop;
    m_pending.insert(callId, &pending);

    // 超时保护
    QTimer timer;
    timer.setSingleShot(true);
    timer.setInterval(timeoutMs);
    QObject::connect(&timer, &QTimer::timeout, &loop, &QEventLoop::quit);

    // 推送到 JS
    QJsonObject eventPayload;
    eventPayload.insert(QStringLiteral("callId"), callId);
    eventPayload.insert(QStringLiteral("pluginId"), it.value().pluginId);
    eventPayload.insert(QStringLiteral("name"), it.value().name);
    eventPayload.insert(QStringLiteral("args"), args);
    bridge->emitEvent(QStringLiteral("mcp.toolCall"), eventPayload);

    qInfo() << "[WebPluginMcp] invoking tool:" << qualifiedName << "callId:" << callId;

    // 挂起等待 JS 回传（timer 超时也会退出）
    timer.start();
    loop.exec();

    // 清理 pending
    m_pending.remove(callId);

    // 组装 MCP result
    QJsonObject resultObj;
    QJsonArray content;
    QJsonObject textItem;
    textItem.insert(QStringLiteral("type"), QStringLiteral("text"));

    if (!pending.finished) {
        // 超时
        qWarning() << "[WebPluginMcp] tool call timed out:" << qualifiedName << "callId:" << callId;
        resultObj.insert(QStringLiteral("isError"), true);
        textItem.insert(QStringLiteral("text"),
                        QStringLiteral("web plugin tool call timed out after %1ms").arg(timeoutMs));
        content.append(textItem);
        resultObj.insert(QStringLiteral("content"), content);
        return resultObj;
    }

    resultObj.insert(QStringLiteral("isError"), pending.isError);
    // result 是任意 JSON 值，序列化为字符串放进 content
    const QString resultText =
        QString::fromUtf8(QJsonDocument(pending.result).toJson(QJsonDocument::Compact));
    textItem.insert(QStringLiteral("text"), resultText);
    content.append(textItem);
    resultObj.insert(QStringLiteral("content"), content);

    // 保留 structuredContent（新版 MCP 规范推荐）
    resultObj.insert(QStringLiteral("structuredContent"), pending.result);

    qInfo() << "[WebPluginMcp] tool call finished:" << qualifiedName
            << "callId:" << callId << "isError:" << pending.isError;
    return resultObj;
}

void WebPluginMcpRegistry::reportResult(const QString &callId, bool isError,
                                        const QJsonObject &result)
{
    PendingCall *pending = m_pending.value(callId, nullptr);
    if (!pending) {
        qWarning() << "[WebPluginMcp] reportResult for unknown callId:" << callId;
        return;
    }
    pending->result = result;
    pending->isError = isError;
    pending->finished = true;
    if (pending->loop && pending->loop->isRunning()) {
        pending->loop->quit();
    }
}
