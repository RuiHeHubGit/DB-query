/*
 * xtool.js — client bootstrap injected into every web-plugin page before any
 * page script. Establishes the QWebChannel handshake with the host bridge and
 * exposes window.xtool (Promise-based API + event subscription).
 *
 * Injection order at runtime: host qwebchannel.js (IXToolHost::webViewChannelScript)
 * followed by this file. Do not bundle this file inside plugin packages; it is
 * provided by the host so API evolution stays decoupled from installed plugins.
 */
(function () {
    'use strict';
    if (window.xtool) {
        return;
    }

    var pending = {};
    var seq = 0;
    var listeners = {};
    var readyFired = false;
    var channelReady = false;
    var bridgeObj = null;
    var callQueue = [];
    /* MCP tool handlers registered by the page (name -> handler fn). */
    var mcpHandlers = {};

    function dispatchEvent(name, payload) {
        var list = listeners[name] || [];
        for (var i = 0; i < list.length; ++i) {
            try {
                list[i](payload);
            } catch (e) {
                console.error('[xtool] event handler error for "' + name + '"', e);
            }
        }
    }

    /* Native side resolves calls through this global (single JSON envelope). */
    window.__xtoolResolve = function (envelope) {
        if (!envelope || typeof envelope.id === 'undefined') {
            return;
        }
        var entry = pending[envelope.id];
        if (!entry) {
            return;
        }
        delete pending[envelope.id];
        if (envelope.ok) {
            entry.resolve(envelope.payload);
            return;
        }
        var payload = envelope.payload || {};
        var err = new Error(payload.message || 'xtool bridge error');
        err.code = payload.code || 'BRIDGE_ERROR';
        if (payload.permission) {
            err.permission = payload.permission;
        }
        err.payload = payload;
        entry.reject(err);
    };

    /* Native side forwards events through this global (single JSON envelope). */
    window.__xtoolDispatchEvent = function (envelope) {
        if (!envelope || !envelope.name) {
            return;
        }
        if (envelope.name === 'ready') {
            readyFired = true;
        }
        /* MCP tool call from the gateway: route to registered handler. */
        if (envelope.name === 'mcp.toolCall') {
            handleMcpToolCall(envelope.payload);
            return;
        }
        dispatchEvent(envelope.name, envelope.payload);
    };

    function handleMcpToolCall(payload) {
        var callId = payload && payload.callId;
        var name = payload && payload.name;
        var args = (payload && payload.args) || {};
        var handler = name && mcpHandlers[name];
        if (!handler) {
            invoke('mcp.reportResult', {
                callId: callId,
                isError: true,
                result: { error: 'no handler registered for tool: ' + name }
            });
            return;
        }
        Promise.resolve()
            .then(function () { return handler(args); })
            .then(function (result) {
                invoke('mcp.reportResult', {
                    callId: callId,
                    isError: false,
                    result: result || {}
                });
            })
            .catch(function (err) {
                invoke('mcp.reportResult', {
                    callId: callId,
                    isError: true,
                    result: { error: String(err && err.message ? err.message : err) }
                });
            });
    }

    function doInvoke(call) {
        var id = 'cb' + (++seq);
        pending[id] = { resolve: call.resolve, reject: call.reject };
        try {
            bridgeObj.invoke(call.method, JSON.stringify(call.params || {}), id);
        } catch (e) {
            delete pending[id];
            call.reject({ code: 'BRIDGE_ERROR', message: String(e) });
        }
    }

    function pumpQueue() {
        while (channelReady && callQueue.length > 0) {
            doInvoke(callQueue.shift());
        }
    }

    function invoke(method, params) {
        return new Promise(function (resolve, reject) {
            var call = { method: method, params: params, resolve: resolve, reject: reject };
            if (channelReady) {
                doInvoke(call);
            } else {
                callQueue.push(call);
            }
        });
    }

    function on(name, handler) {
        if (typeof handler !== 'function') {
            return function () {};
        }
        if (name === 'ready' && readyFired) {
            handler({});
            return function () {};
        }
        (listeners[name] = listeners[name] || []).push(handler);
        return function () {
            var arr = listeners[name] || [];
            var idx = arr.indexOf(handler);
            if (idx >= 0) {
                arr.splice(idx, 1);
            }
        };
    }

    function once(name, handler) {
        var off = on(name, function (payload) {
            off();
            handler(payload);
        });
        return off;
    }

    function fireReady() {
        if (readyFired) {
            return;
        }
        readyFired = true;
        dispatchEvent('ready', {});
        try {
            window.dispatchEvent(new Event('xtoolready'));
            document.dispatchEvent(new Event('xtoolready'));
        } catch (e) {
            /* older engines without Event constructor */
        }
    }

    function setup(channel) {
        bridgeObj = channel.objects && channel.objects.xtool;
        if (!bridgeObj) {
            console.error('[xtool] bridge object missing from web channel');
            return;
        }
        channelReady = true;
        pumpQueue();
        fireReady();
    }

    var api = {
        version: '1',
        invoke: invoke,
        on: on,
        once: once,

            app: {
                getInfo: function () {
                    return invoke('app.getInfo', {});
                }
            },

            theme: {
                get: function () {
                    return invoke('theme.get', {});
                },
                onChanged: function (handler) {
                    return on('theme.onChanged', handler);
                },
                setInherited: function (inherited) {
                    return invoke('theme.setInherited', { inherited: !!inherited });
                },
                /** Switch the host window's global theme (requires theme.controlHost). */
                setHostScheme: function (scheme) {
                    return invoke('theme.setHostScheme', { scheme: scheme === 'dark' ? 'dark' : 'light' });
                },
                /** Recolor only this plugin window's title bar (requires theme.controlFrame). */
                setWindowFrameDark: function (dark) {
                    return invoke('theme.setWindowFrameDark', { dark: !!dark });
                }
            },

            panel: {
                focus: function () {
                    return invoke('panel.focus', {});
                },
                setSize: function (width, height) {
                    return invoke('panel.setSize', { width: width, height: height });
                },
                hide: function () {
                    return invoke('panel.hide', {});
                },
                setEscClosesWindow: function (enabled) {
                    return invoke('panel.setEscClosesWindow', { enabled: !!enabled });
                },
                openDevTools: function () {
                    return invoke('panel.openDevTools', {});
                },
                closeDevTools: function () {
                    return invoke('panel.closeDevTools', {});
                },
                onEnter: function (handler) {
                    return on('panel.onEnter', handler);
                },
                onLeave: function (handler) {
                    return on('panel.onLeave', handler);
                }
            },

            clipboard: {
                readText: function () {
                    return invoke('clipboard.readText', {});
                },
                writeText: function (text) {
                    return invoke('clipboard.writeText', { text: text });
                },
                readImage: function () {
                    return invoke('clipboard.readImage', {});
                },
                writeImage: function (base64, format) {
                    return invoke('clipboard.writeImage', { base64: base64, format: format || 'png' });
                },
                onChanged: function (handler) {
                    return on('clipboard.onChanged', handler);
                }
            },

            storage: {
                get: function (key) {
                    return invoke('storage.get', { key: key });
                },
                set: function (key, value) {
                    return invoke('storage.set', { key: key, value: value });
                },
                remove: function (key) {
                    return invoke('storage.remove', { key: key });
                },
                getAll: function () {
                    return invoke('storage.getAll', {});
                },
                clear: function () {
                    return invoke('storage.clear', {});
                }
            },

            paths: {
                get: function () {
                    return invoke('paths.get', {});
                }
            },

            shell: {
                openPath: function (path) {
                    return invoke('shell.openPath', { path: path });
                },
                openExternal: function (url) {
                    return invoke('shell.openExternal', { url: url });
                }
            },

            webview: {
                /**
                 * 在应用内打开 SSO 登录窗口（专用持久 WebView profile）。
                 * 系统浏览器登录产生的 Cookie 落在浏览器里，xtool.http
                 * 永远拿不到；在应用内登录后用 ssoCookies() 读回。
                 */
                ssoLogin: function (url) {
                    return invoke('webview.ssoLogin', { url: url });
                },
                /**
                 * 读取 SSO profile 中的 Cookie 头字符串。
                 * all=true 返回整个 jar（网关校验的 Cookie 跨多个域，
                 * 按域过滤会缺项）；默认只返回匹配 url 域的 Cookie。
                 */
                ssoCookies: function (url, all) {
                    return invoke('webview.ssoCookies', { url: url, all: !!all });
                }
            },

            notify: function (options) {
                return invoke('notify', options || {});
            },

            fs: {
                readFile: function (path, options) {
                    return invoke('fs.readFile', Object.assign({ path: path }, options || {}));
                },
                writeFile: function (path, data, options) {
                    return invoke('fs.writeFile',
                        Object.assign({ path: path, data: data }, options || {}));
                },
                stat: function (path) {
                    return invoke('fs.stat', { path: path });
                },
                list: function (path) {
                    return invoke('fs.list', { path: path });
                },
                mkdir: function (path) {
                    return invoke('fs.mkdir', { path: path });
                },
                remove: function (path) {
                    return invoke('fs.remove', { path: path });
                },
                requestAccess: function (path, mode, options) {
                    return invoke('fs.requestAccess',
                        Object.assign({ path: path, mode: mode }, options || {}));
                },
                pickFile: function (options) {
                    return invoke('fs.pickFile', options || {});
                },
                pickDirectory: function (options) {
                    return invoke('fs.pickDirectory', options || {});
                },
                listGrants: function () {
                    return invoke('fs.listGrants', {});
                },
                relinquish: function (path) {
                    return invoke('fs.relinquish', { path: path });
                }
            },

            http: {
                /**
                 * Send an HTTP(S) request. Options:
                 *   url, method, headers, body, timeout
                 *   insecure     – skip TLS certificate verification (self-signed intranet)
                 *   rawResponse  – resolve with {status, body, json, headers} even for 4xx/5xx
                 */
                request: function (options) {
                    return invoke('http.request', options || {});
                },
                downloadFile: function (url, path, options) {
                    return invoke('http.downloadFile',
                        Object.assign({ url: url, path: path }, options || {}));
                }
            },

            mysql: {
                /**
                 * Run SQL against a MySQL/MariaDB server through the local mysql
                 * client. Requires the "database" permission. Password is passed
                 * to the child process through MYSQL_PWD, never on its command line.
                 */
                query: function (options) {
                    return invoke('mysql.query', options || {});
                }
            },

            mcp: {
                /**
                 * 注册一个 MCP 工具，暴露给外部 agent（Cursor 等）。
                 * options.name        — 工具短名（必填，不含 '/'）
                 * options.description — 描述
                 * options.inputSchema — JSON Schema 对象
                 * options.handler     — async function(args) → result object
                 */
                registerTool: function (options) {
                    options = options || {};
                    if (typeof options.handler === 'function') {
                        mcpHandlers[options.name] = options.handler;
                    }
                    return invoke('mcp.registerTool', {
                        name: options.name,
                        description: options.description || '',
                        inputSchema: options.inputSchema || {}
                    });
                },
                unregisterTool: function (name) {
                    delete mcpHandlers[name];
                    return invoke('mcp.unregisterTool', { name: name });
                },
                listMyTools: function () {
                    return invoke('mcp.listMyTools', {});
                }
            }
    };

    /* The API surface is available synchronously; calls made before the
     * QWebChannel handshake complete are queued and flushed on setup(). */
    window.xtool = api;

    function handshake() {
        if (window.qt && window.qt.webChannelTransport && typeof QWebChannel === 'function') {
            new QWebChannel(window.qt.webChannelTransport, setup);
        } else {
            console.error('[xtool] qt.webChannelTransport/QWebChannel unavailable; ' +
                          'bridge calls stay queued');
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', handshake);
    } else {
        handshake();
    }
})();
