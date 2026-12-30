/**
 * xtool web plugin API — TypeScript definitions (API v1).
 *
 * The runtime injects `window.xtool` before any page script runs. A "ready"
 * event fires once the bridge handshake completes:
 *
 *   xtool.on('ready', () => { ... });
 *   // or: window.addEventListener('xtoolready', () => { ... })
 */

declare namespace XTool {
    interface AppInfo {
        name: string;
        version: string;
        platform: string;
        osVersion: string;
    }

    interface ThemeInfo {
        /** 'dark' | 'light' */
        scheme: string;
        /** True when the plugin page inherits host surface/opacity settings. */
        inheritHost: boolean;
        colors: Record<string, string>;
    }

    interface PanelEnterContext {
        /** 'hotkey' | 'list' | 'agent' | 'command' */
        source: string;
        args?: Record<string, unknown>;
    }

    interface ClipboardImage {
        /** Base64 payload without data: prefix. */
        base64: string;
        format: 'png' | 'jpeg';
        width?: number;
        height?: number;
    }

    interface FsReadOptions {
        /** 'text' (default) | 'base64' */
        encoding?: string;
        /** Raw byte offset to start reading from (large binary chunk reads). */
        offset?: number;
        /** Max raw bytes to read; omit to read the whole (remaining) file. */
        length?: number;
    }

    interface FsWriteOptions {
        /** 'text' (default) | 'base64' */
        encoding?: string;
        /** Append instead of truncating (chunked binary uploads). */
        append?: boolean;
    }

    interface FsStat {
        path: string;
        isFile: boolean;
        isDirectory: boolean;
        size: number;
        modifiedMs: number;
    }

    interface FsEntry {
        name: string;
        path: string;
        isFile: boolean;
        isDirectory: boolean;
        size: number;
    }

    type FsAccessMode = 'read' | 'write' | 'readwrite';

    interface FsRequestAccessOptions {
        /** 'once' (default) | 'session' | 'permanent' */
        persist?: string;
        reason?: string;
    }

    interface FsPickOptions {
        mode?: FsAccessMode;
        persist?: string;
        title?: string;
        /** Start-directory suggestion shown in the native dialog. */
        defaultPath?: string;
        /** File-picker name filters, e.g. ['Images (*.png *.jpg)']. */
        filters?: string[];
    }

    interface FsGrant {
        path: string;
        mode: FsAccessMode;
        recursive: boolean;
        /** 'manifest' | 'picker' | 'request' */
        source: string;
        /** 'permanent' | 'session' | 'once' */
        persist: string;
    }

    interface HttpRequestOptions {
        url: string;
        /** default 'GET' */
        method?: string;
        headers?: Record<string, string>;
        /** string or base64 (when bodyIsBase64) */
        body?: string;
        bodyIsBase64?: boolean;
        /** milliseconds, default 30000 */
        timeout?: number;
        /** 'text' (default) | 'json' | 'arraybuffer' */
        responseType?: string;
        /** Skip TLS certificate verification (self-signed intranet certs). */
        insecure?: boolean;
        /** Resolve with status/body/json/headers even for 4xx/5xx responses. */
        rawResponse?: boolean;
    }

    interface HttpResponse {
        status: number;
        statusText: string;
        headers: Record<string, string>;
        /** Shape depends on responseType: string / object / { base64 } */
        body: unknown;
    }

    type MysqlCell = string | null;

    interface MysqlQueryOptions {
        host: string;
        /** default 3306 */
        port?: number;
        username: string;
        password?: string;
        /** Default schema for this query (optional). */
        database?: string;
        sql: string;
        /** Query timeout in milliseconds, default 120000. */
        timeoutMs?: number;
    }

    interface DbQueryOptions extends MysqlQueryOptions {
        /** default 5432 for postgres */
        port?: number;
    }

    interface DbCommandOptions {
        host: string;
        /** default 6379 (redis) / 27017 (mongo) */
        port?: number;
        username?: string;
        password?: string;
        /** Redis db index or MongoDB database name. */
        database?: string | number;
        /** MongoDB authentication database (default admin). */
        authSource?: string;
        /** Redis command words / mongosh expression. */
        command: string | string[];
        timeoutMs?: number;
    }

    interface MysqlResultSet {
        statement?: string;
        columns: string[];
        rows: MysqlCell[][];
    }

    interface MysqlQueryResult {
        success: boolean;
        resultSets: MysqlResultSet[];
        message: string;
        warnings: string;
    }

    // ---------- MCP ----------

    interface McpToolInputSchema {
        type: string;
        properties?: Record<string, unknown>;
        required?: string[];
        [key: string]: unknown;
    }

    interface McpToolInfo {
        /** Short name, e.g. "query_fat_db" */
        name: string;
        /** Fully qualified name, e.g. "webplugin/fat-db-web/query_fat_db" */
        qualifiedName: string;
        description: string;
        inputSchema: McpToolInputSchema;
    }

    interface McpRegisterOptions {
        /** Short tool name (no '/'). Must be unique within this plugin. */
        name: string;
        /** Human/agent-readable description. */
        description: string;
        /** JSON Schema for the tool's input arguments. */
        inputSchema: McpToolInputSchema;
        /** Handler invoked when the tool is called. Must return a JSON-serializable object. */
        handler: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
    }

    interface NotifyOptions {
        title: string;
        body?: string;
        /** Optional stable id so later notifications replace this one. */
        tag?: string;
    }

    interface PanelSize {
        width: number;
        height: number;
    }

    /** Structured bridge error; also exposed as .code/.permission on the Error. */
    interface BridgeError {
        code: string;
        message: string;
        permission?: string;
    }

    interface Unsubscribe {
        (): void;
    }
}

/**
 * Event names accepted by on()/once():
 *   'ready'             — bridge handshake finished (fires immediately when late-subscribed)
 *   'theme.onChanged'   — XTool.ThemeInfo
 *   'panel.onEnter'     — XTool.PanelEnterContext
 *   'panel.onLeave'     — {}
 *   'clipboard.onChanged' — { text: string }
 */
declare const xtool: {
    version: string;
    /** Low-level escape hatch: invoke any bridge method by name. */
    invoke(method: string, params?: Record<string, unknown>): Promise<unknown>;
    on(event: string, handler: (payload: any) => void): XTool.Unsubscribe;
    once(event: string, handler: (payload: any) => void): XTool.Unsubscribe;

    app: {
        getInfo(): Promise<XTool.AppInfo>;
    };

    theme: {
        get(): Promise<XTool.ThemeInfo>;
        onChanged(handler: (theme: XTool.ThemeInfo) => void): XTool.Unsubscribe;
        /** Opt out of host background/opacity inheritance for this plugin. */
        setInherited(inherited: boolean): Promise<void>;
        /**
         * Switch the host window's global light/dark theme.
         * Requires `theme.controlHost` in plugin.json.
         */
        setHostScheme(scheme: 'dark' | 'light'): Promise<void>;
        /**
         * Recolor this plugin window's native title bar only.
         * Requires `theme.controlFrame` in plugin.json. Host theme untouched.
         */
        setWindowFrameDark(dark: boolean): Promise<void>;
    };

    panel: {
        /** Bring this plugin's host window to the foreground (raise + activate). */
        focus(): Promise<void>;
        setSize(width: number, height: number): Promise<void>;
        hide(): Promise<void>;
        /**
         * When enabled, pressing Escape anywhere in the plugin window closes
         * it (host-level shortcut; the page no longer receives the key).
         */
        setEscClosesWindow(enabled: boolean): Promise<void>;
        /** Open (or raise) the floating Chromium DevTools window for this plugin. */
        openDevTools(): Promise<void>;
        /** Close the DevTools window if it is open. */
        closeDevTools(): Promise<void>;
        onEnter(handler: (ctx: XTool.PanelEnterContext) => void): XTool.Unsubscribe;
        onLeave(handler: () => void): XTool.Unsubscribe;
    };

    clipboard: {
        readText(): Promise<string>;
        writeText(text: string): Promise<void>;
        readImage(): Promise<XTool.ClipboardImage | null>;
        writeImage(image: XTool.ClipboardImage): Promise<void>;
        onChanged(handler: (payload: { text: string }) => void): XTool.Unsubscribe;
    };

    webview: {
        /**
         * Open the in-app SSO login window (persistent isolated WebView
         * profile). Resolves when the window has been opened; poll
         * ssoCookies() afterwards to wait for the login result.
         */
        ssoLogin(url: string): Promise<{ opened: boolean; alreadyOpen: boolean }>;
        /**
         * Read the SSO profile cookie header. all=true returns the whole jar;
         * all=false (default) limits the cookie string to the url's domain.
         */
        ssoCookies(url: string, all?: boolean): Promise<{ cookie: string }>;
    };

    storage: {
        get<T = unknown>(key: string): Promise<T | null>;
        set(key: string, value: unknown): Promise<void>;
        remove(key: string): Promise<void>;
        getAll(): Promise<Record<string, unknown>>;
        clear(): Promise<void>;
    };

    paths: {
        get(): Promise<{
            pluginData: string;
            pluginTemp: string;
            packageRoot: string;
        }>;
    };

    shell: {
        openPath(path: string): Promise<void>;
        openExternal(url: string): Promise<void>;
    };

    /** System notification; options: XTool.NotifyOptions. */
    notify(options: XTool.NotifyOptions): Promise<void>;

    fs: {
        /**
         * Path rules:
         *  - relative paths (e.g. "demo.txt", ".", "sub/x") anchor at the
         *    plugin-private data sandbox (see paths.get().pluginData), which is
         *    always readable/writable; "../" escapes are rejected;
         *  - "~" and absolute paths require a matching fs.roots declaration or
         *    a user grant (requestAccess / picker).
         */
        readFile(path: string, options?: XTool.FsReadOptions): Promise<string>;
        writeFile(path: string, data: string, options?: XTool.FsWriteOptions): Promise<void>;
        stat(path: string): Promise<XTool.FsStat>;
        list(path: string): Promise<XTool.FsEntry[]>;
        mkdir(path: string): Promise<void>;
        remove(path: string): Promise<void>;
        requestAccess(path: string, mode: XTool.FsAccessMode,
                      options?: XTool.FsRequestAccessOptions): Promise<void>;
        pickFile(options?: XTool.FsPickOptions): Promise<string | null>;
        pickDirectory(options?: XTool.FsPickOptions): Promise<string | null>;
        listGrants(): Promise<XTool.FsGrant[]>;
        relinquish(path: string): Promise<void>;
    };

    http: {
        request(options: XTool.HttpRequestOptions): Promise<XTool.HttpResponse>;
        downloadFile(url: string, path: string, options?: {
            headers?: Record<string, string>;
            onProgress?: (received: number, total: number) => void;
        }): Promise<void>;
    };

    /**
     * Direct MySQL/MariaDB access through the local mysql command-line client.
     * Requires the "database" permission in plugin.json. The database server
     * is connected using the supplied host/port/account/password; passwords
     * are sent to the child process through MYSQL_PWD, not on the command line.
     */
    mysql: {
        query(options: XTool.MysqlQueryOptions): Promise<XTool.MysqlQueryResult>;
    };

    /** Direct PostgreSQL access via psql (requires "database" permission and XTOOL_PSQL/psql). */
    postgres: {
        query(options: XTool.DbQueryOptions): Promise<XTool.MysqlQueryResult>;
    };
    /** Redis command via native RESP client (requires "database" permission). */
    redis: {
        command(options: XTool.DbCommandOptions): Promise<XTool.MysqlQueryResult>;
    };
    /** MongoDB expression via mongosh (requires "database" permission). */
    mongo: {
        command(options: XTool.DbCommandOptions): Promise<XTool.MysqlQueryResult>;
    };

    /**
     * MCP (Model Context Protocol) tool registration.
     *
     * Registered tools are exposed to xtool's AI assistant and any external
     * MCP client connected to the xtool gateway (e.g. Cursor).
     *
     * Tool names are automatically prefixed:  webplugin/<pluginId>/<name>
     * Tools are removed when the plugin page is closed or refreshed.
     */
    mcp: {
        /**
         * Register an MCP tool. The handler runs in the plugin page's JS
         * context and receives the parsed arguments object.
         *
         * Example:
         *   await xtool.mcp.registerTool({
         *       name: 'query_db',
         *       description: 'Run a read-only SQL query',
         *       inputSchema: { type: 'object', properties: { sql: { type: 'string' } }, required: ['sql'] },
         *       handler: async (args) => ({ rows: await runQuery(args.sql) }),
         *   });
         */
        registerTool(options: XTool.McpRegisterOptions): Promise<{ qualifiedName: string }>;

        /** Unregister a previously registered tool by short name. */
        unregisterTool(name: string): Promise<{ removed: boolean }>;

        /** List all tools currently registered by this plugin. */
        listMyTools(): Promise<{ tools: XTool.McpToolInfo[] }>;
    };
};

interface Window {
    xtool: typeof xtool;
    /** Dispatched after the bridge handshake, alongside the 'ready' event. */
    addEventListener(type: 'xtoolready', listener: () => void, options?: boolean | AddEventListenerOptions): void;
}
