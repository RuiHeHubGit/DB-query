/* Generic website-backed database connector.
 *
 * A site is configured with JSON. Declarative request/response mappings cover
 * simple HTTP APIs; optional JS hook functions cover SSO/session checks,
 * permission exchanges and response formats that need arbitrary code.
 *
 * Site JSON overview:
 *   id, name, baseUrl, timeoutMs
 *   connectionFields: [{key, label, type, required, default, placeholder}]
 *   auth: {mode: "none"|"cookie"|"sso", loginUrl, cookieUrl, cookieAll,
 *          headers, cookieField, cookie, sessionCheck}
 *   operations: { query|listDatabases|schema|test: {request, response} }
 *   hooks: { query|listDatabases|schema|test|ensureAuth: "async function(ctx, input) {...}" }
 *
 * Hook result conventions:
 *   query          -> {resultSets:[{columns, rows}], message, warnings}
 *   listDatabases  -> ["db1", ...] or {databases:[...]}
 *   schema         -> {tables:[{name, columns:[{name, type, comment}]}]}
 *   test           -> {ok, message} or true
 *   ensureAuth     -> cookie string (or set ctx.setCookie(cookie))
 */
(function (global) {
  'use strict';

  var SITE_HOOKS = ['query', 'listDatabases', 'schema', 'test', 'ensureAuth'];
  var SECRET_FIELD_RE = /(pass|pwd|secret|token|cookie|authorization)/i;

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function pickPath(obj, path) {
    if (path === undefined || path === null || path === '') {
      return obj;
    }
    if (Array.isArray(path)) {
      return path.reduce(function (cur, key) {
        return (cur === null || cur === undefined) ? undefined : cur[key];
      }, obj);
    }
    var text = String(path).trim();
    if (text.charAt(0) === '$') {
      text = text.slice(1);
    }
    var parts = text.match(/[^.[\]]+/g) || [];
    var cur = obj;
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined) {
        return undefined;
      }
      cur = cur[parts[i]];
    }
    return cur;
  }

  function resolvePlaceholder(expr, vars) {
    var key = String(expr || '').trim();
    if (key.indexOf('vars.') === 0) {
      key = key.slice(5);
    }
    // Optional "path | fallback" syntax for request templates.
    var bar = key.indexOf('|');
    var fallback;
    if (bar >= 0) {
      fallback = key.slice(bar + 1).trim();
      key = key.slice(0, bar).trim();
      if ((fallback.charAt(0) === '"' && fallback.charAt(fallback.length - 1) === '"') ||
          (fallback.charAt(0) === "'" && fallback.charAt(fallback.length - 1) === "'")) {
        fallback = fallback.slice(1, -1);
      }
    }
    var value = pickPath(vars, key);
    return value === undefined ? fallback : value;
  }

  function asTemplateString(value) {
    if (value === null || value === undefined) {
      return '';
    }
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'object') {
      try { return JSON.stringify(value); } catch (e) { return String(value); }
    }
    return String(value);
  }

  function renderTemplate(value, vars) {
    if (typeof value === 'string') {
      var exact = value.match(/^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/);
      if (exact) {
        return resolvePlaceholder(exact[1], vars);
      }
      return value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, function (_, expr) {
        return asTemplateString(resolvePlaceholder(expr, vars));
      });
    }
    if (Array.isArray(value)) {
      return value.map(function (item) { return renderTemplate(item, vars); });
    }
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (key) {
        out[key] = renderTemplate(value[key], vars);
      });
      return out;
    }
    return value;
  }

  function compileHook(site, name) {
    var code = site && site.hooks && site.hooks[name];
    if (code === undefined || code === null || code === '') {
      return null;
    }
    if (typeof code === 'function') {
      return code;
    }
    if (typeof code !== 'string') {
      throw new Error('hook "' + name + '" 必须是函数或函数源码字符串');
    }
    var fn;
    try {
      fn = new Function('return (' + code + ');')();
    } catch (e) {
      throw new Error('hook "' + name + '" 语法错误：' + (e && e.message ? e.message : e));
    }
    if (typeof fn !== 'function') {
      throw new Error('hook "' + name + '" 必须是函数表达式，例如 async function(ctx, input) { ... }');
    }
    return fn;
  }

  function normalizeConnectionField(field, index) {
    if (!field || typeof field !== 'object') {
      throw new Error('connectionFields[' + index + '] 必须是对象');
    }
    var key = String(field.key || '').trim();
    if (!key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error('connectionFields[' + index + '].key 非法');
    }
    return {
      key: key,
      label: String(field.label || key),
      type: String(field.type || 'text'),
      required: !!field.required,
      default: field.default === undefined ? '' : field.default,
      placeholder: String(field.placeholder || ''),
      hint: String(field.hint || '')
    };
  }

  function normalizeSiteConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('site 配置必须是对象');
    }
    var site = JSON.parse(JSON.stringify(raw));
    site.id = String(site.id || '').trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(site.id)) {
      throw new Error('site.id 必填，只能包含小写字母、数字、下划线和短横线');
    }
    site.name = String(site.name || site.id).trim();
    site.baseUrl = String(site.baseUrl || '').trim();
    if (site.baseUrl && !/^https?:\/\//i.test(site.baseUrl)) {
      throw new Error('site.baseUrl 必须以 http(s):// 开头');
    }
    site.timeoutMs = Number(site.timeoutMs) || 30000;
    site.connectionFields = (Array.isArray(site.connectionFields) ? site.connectionFields : [])
      .map(normalizeConnectionField);
    var fieldKeys = {};
    site.connectionFields.forEach(function (field) {
      if (fieldKeys[field.key]) {
        throw new Error('connectionFields 中的 key 重复：' + field.key);
      }
      fieldKeys[field.key] = true;
    });
    site.auth = (site.auth && typeof site.auth === 'object') ? site.auth : { mode: 'none' };
    site.auth.mode = String(site.auth.mode || 'none').toLowerCase();
    if (['none', 'cookie', 'sso'].indexOf(site.auth.mode) < 0) {
      throw new Error('site.auth.mode 仅支持 none / cookie / sso');
    }
    if (!site.auth.loginUrl && site.auth.mode === 'sso') {
      site.auth.loginUrl = site.baseUrl;
    }
    site.operations = (site.operations && typeof site.operations === 'object') ? site.operations : {};
    site.hooks = (site.hooks && typeof site.hooks === 'object') ? site.hooks : {};
    Object.keys(site.hooks).forEach(function (name) {
      if (SITE_HOOKS.indexOf(name) < 0) {
        throw new Error('未知 hook：' + name + '（仅支持 ' + SITE_HOOKS.join(' / ') + '）');
      }
      site.hooks[name] = String(site.hooks[name]);
      compileHook(site, name);
    });
    if (!site.hooks.query && !site.operations.query) {
      throw new Error('site 必须提供 hooks.query 或 operations.query');
    }
    return site;
  }

  function isValidConfigObject(raw) {
    try {
      normalizeSiteConfig(raw);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }

  function mergeHeaders(base, extra) {
    var out = {};
    if (base) {
      Object.keys(base).forEach(function (key) { out[key] = base[key]; });
    }
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        var found = Object.keys(out).find(function (k) { return k.toLowerCase() === key.toLowerCase(); });
        if (found) {
          out[found] = extra[key];
        } else {
          out[key] = extra[key];
        }
      });
    }
    return out;
  }

  function hasHeader(headers, name) {
    return Object.keys(headers || {}).some(function (key) { return key.toLowerCase() === name.toLowerCase(); });
  }

  function resolveUrl(site, url, query) {
    var raw = String(url || '');
    if (!/^https?:\/\//i.test(raw)) {
      raw = String(site.baseUrl || '').replace(/\/+$/, '') + '/' + raw.replace(/^\/+/, '');
    }
    if (query && typeof query === 'object') {
      var params = [];
      Object.keys(query).forEach(function (key) {
        var value = query[key];
        if (value === undefined || value === null) {
          return;
        }
        if (Array.isArray(value)) {
          value.forEach(function (item) { params.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(item))); });
        } else {
          params.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
        }
      });
      if (params.length) {
        raw += (raw.indexOf('?') >= 0 ? '&' : '?') + params.join('&');
      }
    }
    return raw;
  }

  function siteVars(site, connection, cookie, input) {
    return {
      baseUrl: site.baseUrl || '',
      cookie: cookie || '',
      connection: (connection && connection.fields) || {},
      fields: (connection && connection.fields) || {},
      input: input || {},
      site: { id: site.id, name: site.name }
    };
  }

  function authHeadersFor(site, vars, cookie) {
    var headers = renderTemplate(site.auth && site.auth.headers ? site.auth.headers : {}, vars);
    if (!headers || typeof headers !== 'object') {
      headers = {};
    }
    var cookieValue = cookie || vars.cookie || '';
    if (cookieValue && !hasHeader(headers, 'cookie')) {
      headers.Cookie = cookieValue;
    }
    return headers;
  }

  function buildRequest(site, template, vars, cookie) {
    var tpl = (template && typeof template === 'object') ? template : {};
    var req = tpl.request && typeof tpl.request === 'object' ? tpl.request : tpl;
    var rendered = renderTemplate(req, vars);
    var method = String(rendered.method || 'GET').toUpperCase();
    var url = rendered.url || rendered.path || '';
    if (!url) {
      throw new Error('请求模板缺少 url/path');
    }
    var headers = mergeHeaders(
      authHeadersFor(site, vars, cookie),
      rendered.headers && typeof rendered.headers === 'object' ? rendered.headers : {}
    );
    var body = rendered.body;
    if (body && typeof body === 'object' && !(body instanceof ArrayBuffer)) {
      if (!hasHeader(headers, 'content-type')) {
        headers['Content-Type'] = 'application/json;charset=UTF-8';
      }
      body = JSON.stringify(body);
    }
    return {
      url: resolveUrl(site, url, rendered.query),
      method: method,
      headers: headers,
      body: body,
      timeout: Number(rendered.timeout || rendered.timeoutMs || site.timeoutMs) || 30000
    };
  }

  async function fetchSite(site, options) {
    if (!global.xtool || !global.xtool.http || typeof global.xtool.http.request !== 'function') {
      throw new Error('当前 xtool 不支持 xtool.http.request');
    }
    var opts = options || {};
    var headers = opts.headers && typeof opts.headers === 'object' ? opts.headers : {};
    var body = opts.body;
    if (body && typeof body === 'object' && !(body instanceof ArrayBuffer)) {
      if (!hasHeader(headers, 'content-type')) {
        headers = mergeHeaders(headers, { 'Content-Type': 'application/json;charset=UTF-8' });
      }
      body = JSON.stringify(body);
    }
    var request = {
      url: resolveUrl(site, opts.url || opts.path || '', opts.query),
      method: String(opts.method || 'GET').toUpperCase(),
      headers: headers,
      timeout: Number(opts.timeout || opts.timeoutMs || site.timeoutMs) || 30000
    };
    if (body !== undefined && body !== null) {
      request.body = typeof body === 'string' ? body : String(body);
    }
    var res;
    try {
      res = await global.xtool.http.request(request);
    } catch (e) {
      throw new Error('网站请求失败：' + (e && e.message ? e.message : e));
    }
    var text = typeof res.body === 'string' ? res.body : '';
    var data = res.json;
    if (data === undefined && text) {
      try { data = JSON.parse(text); } catch (e) { data = undefined; }
    }
    return {
      status: Number(res.status) || 0,
      headers: res.headers || {},
      text: text,
      json: data
    };
  }

  function statusIsOk(status, expected) {
    if (Array.isArray(expected)) {
      return expected.map(Number).indexOf(Number(status)) >= 0;
    }
    if (typeof expected === 'number') {
      return Number(status) === expected;
    }
    if (typeof expected === 'string' && /^\d+$/.test(expected)) {
      return Number(status) === Number(expected);
    }
    return Number(status) >= 200 && Number(status) < 300;
  }

  function responseErrorText(responseMap, data, fallback) {
    if (responseMap && responseMap.errorPath) {
      var value = pickPath(data, responseMap.errorPath);
      if (value !== undefined && value !== null && value !== '') {
        return String(value);
      }
    }
    return fallback;
  }

  function normalizeColumns(columns) {
    if (!Array.isArray(columns)) {
      return [];
    }
    return columns.map(function (column) {
      if (column && typeof column === 'object') {
        return String(column.name || column.field || column.column || '');
      }
      return String(column);
    });
  }

  function normalizeRows(rows, columns) {
    if (!Array.isArray(rows)) {
      return { columns: Array.isArray(columns) ? columns : [], rows: [] };
    }
    var cols = columns && columns.length ? columns : null;
    if (!cols && rows.length && rows[0] && typeof rows[0] === 'object' && !Array.isArray(rows[0])) {
      cols = Object.keys(rows[0]);
    }
    if (!cols) {
      if (rows.length && Array.isArray(rows[0])) {
        cols = rows[0].map(function (_, i) { return 'col' + (i + 1); });
      } else {
        cols = [];
      }
    }
    return {
      columns: cols,
      rows: rows.map(function (row) {
        if (Array.isArray(row)) {
          return cols.length ? cols.map(function (_, i) { return i < row.length ? row[i] : null; }) : row.slice();
        }
        if (row && typeof row === 'object') {
          return cols.map(function (col) { return row[col] === undefined ? null : row[col]; });
        }
        return [row];
      })
    };
  }

  function normalizeResultSets(raw) {
    if (raw && Array.isArray(raw.resultSets)) {
      return raw.resultSets.map(function (set) {
        var norm = normalizeRows(set.rows || [], normalizeColumns(set.columns || []));
        return {
          statement: set.statement ? String(set.statement) : '',
          columns: norm.columns,
          rows: norm.rows
        };
      });
    }
    // Compatibility with a single old-style result object.
    if (raw && Array.isArray(raw.result)) {
      return raw.result.map(function (set) {
        var columns = normalizeColumns(set.columnKeys || set.columns || []);
        var norm = normalizeRows(set.rows || [], columns);
        return {
          statement: set.sql ? String(set.sql) : '',
          columns: norm.columns,
          rows: norm.rows
        };
      });
    }
    if (raw && (Array.isArray(raw.columns) || Array.isArray(raw.rows))) {
      var norm = normalizeRows(raw.rows || [], normalizeColumns(raw.columns || []));
      return [{ statement: raw.sql ? String(raw.sql) : '', columns: norm.columns, rows: norm.rows }];
    }
    return [];
  }

  function normalizeQueryResult(raw) {
    var resultSets = normalizeResultSets(raw);
    if (!resultSets.length && raw && (raw.success === false || raw.error)) {
      throw new Error(String(raw.error || raw.message || '网站查询失败'));
    }
    return {
      resultSets: resultSets,
      message: raw && raw.message ? String(raw.message) : '',
      warnings: raw && raw.warnings ? String(raw.warnings) : ''
    };
  }

  function hookError(name, e) {
    return new Error('site hook "' + name + '" 执行失败：' + (e && e.message ? e.message : e));
  }

  function createContext(site, connection) {
    var fields = (connection && connection.fields) || {};
    var auth = site.auth || {};
    var authResolved = false;
    var authResolving = false;
    var authPromise = null;
    var cookie = '';
    if (auth.mode === 'cookie') {
      cookie = String(fields[auth.cookieField || 'cookie'] || auth.cookie || '');
    }

    async function login(rawUrl) {
      if (!global.xtool || !global.xtool.webview || typeof global.xtool.webview.ssoLogin !== 'function') {
        throw new Error('当前 xtool 不支持应用内 SSO 登录');
      }
      var url = rawUrl || auth.loginUrl || site.baseUrl;
      if (!url) {
        throw new Error('site.auth.loginUrl 未配置');
      }
      notify('已打开 SSO 登录窗口，请完成登录…', 'info');
      await global.xtool.webview.ssoLogin(url);
    }

    async function readSsoCookie() {
      if (!global.xtool || !global.xtool.webview || typeof global.xtool.webview.ssoCookies !== 'function') {
        return '';
      }
      var url = auth.cookieUrl || site.baseUrl;
      var all = auth.cookieAll !== false;
      try {
        var res = await global.xtool.webview.ssoCookies(url, all);
        if (res && typeof res.cookie === 'string') {
          return res.cookie;
        }
        if (typeof res === 'string') {
          return res;
        }
      } catch (e) {
        console.warn('[site] ssoCookies failed', e);
      }
      return '';
    }

    function checkConfig() {
      var check = auth.sessionCheck;
      if (!check || typeof check !== 'object') {
        return null;
      }
      var req = check.request && typeof check.request === 'object' ? check.request : check;
      var response = check.response && typeof check.response === 'object' ? check.response : check;
      return { request: req, response: response };
    }

    async function checkSession(cookieValue) {
      var check = checkConfig();
      if (!check) {
        return true;
      }
      var vars = siteVars(site, connection, cookieValue, {});
      var opts = buildRequest(site, check.request, vars, cookieValue);
      var res;
      try {
        res = await fetchSite(site, opts);
      } catch (e) {
        return false;
      }
      var cfg = check.response || {};
      if (!statusIsOk(res.status, cfg.expectStatus || cfg.successStatus)) {
        return false;
      }
      if (cfg.successPath) {
        var value = pickPath(res.json !== undefined ? res.json : res.text, cfg.successPath);
        if (cfg.successValue !== undefined) {
          return value === cfg.successValue;
        }
        return !!value;
      }
      return true;
    }

    async function ensureAuth(force) {
      if (authResolved && !force) {
        return cookie;
      }
      if (authResolving) {
        return cookie;
      }
      if (authPromise) {
        return authPromise;
      }
      authPromise = (async function () {
        authResolving = true;
        try {
        if (site.hooks && site.hooks.ensureAuth) {
          var fn = compileHook(site, 'ensureAuth');
          var result;
          try {
            result = await fn(ctx, { siteId: site.id, connectionId: connection && connection.id });
          } catch (e) {
            throw hookError('ensureAuth', e);
          }
          if (typeof result === 'string' && result) {
            cookie = result;
          } else if (result && typeof result.cookie === 'string') {
            cookie = result.cookie;
          }
          authResolved = true;
          return cookie;
        }
        var mode = String(auth.mode || 'none').toLowerCase();
        if (mode === 'none') {
          authResolved = true;
          return cookie;
        }
        if (mode === 'cookie') {
          cookie = String(fields[auth.cookieField || 'cookie'] || auth.cookie || cookie || '');
          authResolved = true;
          return cookie;
        }
        if (mode !== 'sso') {
          throw new Error('未知的 site.auth.mode：' + mode);
        }
        if (!global.xtool || !global.xtool.webview ||
            typeof global.xtool.webview.ssoCookies !== 'function') {
          throw new Error('当前 xtool 不支持应用内 SSO 登录');
        }
        if (!cookie) {
          cookie = await readSsoCookie();
        }
        if (cookie && await checkSession(cookie)) {
          authResolved = true;
          return cookie;
        }
        var hadCookie = cookie;
        await login();
        var deadline = Date.now() + (Number(auth.loginTimeoutMs) || 180000);
        var lastCookie = hadCookie;
        while (Date.now() < deadline) {
          await sleep(600);
          var candidate = await readSsoCookie();
          if (!candidate) {
            continue;
          }
          if (checkConfig()) {
            if (await checkSession(candidate)) {
              cookie = candidate;
              authResolved = true;
              return cookie;
            }
          } else if (!hadCookie || candidate !== lastCookie) {
            cookie = candidate;
            authResolved = true;
            return cookie;
          }
          lastCookie = candidate;
        }
        throw new Error('SSO 登录超时，请检查登录窗口或 site.auth 配置');
        } finally {
          authResolving = false;
        }
      })();
      try {
        return await authPromise;
      } finally {
        authPromise = null;
      }
    }

    async function rawHttp(options) {
      return fetchSite(site, options || {});
    }

    async function http(options) {
      var cookieValue = authResolving ? cookie : await ensureAuth();
      var vars = siteVars(site, connection, cookieValue, {});
      var resolved = renderTemplate(options || {}, vars);
      var headers = mergeHeaders(authHeadersFor(site, vars, cookieValue),
        resolved.headers && typeof resolved.headers === 'object' ? resolved.headers : {});
      resolved.headers = headers;
      return fetchSite(site, resolved);
    }

    var ctx = {
      site: site,
      connection: connection || {},
      fields: fields,
      baseUrl: site.baseUrl || '',
      get cookie() { return cookie; },
      setCookie: function (value) { cookie = String(value || ''); },
      ensureAuth: ensureAuth,
      login: login,
      ssoLogin: login,
      readSsoCookie: readSsoCookie,
      ssoCookies: async function (url, all) {
        if (!global.xtool || !global.xtool.webview || typeof global.xtool.webview.ssoCookies !== 'function') {
          return '';
        }
        var res = await global.xtool.webview.ssoCookies(url || auth.cookieUrl || site.baseUrl, all !== false);
        return res && typeof res.cookie === 'string' ? res.cookie : (typeof res === 'string' ? res : '');
      },
      http: http,
      rawHttp: rawHttp,
      read: rawHttp,
      pick: pickPath,
      sleep: sleep,
      notify: notify
    };
    return ctx;
  }

  function notify(message, level) {
    try {
      if (typeof global.dbQuerySiteNotify === 'function') {
        global.dbQuerySiteNotify(String(message || ''), level || 'info');
      }
    } catch (e) { /* notification is optional */ }
  }

  function declarativeQuery(site, connection, op, input, cookie) {
    var vars = siteVars(site, connection, cookie, input || {});
    var request = buildRequest(site, op, vars, cookie);
    return fetchSite(site, request).then(function (res) {
      var cfg = op.response || {};
      if (!statusIsOk(res.status, cfg.successStatus || cfg.expectStatus)) {
        throw new Error(responseErrorText(cfg, res.json !== undefined ? res.json : res.text,
          'HTTP ' + res.status));
      }
      var data = res.json !== undefined ? res.json : res.text;
      if (cfg.successPath) {
        var ok = pickPath(data, cfg.successPath);
        if (cfg.successValue !== undefined) {
          ok = ok === cfg.successValue;
        } else {
          ok = !!ok;
        }
        if (!ok) {
          throw new Error(responseErrorText(cfg, data, '网站返回执行失败'));
        }
      }
      var rows = pickPath(data, cfg.rowsPath || cfg.rows || '');
      var columns = normalizeColumns(pickPath(data, cfg.columnsPath || cfg.columns || ''));
      var normalized = normalizeRows(rows || [], columns);
      return {
        resultSets: [{
          statement: input && input.sql ? String(input.sql) : '',
          columns: normalized.columns,
          rows: normalized.rows
        }],
        message: cfg.messagePath ? String(pickPath(data, cfg.messagePath) || '') : '',
        warnings: ''
      };
    });
  }

  function declarativeListDatabases(site, connection, op, input, cookie) {
    var vars = siteVars(site, connection, cookie, input || {});
    return fetchSite(site, buildRequest(site, op, vars, cookie)).then(function (res) {
      var cfg = op.response || {};
      if (!statusIsOk(res.status, cfg.successStatus || cfg.expectStatus)) {
        throw new Error(responseErrorText(cfg, res.json !== undefined ? res.json : res.text, 'HTTP ' + res.status));
      }
      var data = res.json !== undefined ? res.json : res.text;
      var list = pickPath(data, cfg.listPath || cfg.databasesPath || '');
      if (!Array.isArray(list)) {
        throw new Error('listDatabases 响应未返回数组');
      }
      return list.map(function (item) {
        if (item && typeof item === 'object') {
          return String(pickPath(item, cfg.namePath || 'name') || '');
        }
        return String(item);
      }).filter(Boolean);
    });
  }

  function declarativeSchema(site, connection, op, input, cookie) {
    var vars = siteVars(site, connection, cookie, input || {});
    return fetchSite(site, buildRequest(site, op, vars, cookie)).then(function (res) {
      var cfg = op.response || {};
      if (!statusIsOk(res.status, cfg.successStatus || cfg.expectStatus)) {
        throw new Error(responseErrorText(cfg, res.json !== undefined ? res.json : res.text, 'HTTP ' + res.status));
      }
      var data = res.json !== undefined ? res.json : res.text;
      var list = pickPath(data, cfg.tablesPath || '');
      if (!Array.isArray(list)) {
        throw new Error('schema 响应未返回 tables 数组');
      }
      return {
        tables: list.map(function (table) {
          var name = pickPath(table, cfg.namePath || 'name');
          var cols = pickPath(table, cfg.columnsPath || 'columns');
          return {
            name: String(name || ''),
            columns: (Array.isArray(cols) ? cols : []).map(function (column) {
              return {
                name: String(pickPath(column, cfg.columnNamePath || 'name') || ''),
                type: String(pickPath(column, cfg.columnTypePath || 'type') || ''),
                comment: String(pickPath(column, cfg.columnCommentPath || 'comment') || '')
              };
            })
          };
        }).filter(function (table) { return !!table.name; })
      };
    });
  }

  function declarativeTest(site, connection, op, input, cookie) {
    var vars = siteVars(site, connection, cookie, input || {});
    return fetchSite(site, buildRequest(site, op, vars, cookie)).then(function (res) {
      var cfg = op.response || {};
      return {
        ok: statusIsOk(res.status, cfg.successStatus || cfg.expectStatus),
        message: cfg.messagePath ? String(pickPath(res.json !== undefined ? res.json : res.text, cfg.messagePath) || '') : ('HTTP ' + res.status)
      };
    });
  }

  async function runOperation(site, connection, name, input) {
    var ctx = createContext(site, connection);
    var cookieValue;
    try {
      cookieValue = await ctx.ensureAuth();
    } catch (e) {
      throw new Error('网站认证失败：' + (e && e.message ? e.message : e));
    }
    var hook = site.hooks && site.hooks[name] ? compileHook(site, name) : null;
    if (hook) {
      var result;
      try {
        result = await hook(ctx, input || {});
      } catch (e) {
        throw hookError(name, e);
      }
      if (name === 'query') {
        return normalizeQueryResult(result);
      }
      if (name === 'listDatabases') {
        return normalizeDatabaseList(result);
      }
      if (name === 'schema') {
        return normalizeSchemaResult(result);
      }
      if (name === 'test') {
        if (result === true || result === 'ok') {
          return { ok: true, message: '连接成功' };
        }
        if (result && typeof result === 'object') {
          return { ok: result.ok !== false && result.success !== false, message: String(result.message || '') };
        }
        return { ok: false, message: String(result || '连接测试失败') };
      }
      return result;
    }
    var op = site.operations && site.operations[name];
    if (!op) {
      throw new Error('网站未配置 operation/hook：' + name);
    }
    if (name === 'query') {
      return declarativeQuery(site, connection, op, input, cookieValue);
    }
    if (name === 'listDatabases') {
      return declarativeListDatabases(site, connection, op, input, cookieValue);
    }
    if (name === 'schema') {
      return declarativeSchema(site, connection, op, input, cookieValue);
    }
    if (name === 'test') {
      return declarativeTest(site, connection, op, input, cookieValue);
    }
    throw new Error('未知的网站 operation：' + name);
  }

  function normalizeDatabaseList(raw) {
    if (Array.isArray(raw)) {
      return raw.map(function (item) {
        if (item && typeof item === 'object') {
          return String(item.name || item.database || item.db || item.label || '');
        }
        return String(item);
      }).filter(Boolean);
    }
    if (raw && Array.isArray(raw.databases)) {
      return normalizeDatabaseList(raw.databases);
    }
    if (raw && Array.isArray(raw.list)) {
      return normalizeDatabaseList(raw.list);
    }
    return [];
  }

  function normalizeSchemaResult(raw) {
    if (!raw) {
      return { tables: [] };
    }
    var list = Array.isArray(raw) ? raw : (Array.isArray(raw.tables) ? raw.tables : []);
    return {
      tables: list.map(function (table) {
        if (typeof table === 'string') {
          return { name: table, columns: [] };
        }
        return {
          name: String(table.name || table.table || ''),
          columns: (Array.isArray(table.columns) ? table.columns : []).map(function (column) {
            if (typeof column === 'string') {
              return { name: column, type: '', comment: '' };
            }
            return {
              name: String(column.name || column.field || ''),
              type: String(column.type || column.dataType || ''),
              comment: String(column.comment || '')
            };
          }).filter(function (column) { return !!column.name; })
        };
      }).filter(function (table) { return !!table.name; })
    };
  }

  async function query(site, connection, input) {
    return runOperation(site, connection, 'query', input || {});
  }

  async function listDatabases(site, connection) {
    return runOperation(site, connection, 'listDatabases', {});
  }

  async function schema(site, connection, database) {
    return runOperation(site, connection, 'schema', { database: database || '' });
  }

  async function test(site, connection) {
    if ((site.hooks && site.hooks.test) || (site.operations && site.operations.test)) {
      return runOperation(site, connection, 'test', {});
    }
    if ((site.hooks && site.hooks.query) || (site.operations && site.operations.query)) {
      var result = await query(site, connection, { sql: 'SELECT 1 AS ok', database: connection.fields ? connection.fields.database : '' });
      return { ok: true, message: result.resultSets.length ? '连接成功' : '连接成功' };
    }
    throw new Error('网站未配置 test 或 query');
  }

  function normalizeConnectionConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('website connection 必须是对象');
    }
    var name = String(raw.name || '').trim();
    if (!name) {
      throw new Error('website connection 缺少 name');
    }
    return {
      id: String(raw.id || '').trim() || ('web-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7)),
      type: 'website',
      name: name,
      siteId: String(raw.siteId || '').trim(),
      fields: (raw.fields && typeof raw.fields === 'object' && !Array.isArray(raw.fields)) ? raw.fields : {},
      readOnly: !!raw.readOnly,
      color: raw.color || ''
    };
  }

  function isSecretField(key) {
    return SECRET_FIELD_RE.test(String(key || ''));
  }

  global.DBSite = {
    normalizeSiteConfig: normalizeSiteConfig,
    isValidConfigObject: isValidConfigObject,
    compileHook: compileHook,
    runOperation: runOperation,
    query: query,
    listDatabases: listDatabases,
    schema: schema,
    test: test,
    normalizeConnectionConfig: normalizeConnectionConfig,
    pickPath: pickPath,
    renderTemplate: renderTemplate,
    isSecretField: isSecretField,
    hookNames: SITE_HOOKS.slice()
  };
})(window);
