(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var VERSION = '2.13.0';
  var STORE = {
    connections: 'connections',
    activeId: 'activeConnectionId',
    sites: 'sites',
    history: 'history',
    favorites: 'favorites',
    sqlByConnection: 'sqlByConnection',
    sqlTabs: 'sqlTabs',
    activeSqlTabId: 'activeSqlTabId',
    lastTabByConnection: 'lastTabByConnection',
    themeScheme: 'themeScheme'
  };
  var COLORS = ['#3b6df6', '#7a5cff', '#0ea5a4', '#e879a6', '#f59e0b', '#eb6b4b', '#3f9b62', '#5b7cfa'];
  var SQL_KEYWORDS = ('SELECT FROM WHERE AND OR NOT NULL IS IN LIKE BETWEEN JOIN LEFT RIGHT INNER OUTER FULL CROSS ON AS GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL DISTINCT INSERT INTO VALUES UPDATE SET DELETE REPLACE CREATE ALTER DROP TABLE TABLES DATABASE DATABASES SHOW DESCRIBE DESC EXPLAIN INDEX VIEW TRIGGER PROCEDURE FUNCTION IF EXISTS CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES DEFAULT COMMENT TRUE FALSE USE WITH').split(' ');
  var READ_KEYWORDS = ['SELECT', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN', 'WITH', 'VALUES', 'TABLE', 'USE'];
  var DML_KEYWORDS = ['INSERT', 'UPDATE', 'DELETE', 'REPLACE'];
  var DDL_KEYWORDS = ['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME', 'GRANT', 'REVOKE'];
  var SQL_AUTO_LIMIT = 1000;        // 仅多语句等无法统一分页的文本自动追加的安全上限（单条 SELECT 已改为自动分页 + COUNT）
  var SQL_AUTO_PAGE_THRESHOLD = 1000; // 显式 LIMIT 大于该值时自动改为按当前页大小服务端分页（不执行 COUNT）
  var TABLE_PREVIEW_LIMIT = 100;    // 默认每页行数（当前页大小优先取 state.resultPageSize）
  var KEYWORD_SET = {};
  SQL_KEYWORDS.forEach(function (word) { KEYWORD_SET[word] = true; });
  var SQL_HL_KEYWORDS = ('SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE JOIN LEFT RIGHT INNER OUTER FULL ON GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL AS DISTINCT CREATE TABLE ALTER DROP INDEX VIEW AND OR NOT IN LIKE BETWEEN IS NULL EXISTS CASE WHEN THEN ELSE END WITH RECURSIVE BEGIN COMMIT ROLLBACK GRANT REVOKE DESC ASC EXPLAIN SHOW DESCRIBE DATABASE DATABASES SCHEMA TABLES TRUNCATE MERGE EXCEPT INTERSECT OVER PARTITION USE').split(' ');
  SQL_HL_KEYWORDS.sort(function (a, b) { return b.length - a.length; });
  var SQL_HL_RE = new RegExp('(^|[^A-Za-z0-9_])(' + SQL_HL_KEYWORDS.join('|') + ')(?![A-Za-z0-9_])', 'g');
  var SQL_FUNCTIONS = ('COUNT SUM AVG MIN MAX NOW CURDATE CURTIME DATE_FORMAT STR_TO_DATE DATE_ADD DATE_SUB DATEDIFF TIMESTAMPDIFF IFNULL COALESCE NULLIF CONCAT CONCAT_WS LENGTH CHAR_LENGTH LOWER UPPER TRIM LTRIM RTRIM SUBSTRING SUBSTR ROUND CEIL FLOOR ABS MOD CAST CONVERT GROUP_CONCAT JSON_EXTRACT JSON_OBJECT JSON_ARRAY JSON_CONTAINS ROW_NUMBER RANK DENSE_RANK LEAD LAG FIRST_VALUE LAST_VALUE NTILE UUID RAND GREATEST LEAST').split(' ');
  var SQL_ALIAS_RESERVED = {};
  SQL_KEYWORDS.concat(['NATURAL','LATERAL','PARTITION','OVER','WINDOW','RETURNING','SEPARATOR','STRAIGHT_JOIN','LOCK','FOR','PROCEDURE']).forEach(function (word) { SQL_ALIAS_RESERVED[word.toUpperCase()] = true; });
  var sqlHlCache = new Map();
  var sqlHlToken = 0;
  var sqlHlRaf = null;
  var sqlHlTimer = 0;
  var sqlHlBlockedUntil = 0;

  var state = {
    connections: [],
    sites: {},
    activeId: '',
    activeDatabase: '',
    databases: [],
    dbLoading: false,
    schema: { tables: [], error: '', loading: false, key: '' },
    schemaOpen: { 'group:tables': true },
    history: [],
    favorites: [],
    sqlByConnection: {},
    sqlTabs: [],
    activeSqlTabId: '',
    lastTabByConnection: {},
    result: null,
    queryError: '',
    querying: false,
    resultIndex: 0,
    resultPage: 1,
    resultPageSize: 100,
    resultView: 'table',
    resultViewFor: '',
    rowEdits: {},          // "setIndex:rowIndex" -> { col: { value, isNull } }
    rowEditMode: false,    // 结果表格 inline 编辑开关
    rowDetailIndex: -1,    // 当前打开的行详情行号
    manager: { open: false, editingId: null, type: 'mysql', draft: null },
    mcpContext: {},
    sidebarTab: 'connections',
    theme: 'light',
    erOpen: false
  };

  var querySerial = 0;
  var schemaSerial = 0;
  var schemaLoadPromise = null;
  var erSerial = 0;
  var dbSerial = 0;
  var historyOpenSerial = 0;
  var mcpWritePending = null;
  var sqlSaveTimer = 0;
  var ac = { open: false, items: [], active: 0, start: 0, end: 0, forceOpen: false };
  var suggestMirror = null;

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function uid(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }
  function shortSql(sql, max) {
    return String(sql || '').replace(/\s+/g, ' ').trim().slice(0, max || 120);
  }
  function fmtTime(ms) {
    if (!ms && ms !== 0) return '';
    var d = new Date(ms);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function fmtDuration(ms) {
    if (ms === undefined || ms === null) return '';
    if (ms < 1000) return Math.round(ms) + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }
  // One-pass JSON tokenizer: strings are consumed before numbers/literals, so
  // values inside a string are never highlighted by mistake.
  function highlightJson(text) {
    var src = String(text === null || text === undefined ? '' : text);
    var re = /("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;
    var out = '';
    var last = 0;
    var match;
    while ((match = re.exec(src))) {
      out += esc(src.slice(last, match.index));
      if (match[1]) {
        var isKey = /^\s*:/.test(src.slice(re.lastIndex));
        out += '<span class="' + (isKey ? 'json-key' : 'json-string') + '">' + esc(match[1]) + '</span>';
      } else if (match[2]) {
        out += '<span class="json-number">' + esc(match[2]) + '</span>';
      } else {
        out += '<span class="json-literal">' + esc(match[3]) + '</span>';
      }
      last = re.lastIndex;
    }
    return out + esc(src.slice(last));
  }
  function colorFor(conn, index) {
    if (conn && conn.color) return conn.color;
    if (conn && conn.id) {
      var h = 0;
      for (var i = 0; i < conn.id.length; i++) h = (h * 31 + conn.id.charCodeAt(i)) >>> 0;
      return COLORS[h % COLORS.length];
    }
    return COLORS[(index || 0) % COLORS.length];
  }
  function toast(message, level, timeout) {
    var stack = $('toastStack');
    if (!stack) return;
    var el = document.createElement('div');
    el.className = 'toast ' + (level === 'err' ? 'err' : level === 'ok' ? 'ok' : '');
    el.textContent = String(message || '');
    stack.appendChild(el);
    setTimeout(function () { el.remove(); }, timeout || 3600);
  }

  function lsKey(key) { return 'dbq.v2.' + key; }
  async function readAllStorage() {
    if (window.xtool && xtool.storage && typeof xtool.storage.getAll === 'function') {
      try {
        var all = await xtool.storage.getAll();
        return all && all.values && typeof all.values === 'object' ? all.values : {};
      } catch (e) {
        console.error('[dbq] storage.getAll', e);
      }
    }
    var out = {};
    Object.keys(STORE).forEach(function (name) {
      var key = STORE[name];
      var raw = null;
      try { raw = localStorage.getItem(lsKey(key)); } catch (e) { raw = null; }
      if (raw === null) return;
      try { out[key] = JSON.parse(raw); } catch (e) { out[key] = raw; }
    });
    return out;
  }
  async function persistKey(key, value) {
    if (window.xtool && xtool.storage && typeof xtool.storage.set === 'function') {
      try {
        await xtool.storage.set(key, value);
        return;
      } catch (e) {
        console.error('[dbq] storage.set ' + key, e);
      }
    }
    try { localStorage.setItem(lsKey(key), JSON.stringify(value)); } catch (e) { /* ignore */ }
  }

  function normalizeStoredConnection(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    var type = (raw.type === 'website' || raw.siteId) ? 'website'
      : (window.DBDrivers && DBDrivers.TYPES[raw.type] ? raw.type : 'mysql');
    var conn = {
      id: String(raw.id || uid(type)),
      type: type,
      name: String(raw.name || (type === 'website' ? '网站连接'
        : (raw.host || ((window.DBDrivers ? DBDrivers.meta(type).short : 'MySQL') + ' 连接')))),
      readOnly: !!raw.readOnly,
      color: raw.color || ''
    };
    if (type === 'website') {
      conn.siteId = String(raw.siteId || '');
      conn.fields = (raw.fields && typeof raw.fields === 'object' && !Array.isArray(raw.fields)) ? raw.fields : {};
      conn.database = String(raw.database || conn.fields.database || '');
    } else {
      conn.host = String(raw.host || '');
      conn.port = Number(raw.port) || (window.DBDrivers ? DBDrivers.meta(type).port : 3306);
      conn.username = String(raw.username || raw.user || '');
      conn.password = String(raw.password || '');
      conn.database = String(raw.database || '');
      conn.authSource = String(raw.authSource || '');
      conn.file = String(raw.file || '');
      conn.scheme = raw.scheme === 'https' ? 'https' : 'http';
      conn.pathPrefix = String(raw.pathPrefix || '');
      conn.insecure = !!raw.insecure;
    }
    if (!conn.color) conn.color = colorFor(conn, index);
    return conn;
  }

  function normalizeStoredConnections(list) {
    return (Array.isArray(list) ? list : []).map(normalizeStoredConnection).filter(Boolean);
  }

  function findConnection(ref) {
    if (ref === undefined || ref === null) return null;
    var key = String(ref);
    return state.connections.find(function (conn) {
      return conn.id === key || conn.name === key;
    }) || null;
  }
  function activeConnection() {
    return findConnection(state.activeId);
  }
  function siteFor(conn) {
    if (!conn || conn.type !== 'website') return null;
    return state.sites[conn.siteId] || null;
  }
  function connectionDatabase(conn) {
    if (!conn) return '';
    return conn.database || (conn.type === 'website' && conn.fields ? conn.fields.database || '' : '');
  }
  function connectionTarget(conn) {
    if (!conn) return '';
    if (conn.type === 'website') {
      var site = siteFor(conn);
      return (site ? site.name : '未配置网站') + (connectionDatabase(conn) ? ' / ' + connectionDatabase(conn) : '');
    }
    if (conn.type === 'elasticsearch') {
      return (conn.scheme === 'https' ? 'https' : 'http') + '://' + (conn.host || '') + ':' + (conn.port || 9200)
        + (conn.pathPrefix || '') + (conn.database ? '/' + conn.database : '');
    }
    if (conn.type === 'sqlite') {
      return conn.file || '（未选择数据库文件）';
    }
    return (conn.username || '') + '@' + (conn.host || '') + ':' + (conn.port || (window.DBDrivers ? DBDrivers.meta(conn.type).port : 3306))
      + (conn.database ? '/' + conn.database : '');
  }
  function isSecretKey(key) {
    return /(pass|pwd|secret|token|cookie|authorization)/i.test(String(key || ''));
  }
  function maskFields(fields) {
    var out = {};
    Object.keys(fields || {}).forEach(function (key) {
      out[key] = isSecretKey(key) ? '***' : fields[key];
    });
    return out;
  }
  function connectionSummary(conn) {
    var summary = {
      id: conn.id,
      name: conn.name,
      type: conn.type,
      readOnly: !!conn.readOnly,
      active: conn.id === state.activeId,
      database: connectionDatabase(conn)
    };
    if (conn.type === 'website') {
      var site = siteFor(conn);
      summary.siteId = conn.siteId;
      summary.siteName = site ? site.name : '';
      summary.fields = maskFields(conn.fields);
    } else {
      summary.host = conn.host;
      summary.port = conn.port;
      summary.username = conn.username;
      if (conn.type === 'sqlite') summary.file = conn.file || '';
    }
    return summary;
  }

  async function loadState() {
    var all = await readAllStorage();
    state.connections = normalizeStoredConnections(all[STORE.connections]);
    state.sites = {};
    if (all[STORE.sites] && typeof all[STORE.sites] === 'object' && !Array.isArray(all[STORE.sites])) {
      Object.keys(all[STORE.sites]).forEach(function (id) {
        try {
          var site = DBSite.normalizeSiteConfig(all[STORE.sites][id]);
          state.sites[site.id] = site;
        } catch (e) {
          console.warn('[dbq] ignore stored site:', e && e.message ? e.message : e);
        }
      });
    }
    state.history = Array.isArray(all[STORE.history]) ? all[STORE.history].slice(0, 200) : [];
    state.favorites = Array.isArray(all[STORE.favorites]) ? all[STORE.favorites] : [];
    state.sqlByConnection = (all[STORE.sqlByConnection] && typeof all[STORE.sqlByConnection] === 'object')
      ? all[STORE.sqlByConnection] : {};
    state.sqlTabs = normalizeSqlTabs(all[STORE.sqlTabs]);
    state.activeSqlTabId = String(all[STORE.activeSqlTabId] || '');
    state.lastTabByConnection = (all[STORE.lastTabByConnection]
      && typeof all[STORE.lastTabByConnection] === 'object'
      && !Array.isArray(all[STORE.lastTabByConnection]))
      ? all[STORE.lastTabByConnection] : {};
    var savedActive = String(all[STORE.activeId] || '');
    if (savedActive && !findConnection(savedActive)) savedActive = '';
    if (!savedActive && state.connections.length) savedActive = state.connections[0].id;
    state.activeId = savedActive;
    var active = activeConnection();
    state.activeDatabase = active ? connectionDatabase(active) : '';
  }

  function newConnectionDraft(type) {
    return {
      id: '',
      type: (window.DBDrivers && DBDrivers.TYPES[type] && type !== 'website') ? type : (type === 'website' ? 'website' : 'mysql'),
      name: '',
      host: '',
      port: window.DBDrivers ? DBDrivers.meta(type).port : 3306,
      username: '',
      password: '',
      database: '',
      authSource: '',
      file: '',
      scheme: 'http',
      pathPrefix: '',
      insecure: false,
      readOnly: false,
      siteId: '',
      fields: {},
      color: ''
    };
  }
  function cloneConnection(conn) {
    return JSON.parse(JSON.stringify(conn));
  }

  function setActive(conn) {
    var changed = state.activeId !== conn.id;
    if (changed) saveEditorSession();
    state.activeId = conn.id;
    state.activeDatabase = connectionDatabase(conn);
    persistKey(STORE.activeId, state.activeId);
    // 与 activateConnection 保持一致：切换连接时同步编辑器会话
    if (changed) restoreTabForConnection(conn);
  }
  function clearActive() {
    if (state.erOpen) setErViewOpen(false);
    state.activeId = '';
    state.activeDatabase = '';
    state.databases = [];
    state.schema = { tables: [], error: '', loading: false, key: '' };
    state.result = null;
    state.queryError = '';
    persistKey(STORE.activeId, '');
  }

  function connectionAvatar(conn, index) {
    var name = conn && conn.name ? String(conn.name) : '?';
    return '<span class="connection-avatar" style="background:' + esc(colorFor(conn, index)) + '">'
      + esc(name.charAt(0).toUpperCase()) + '</span>';
  }

  function renderConnections() {
    var list = $('connectionList');
    if (!list) return;
    if (!state.connections.length) {
      list.innerHTML = '<div class="list-empty">还没有数据库连接<br>点击右上角 “+” 新建连接</div>';
      return;
    }
    list.innerHTML = state.connections.map(function (conn, index) {
      var active = conn.id === state.activeId ? ' active' : '';
      return '<div class="connection-item' + active + '" data-conn-id="' + esc(conn.id) + '" title="切换连接">'
        + connectionAvatar(conn, index)
        + '<span class="connection-info"><span class="connection-name">' + esc(conn.name) + '</span>'
        + '<span class="connection-meta">' + esc(connectionTarget(conn)) + '</span></span>'
        + '<span class="connection-item-actions"><button type="button" class="icon-btn conn-edit-btn" data-edit-conn="'
        + esc(conn.id) + '" title="编辑连接">✎</button></span></div>';
    }).join('');
    if (connDropdownOpen()) renderConnDropdown();
  }

  function connDropdownOpen() {
    var dd = $('connDropdown');
    return !!(dd && dd.classList.contains('open'));
  }
  function renderConnDropdown() {
    var dd = $('connDropdown');
    if (!dd) return;
    var items = state.connections.map(function (conn, index) {
      var active = conn.id === state.activeId;
      var meta = window.DBDrivers && DBDrivers.meta ? DBDrivers.meta(conn.type) : null;
      var color = colorFor(conn, index);
      return '<button type="button" class="conn-dd-item' + (active ? ' active' : '') + '" role="option" aria-selected="'
        + (active ? 'true' : 'false') + '" data-dd-conn="' + esc(conn.id) + '">'
        + '<span class="connection-dot" style="background:' + esc(color) + ';box-shadow:0 0 0 3px ' + esc(color) + '22"></span>'
        + '<span class="conn-dd-text"><span class="conn-dd-name">' + esc(conn.name) + '</span>'
        + '<span class="conn-dd-target">' + esc(connectionTarget(conn)) + '</span></span>'
        + '<span class="conn-dd-meta">'
        + (conn.readOnly ? '<span class="conn-dd-ro">只读</span>' : '')
        + '<span class="conn-dd-type">' + esc(meta && meta.short ? meta.short : conn.type) + '</span>'
        + '<span class="conn-dd-check">' + (active ? '✓' : '') + '</span></span></button>';
    }).join('');
    dd.innerHTML = '<div class="conn-dd-list">'
      + (items || '<div class="conn-dd-empty">还没有数据库连接<br>点击下方「新建连接」添加</div>') + '</div>'
      + '<div class="conn-dd-foot">'
      + '<button type="button" data-dd-action="manage">管理连接…</button>'
      + '<button type="button" class="primary" data-dd-action="new">+ 新建连接</button></div>';
  }
  function openConnDropdown() {
    renderConnDropdown();
    var dd = $('connDropdown');
    if (!dd) return;
    dd.classList.add('open');
    var btn = $('activeConnectionBtn');
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }
  function closeConnDropdown() {
    var dd = $('connDropdown');
    if (!dd) return;
    dd.classList.remove('open');
    var btn = $('activeConnectionBtn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  function toggleConnDropdown() {
    if (connDropdownOpen()) closeConnDropdown();
    else openConnDropdown();
  }
  function focusConnDropdownItem(step) {
    var dd = $('connDropdown');
    if (!dd) return;
    var items = Array.prototype.slice.call(dd.querySelectorAll('.conn-dd-item'));
    if (!items.length) return;
    var current = items.indexOf(document.activeElement);
    var activeIndex = -1;
    for (var i = 0; i < items.length; i++) {
      if (items[i].classList.contains('active')) { activeIndex = i; break; }
    }
    var next;
    if (current >= 0) next = current + step;
    else if (activeIndex >= 0) next = step > 0 ? activeIndex : activeIndex - 1;
    else next = step > 0 ? 0 : items.length - 1;
    if (next < 0) next = items.length - 1;
    if (next >= items.length) next = 0;
    items[next].focus();
  }

  function renderActiveHeader() {
    var conn = activeConnection();
    var dot = $('activeConnectionDot');
    var name = $('activeConnectionName');
    var target = $('activeConnectionTarget');
    if (!conn) {
      if (dot) dot.className = 'connection-dot offline';
      if (name) name.textContent = '未选择连接';
      if (target) target.textContent = '点击选择连接';
      $('editorContextLabel').textContent = '未连接';
      $('editorContextDb').textContent = '';
      $('editorContextDot').className = 'context-dot';
      $('statusLeft').textContent = '未连接数据库';
      $('statusMid').textContent = '';
      renderDatabaseSelect();
      updateRedisHint();
      return;
    }
    if (dot) dot.className = 'connection-dot';
    if (name) name.textContent = conn.name;
    if (target) target.textContent = connectionTarget(conn);
    $('editorContextLabel').textContent = conn.name + (conn.readOnly ? ' · 只读' : '');
    $('editorContextDb').textContent = state.activeDatabase || '未选择数据库';
    $('editorContextDot').className = 'context-dot on';
    $('statusLeft').textContent = '已连接 · ' + conn.name + ' · ' + connectionTarget(conn);
    renderDatabaseSelect();
    updateRedisHint();
  }

  function renderDatabaseSelect() {
    var select = $('databaseSelect');
    if (!select) return;
    var conn = activeConnection();
    if (!conn) {
      select.disabled = true;
      select.innerHTML = '<option value="">选择数据库</option>';
      return;
    }
    select.disabled = false;
    var current = state.activeDatabase || '';
    var options = ['<option value="">选择数据库</option>'];
    var seen = {};
    state.databases.forEach(function (database) {
      if (!database || seen[database]) return;
      seen[database] = true;
      options.push('<option value="' + esc(database) + '"' + (database === current ? ' selected' : '') + '>'
        + esc(database) + '</option>');
    });
    if (current && !seen[current]) {
      options.push('<option value="' + esc(current) + '" selected>' + esc(current) + '</option>');
    }
    select.innerHTML = options.join('');
    if (state.dbLoading) select.title = '正在加载数据库列表…';
    else select.title = '当前数据库';
  }

  function showPane(tab) {
    state.sidebarTab = tab;
    document.querySelectorAll('.sidebar-tab').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-tab') === tab);
    });
    document.querySelectorAll('.sidebar-pane').forEach(function (el) {
      el.classList.toggle('active', el.id === 'pane' + tab.charAt(0).toUpperCase() + tab.slice(1));
    });
    if (tab === 'history') renderHistory();
    if (tab === 'favorites') renderFavorites();
    if (tab === 'schema') renderSchema();
  }

  function renderHistory() {
    var box = $('historyList');
    if (!box) return;
    var filter = String(($('historySearch') && $('historySearch').value) || '').trim().toLowerCase();
    var list = state.history.filter(function (entry) {
      if (!filter) return true;
      return String(entry.sql || '').toLowerCase().indexOf(filter) >= 0
        || String(entry.connectionName || '').toLowerCase().indexOf(filter) >= 0;
    });
    if (!list.length) {
      box.innerHTML = '<div class="list-empty">' + (state.history.length ? '没有匹配的历史' : '还没有查询历史') + '</div>';
      return;
    }
    box.innerHTML = list.map(function (entry) {
      var ok = entry.success !== false;
      return '<div class="history-item" data-history-id="' + esc(entry.id) + '">'
        + '<button type="button" class="item-run" data-run-history="' + esc(entry.id)
        + '" title="执行这条查询">▶</button>'
        + '<div class="item-sql">' + esc(shortSql(entry.sql, 180)) + '</div>'
        + '<div class="item-meta"><span class="' + (ok ? 'item-ok' : 'item-err') + '">'
        + (ok ? (entry.rowCount || 0) + ' 行' : '失败') + '</span>'
        + '<span>' + esc(fmtTime(entry.at)) + '</span>'
        + '<span>' + esc(entry.connectionName || '') + '</span>'
        + '<span class="item-actions"><button type="button" class="icon-btn" data-delete-history="'
        + esc(entry.id) + '" title="删除记录">×</button></span></div></div>';
    }).join('');
  }

  function renderFavorites() {
    var box = $('favoritesList');
    if (!box) return;
    var filter = String(($('favoriteSearch') && $('favoriteSearch').value) || '').trim().toLowerCase();
    var list = state.favorites.filter(function (entry) {
      if (!filter) return true;
      return String(entry.title || '').toLowerCase().indexOf(filter) >= 0
        || String(entry.sql || '').toLowerCase().indexOf(filter) >= 0;
    });
    if (!list.length) {
      box.innerHTML = '<div class="list-empty">' + (state.favorites.length ? '没有匹配的收藏' : '还没有收藏 SQL') + '</div>';
      return;
    }
    box.innerHTML = list.map(function (entry) {
      return '<div class="history-item" data-favorite-id="' + esc(entry.id) + '">'
        + '<button type="button" class="item-run" data-run-favorite="' + esc(entry.id)
        + '" title="执行这条 SQL">▶</button>'
        + '<div class="item-sql">' + esc(entry.title || shortSql(entry.sql, 80)) + '</div>'
        + '<div class="item-meta"><span>' + esc(shortSql(entry.sql, 64)) + '</span>'
        + '<span>' + esc(entry.connectionName || '') + '</span>'
        + '<span class="item-actions"><button type="button" class="icon-btn" data-delete-favorite="'
        + esc(entry.id) + '" title="删除收藏">×</button></span></div></div>';
    }).join('');
  }

  function quoteIdent(name) {
    var type = activeConnection() ? activeConnection().type : 'mysql';
    return window.DBDrivers ? DBDrivers.quoteIdent(type, name)
      : '`' + String(name || '').replace(/`/g, '``') + '`';
  }

  function currentPageSize() {
    var n = parseInt(state.resultPageSize, 10);
    return n > 0 ? n : TABLE_PREVIEW_LIMIT;
  }

  function treeTable(conn, name) {
    return (state.schema.tables || []).find(function (t) { return t.name === name; })
      || { name: name, redisType: '' };
  }

  function openTableFromTree(name) {
    var conn = activeConnection();
    var type = conn ? conn.type : 'mysql';
    var table = treeTable(conn, name);
    var pageSize = currentPageSize();
    var sql = window.DBDrivers ? DBDrivers.openTableText(type, name, table.redisType, pageSize)
      : 'SELECT * FROM ' + quoteIdent(name) + ';';
    setEditorSql(sql, true);
    // 关系型直连库不写 LIMIT：执行时自动按当前页大小服务端分页并统计总行数，可一直翻页浏览全部行
    runFromEditor('all');
  }

  function generateRedisReadCommand(name) {
    var conn = activeConnection();
    if (!conn || conn.type !== 'redis') return;
    var table = treeTable(conn, name);
    setEditorSql(window.DBDrivers
      ? DBDrivers.openTableText('redis', name, table.redisType)
      : 'GET ' + name, true);
  }

  function defaultSchemaOpen(conn) {
    if (conn && conn.type === 'redis') return { 'group:keys': true };
    return { 'group:tables': true };
  }

  function switchDatabaseFromTree(db) {
    var select = $('databaseSelect');
    if (!select) return;
    select.value = db;
    onDatabaseSelected();
  }

  function schemaEditInfo(conn, table) {
    if (!conn) return { editable: false, reason: '未选择连接，不支持编辑表结构' };
    if (conn.readOnly) return { editable: false, reason: '当前连接为只读，不支持编辑表结构' };
    if (conn.type !== 'mysql' && conn.type !== 'postgres') return { editable: false, reason: '当前连接类型不支持编辑表结构' };
    if (table && table.type === 'view') return { editable: false, reason: '视图结构不支持编辑' };
    return { editable: true, reason: '' };
  }

  // 保存表结构修改：依次执行 ALTER，写历史，刷新结构并重新打开弹窗
  async function saveSchemaAlter(statements, tableName) {
    var conn = activeConnection();
    if (!conn) throw new Error('请先选择数据库连接');
    if (conn.readOnly) throw new Error('当前连接为只读，禁止修改表结构');
    if (state.querying) throw new Error('正在执行查询，请稍后再保存');
    var list = (statements || []).filter(function (s) { return !!(s && String(s).trim()); });
    if (!list.length) return;
    var failure = null;
    setQuerying(true);
    try {
      for (var i = 0; i < list.length; i++) {
        var sql = list[i];
        var t0 = performance.now();
        try {
          await executeOnConnection(conn, sql, state.activeDatabase || '');
          addHistory({
            sql: sql, ms: performance.now() - t0, connectionId: conn.id, connectionName: conn.name,
            connectionType: conn.type, database: state.activeDatabase || '', success: true, rowCount: 0, source: 'schema'
          });
        } catch (e) {
          var message = e && e.message ? e.message : String(e);
          addHistory({
            sql: sql, ms: performance.now() - t0, connectionId: conn.id, connectionName: conn.name,
            connectionType: conn.type, database: state.activeDatabase || '', success: false, error: message, source: 'schema'
          });
          failure = new Error(message);
          break;
        }
      }
    } finally {
      setQuerying(false);
    }
    await loadSchemaForActive(conn);
    if (tableName) showTableStructure(tableName);
    if (failure) throw failure;
    toast('表结构已保存', 'ok');
  }

  function showTableStructure(name) {
    if (!window.DBSchemaDialog) return;
    var table = (state.schema.tables || []).find(function (t) { return t.name === name; });
    if (!table) { toast('结构尚未加载，请先刷新结构', 'err'); return; }
    var conn = activeConnection();
    var edit = schemaEditInfo(conn, table);
    DBSchemaDialog.open(table, {
      type: conn ? conn.type : 'mysql',
      connectionName: conn ? conn.name : '',
      database: state.activeDatabase,
      editable: edit.editable,
      editReason: edit.reason,
      onSetSql: function (sql) { setErViewOpen(false); setEditorSql(sql, true); },
      onRunSql: function (sql) { setErViewOpen(false); setEditorSql(sql, true); runFromEditor('all', { skipAutoLimit: true }); },
      onRefresh: function () { if (conn) loadSchemaForActive(conn); },
      onCopy: function (text) { copyText(text); },
      onCopyAlter: function (text) { copyText(text, '修改 SQL 已复制'); },
      onSaveDdl: function (statements, tableName) { return saveSchemaAlter(statements, tableName); },
      onToast: toast
    });
  }

  function schemaTreeContext() {
    return {
      box: $('schemaTree'),
      status: $('schemaStatus'),
      footer: $('schemaFooter'),
      menu: $('dbTreeMenu'),
      expandBtn: $('btnExpandSchema'),
      collapseBtn: $('btnCollapseSchema'),
      conn: activeConnection(),
      databases: state.databases,
      activeDatabase: state.activeDatabase,
      schema: state.schema,
      open: state.schemaOpen,
      search: String(($('schemaSearch') && $('schemaSearch').value) || ''),
      onInsert: function (text) { insertAtCursor(text); },
      onOpenTable: openTableFromTree,
      onSetSql: function (sql) { setEditorSql(sql, true); },
      onRunSql: function (sql) { setEditorSql(sql, true); runFromEditor('all', { skipAutoLimit: true }); },
      onShowStructure: showTableStructure,
      onShowEr: showErDiagram,
      onSetRedisCommand: generateRedisReadCommand,
      onSwitchDatabase: switchDatabaseFromTree,
      onRefresh: function () { var c = activeConnection(); if (c) loadSchemaForActive(c); },
      onToast: toast
    };
  }

  function renderSchema() {
    var search = $('schemaSearch');
    if (search) {
      var c = activeConnection();
      search.placeholder = c && c.type === 'redis' ? '过滤键名 / 类型…'
        : c && c.type === 'elasticsearch' ? '过滤索引 / 字段…'
          : '过滤表 / 字段…';
    }
    if (window.DBSchemaTree) DBSchemaTree.render(schemaTreeContext());
    if (state.erOpen) syncErData();
  }

  function isRelationalConnection(conn) {
    if (!conn) return false;
    if (conn.type === 'website') return true;
    if (window.DBDrivers) return DBDrivers.meta(conn.type).syntax === 'sql';
    return conn.type === 'mysql' || conn.type === 'postgres';
  }

  function syncErData() {
    if (!state.erOpen || !window.DBErDiagram) return;
    var conn = activeConnection();
    if (!isRelationalConnection(conn)) return;
    DBErDiagram.setData({
      tables: state.schema.tables || [],
      database: state.activeDatabase || '',
      connectionName: conn ? (conn.name || '') : '',
      connectionType: conn ? conn.type : '',
      loading: !!state.schema.loading,
      error: state.schema.error || ''
    });
  }

  function setErViewOpen(open) {
    if (state.erOpen === !!open) return;
    state.erOpen = !!open;
    var main = document.querySelector('.main');
    if (main) main.classList.toggle('er-mode', state.erOpen);
    if (window.DBErDiagram) {
      if (state.erOpen) DBErDiagram.show();
      else DBErDiagram.hide();
    }
    if (!state.erOpen) {
      renderResults();
    }
  }

  async function showErDiagram(opts) {
    opts = opts || {};
    var conn = activeConnection();
    if (!conn) { toast('请先选择数据库连接', 'err'); return; }
    if (!isRelationalConnection(conn)) {
      toast('仅关系型数据库（MySQL / PostgreSQL / 网站接口）支持 ER 图', 'err');
      return;
    }
    var db = opts.database || state.activeDatabase;
    if (!db) { toast('请先在顶部选择数据库', 'err'); return; }
    var req = ++erSerial;
    if (db !== state.activeDatabase) {
      var select = $('databaseSelect');
      if (select) select.value = db;
      await onDatabaseSelected();
    } else if (state.schema.loading && schemaLoadPromise) {
      try { await schemaLoadPromise; } catch (e) { /* 错误状态会带到 ER 视图 */ }
    }
    if (req !== erSerial) return;
    conn = activeConnection();
    if (!conn || state.activeDatabase !== db) return;
    if (!window.DBErDiagram) { toast('ER 图模块未加载', 'err'); return; }
    setErViewOpen(true);
    DBErDiagram.open({
      tables: state.schema.tables || [],
      database: state.activeDatabase || '',
      connectionName: conn.name || '',
      connectionType: conn.type,
      loading: !!state.schema.loading,
      error: state.schema.error || '',
      focusTable: opts.table || '',
      onRefresh: function () {
        var c = activeConnection();
        if (c) loadSchemaForActive(c);
      },
      onClose: function () { setErViewOpen(false); },
      onShowStructure: function (name) { showTableStructure(name); },
      onToast: toast
    });
  }

  function renderAll() {
    renderConnections();
    renderActiveHeader();
    renderHistory();
    renderFavorites();
    renderSchema();
  }

  function setEditorSql(sql, persist) {
    var input = $('sqlInput');
    if (!input) return;
    input.value = String(sql || '');
    updateEditorUi();
    scheduleSqlHighlight();
    if (persist !== false) saveCurrentSqlSoon();
  }

  // 有选区时只格式化选中部分，否则格式化整个编辑器。
  // 优先调用 Formatter 插件的格式引擎（xtool.invoke('formatter.format')），
  // 旧 Runtime / 不可用 / 识别语言不符时回退到本地 code-format.js。
  function formatEditor() {
    var input = $('sqlInput');
    if (!input) return Promise.resolve(false);
    var value = input.value;
    var start = input.selectionStart || 0;
    var end = input.selectionEnd || 0;
    var onlySelection = end > start;
    if (!onlySelection) { start = 0; end = value.length; }
    var target = value.slice(start, end);
    if (!target.trim()) { toast('没有可格式化的内容', 'err'); return Promise.resolve(false); }
    var prefix = value.slice(0, start);
    var suffix = value.slice(end);
    var fmt = window.DBCodeFormat;
    var kind = fmt ? fmt.detect(target) : (activeConnection() && activeConnection().type === 'elasticsearch' ? 'es' : 'sql');
    var conn = activeConnection();
    if (conn && conn.type === 'elasticsearch' && window.ESClient && window.ESClient.formatQuery
        && /^\s*(GET|POST|PUT|DELETE|HEAD|PATCH)\s+\//im.test(target)) kind = 'es';

    function apply(text, label) {
      if (!text || text === target) { toast(label + '：内容无需调整', 'info'); return false; }
      input.value = prefix + text + suffix;
      input.focus();
      try { input.setSelectionRange(prefix.length, prefix.length + text.length); } catch (e) { /* ignore */ }
      updateEditorUi();
      scheduleSqlHighlight();
      saveCurrentSqlSoon();
      toast(onlySelection ? label + '（仅选中部分）已格式化' : label + ' 已格式化', 'ok');
      return true;
    }
    function local() {
      if (!fmt) return Promise.reject(new Error('格式化模块未加载'));
      var out = kind === 'es' && window.ESClient && window.ESClient.formatQuery
        ? { text: ESClient.formatQuery(target), kind: 'ES Dev Tools' }
        : fmt.format(target, { language: kind === 'json' ? 'json' : kind === 'es' ? 'es' : 'sql' });
      if (out.error) { toast(out.error, 'err'); return false; }
      return apply(out.text, out.kind || kind);
    }
    // ES Dev Tools 脚本（METHOD /path + JSON body）由 ESClient 按 Dev Tools 习惯排版
    if (kind === 'es') return Promise.resolve().then(local).catch(function (e) {
      toast('格式化失败：' + (e && e.message ? e.message : String(e)), 'err'); return false;
    });
    if (!window.xtool || typeof xtool.invoke !== 'function') {
      return Promise.resolve().then(local).catch(function () { return false; });
    }
    return xtool.invoke('formatter.format', { text: target }).then(function (res) {
      var expected = kind === 'json' ? 0 : 3; // Language::JSON / Language::SQL
      var lang = res && typeof res.language === 'number' ? res.language : -1;
      if (!res || !res.success || !res.formatted || (lang !== -1 && lang !== expected)) {
        return local();
      }
      return apply(res.formatted, kind === 'json' ? 'JSON' : 'SQL');
    }).catch(function () { return local(); });
  }
  function updateLineNumbers() {
    var input = $('sqlInput');
    var nums = $('lineNumbers');
    if (!input || !nums) return;
    var value = input.value;
    var count = Math.max(1, value.split('\n').length);
    var runLines = {};
    statementsFor(activeConnection(), value).forEach(function (stmt, index) {
      var offset = stmt.start;
      while (offset < stmt.end && /\s/.test(value.charAt(offset))) offset++;
      runLines[value.slice(0, offset).split('\n').length] = index;
    });
    var html = '';
    for (var i = 1; i <= count; i++) {
      html += '<div class="ln-row">'
        + (runLines[i] !== undefined
          ? '<button type="button" class="ln-run" data-ln-stmt="' + runLines[i]
            + '" title="执行这条 SQL">▶</button>' : '')
        + '<span>' + i + '</span></div>';
    }
    nums.innerHTML = html;
    nums.scrollTop = input.scrollTop;
  }
  function updateCursorInfo() {
    var input = $('sqlInput');
    if (!input) return;
    var pos = input.selectionStart || 0;
    var before = input.value.slice(0, pos);
    var lines = before.split('\n');
    $('cursorInfo').textContent = 'Ln ' + lines.length + ', Col ' + (lines[lines.length - 1].length + 1);
  }
  function updateEditorUi() {
    updateLineNumbers();
    updateCursorInfo();
    updateRedisHint();
  }

  // Redis: paint the next argument template after the caret in a dim color,
  // exactly like redis-cli. The hint lives only in the highlight layer.
  function updateRedisHint() {
    var input = $('sqlInput');
    var hintEl = $('cmdFormatHint');
    var conn = activeConnection();
    var isRedis = !!(conn && conn.type === 'redis');
    var isEs = !!(conn && conn.type === 'elasticsearch');
    if (input) {
      var placeholder = isEs
        ? '// Elasticsearch Dev Tools 风格请求，Ctrl/Cmd + Enter 运行\nGET /_cat/indices?format=json\n\nGET /my-index/_search\n{"query":{"match_all":{}},"size":10}'
        : isRedis
          ? '-- Redis 命令，例如：GET user:1\nGET key'
          : '-- 输入 SQL，Ctrl/Cmd + Enter 运行\nSELECT * FROM your_table LIMIT 100;';
      if (input.placeholder !== placeholder) input.placeholder = placeholder;
    }
    var hint = null;
    var cursor = input ? (input.selectionStart || 0) : 0;
    if (isRedis && input && window.RedisHints) {
      hint = RedisHints.hintAt(input.value, cursor);
      if (hint) {
        hint.at = cursor;
        var ctx = RedisHints.lineContext(input.value.slice(0, cursor));
        var cmd = RedisHints.command(ctx.name);
        if (cmd && hintEl) {
          hintEl.textContent = cmd.u + '  —  ' + cmd.d;
          hintEl.classList.add('show');
        }
      }
    } else if (isEs && input && window.ESHints) {
      hint = ESHints.hintAt(input.value, cursor, {
        indices: state.databases,
        defaultIndex: conn.database
      });
      if (hint) {
        hint.at = cursor;
        if (hintEl) {
          hintEl.textContent = hint.usage + '  —  ' + hint.description + '（Ctrl/Cmd+Space 补全）';
          hintEl.classList.add('show');
        }
        // A multi-line ghost would push the rest of the highlight layer out
        // of sync with the textarea; paint only the first line in that case.
        if (hint.text.indexOf('\n') >= 0 && input.value.slice(cursor).trim()) {
          hint = Object.assign({}, hint, { text: hint.text.split('\n')[0] });
        }
      }
    }
    if (!hint && hintEl) {
      hintEl.textContent = '';
      hintEl.classList.remove('show');
    }
    if (window.DBSqlHighlight && typeof window.DBSqlHighlight.setInlineHint === 'function') {
      window.DBSqlHighlight.setInlineHint(hint);
    }
  }
  function scheduleSqlHighlight() {
    if (window.DBSqlHighlight && typeof window.DBSqlHighlight.schedule === 'function') {
      window.DBSqlHighlight.schedule();
    }
  }
  function syncSqlHighlightScroll() {
    if (window.DBSqlHighlight && typeof window.DBSqlHighlight.sync === 'function') {
      window.DBSqlHighlight.sync();
    }
  }

  function truncateSqlTabTitle(text) {
    var value = String(text || '').replace(/\s+/g, ' ').trim();
    var chars = Array.from(value);
    return chars.length > 40 ? chars.slice(0, 39).join('') + '…' : value;
  }

  function sqlTabTitleFromSql(sql) {
    var lines = String(sql || '').replace(/\r/g, '').split('\n');
    var fallback = '';
    var inBlockComment = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (!fallback) fallback = line;
      if (inBlockComment) {
        var endAt = line.indexOf('*/');
        if (endAt < 0) continue;
        inBlockComment = false;
        line = line.slice(endAt + 2).trim();
        if (!line) continue;
      }
      if (line.indexOf('--') === 0 || line.indexOf('#') === 0) continue;
      if (line.indexOf('/*') === 0) {
        var closeAt = line.indexOf('*/');
        if (closeAt < 0) {
          inBlockComment = true;
          continue;
        }
        line = line.slice(closeAt + 2).trim();
        if (!line) continue;
      }
      return truncateSqlTabTitle(line) || '未命名';
    }
    if (fallback) {
      return truncateSqlTabTitle(fallback.replace(/^(?:--+|#|\/\*)\s*/, '')) || '未命名';
    }
    return '未命名';
  }

  function normalizeSqlTab(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var sql = raw.sql !== undefined && raw.sql !== null ? String(raw.sql) : '';
    var length = sql.length;
    var customTitle = !!raw.customTitle;
    var title = raw.title !== undefined && raw.title !== null ? String(raw.title) : '';
    if (!customTitle) title = sqlTabTitleFromSql(sql);
    var hasSelStart = typeof raw.selStart === 'number' && isFinite(raw.selStart);
    var hasSelEnd = typeof raw.selEnd === 'number' && isFinite(raw.selEnd);
    var selStart = hasSelStart ? Math.max(0, Math.min(Math.floor(raw.selStart), length)) : length;
    var selEnd = hasSelEnd ? Math.max(selStart, Math.min(Math.floor(raw.selEnd), length)) : selStart;
    return {
      id: raw.id !== undefined && raw.id !== null && String(raw.id) ? String(raw.id) : uid('tab'),
      title: title || '未命名',
      customTitle: customTitle,
      sql: sql,
      scrollTop: Math.max(0, Number(raw.scrollTop) || 0),
      selStart: selStart,
      selEnd: selEnd,
      // 连接级编辑会话：tab 归属到具体连接，并带类型用于过滤显示
      connectionId: raw.connectionId !== undefined && raw.connectionId !== null ? String(raw.connectionId) : '',
      connectionType: raw.connectionType !== undefined && raw.connectionType !== null ? String(raw.connectionType) : ''
    };
  }

  function normalizeSqlTabs(list) {
    var out = [];
    var seen = {};
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      var tab = normalizeSqlTab(raw);
      if (!tab) return;
      if (seen[tab.id]) tab.id = uid('tab');
      seen[tab.id] = true;
      out.push(tab);
    });
    return out;
  }

  function newSqlTab(sql, connectionId, connectionType) {
    var text = String(sql || '');
    var conn = activeConnection();
    return {
      id: uid('tab'),
      title: sqlTabTitleFromSql(text),
      customTitle: false,
      sql: text,
      scrollTop: 0,
      selStart: text.length,
      selEnd: text.length,
      connectionId: connectionId === undefined ? (conn ? conn.id : '') : String(connectionId || ''),
      connectionType: connectionType === undefined ? (conn ? conn.type : 'mysql') : String(connectionType || 'mysql')
    };
  }

  function findSqlTab(id) {
    for (var i = 0; i < state.sqlTabs.length; i++) {
      if (state.sqlTabs[i].id === id) return state.sqlTabs[i];
    }
    return null;
  }

  function activeSqlTab() {
    if (!state.activeSqlTabId) return null;
    return findSqlTab(state.activeSqlTabId);
  }

  // ---- 连接级编辑会话 ----
  // 每个 tab 归属一个连接；切换连接时恢复该连接上次活跃的 tab，
  // tab 栏只显示当前连接类型的 tab，其它类型的 tab 隐藏但保留内容。
  function currentConnectionType() {
    var conn = activeConnection();
    return conn ? String(conn.type || 'mysql') : 'mysql';
  }

  function visibleSqlTabs() {
    var type = currentConnectionType();
    return state.sqlTabs.filter(function (tab) {
      return String(tab.connectionType || 'mysql') === type;
    });
  }

  function rememberTabForConnection(connectionId, tabId) {
    if (!connectionId || !tabId) return;
    state.lastTabByConnection[connectionId] = tabId;
  }

  // 在离开当前连接前调用：把编辑器内容写回 tab，并记住这个连接活跃在哪个 tab
  function saveEditorSession() {
    syncActiveTabFromEditor();
    if (state.activeId && state.activeSqlTabId) {
      rememberTabForConnection(state.activeId, state.activeSqlTabId);
    }
  }

  // 切换到目标连接后调用：恢复该连接上次活跃的 tab；没有则新建一个属于它的 tab
  function restoreTabForConnection(conn) {
    if (!conn) return;
    var target = null;
    var rememberedId = state.lastTabByConnection[conn.id];
    if (rememberedId) {
      var remembered = findSqlTab(rememberedId);
      if (remembered && remembered.connectionId === conn.id) target = remembered;
    }
    if (!target) {
      for (var i = 0; i < state.sqlTabs.length; i++) {
        if (state.sqlTabs[i].connectionId === conn.id) { target = state.sqlTabs[i]; break; }
      }
    }
    if (!target) {
      target = newSqlTab('', conn.id, conn.type);
      state.sqlTabs.push(target);
    }
    state.activeSqlTabId = target.id;
    rememberTabForConnection(conn.id, target.id);
    loadSqlTabIntoEditor(target);
    renderSqlTabs();
    saveSqlTabsNow();
  }

  function updateSqlTabTitleDom(tab) {
    if (!tab) return;
    var box = $('sqlTabs');
    if (!box) return;
    var items = box.querySelectorAll('.sql-tab');
    for (var i = 0; i < items.length; i++) {
      if (items[i].getAttribute('data-sql-tab') !== tab.id) continue;
      var titleNode = items[i].querySelector('.sql-tab-title');
      if (titleNode) titleNode.textContent = tab.title;
      items[i].setAttribute('title', tab.title);
      return;
    }
  }

  function syncActiveTabFromEditor() {
    var tab = activeSqlTab();
    var input = $('sqlInput');
    if (!tab || !input) return;
    tab.sql = input.value;
    tab.scrollTop = input.scrollTop;
    tab.selStart = input.selectionStart || 0;
    tab.selEnd = input.selectionEnd || 0;
    if (!tab.customTitle) {
      var title = sqlTabTitleFromSql(tab.sql);
      if (title !== tab.title) {
        tab.title = title;
        updateSqlTabTitleDom(tab);
      }
    }
  }

  function loadSqlTabIntoEditor(tab) {
    var input = $('sqlInput');
    if (!tab || !input) return;
    input.value = tab.sql || '';
    var length = input.value.length;
    var selStart = Math.max(0, Math.min(Number(tab.selStart) || 0, length));
    var selEnd = Math.max(selStart, Math.min(Number(tab.selEnd) || selStart, length));
    input.setSelectionRange(selStart, selEnd);
    var scrollTop = Math.max(0, Number(tab.scrollTop) || 0);
    input.scrollTop = scrollTop;
    updateEditorUi();
    scheduleSqlHighlight();
    closeSuggest();
    updateFavoriteButton();
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () {
        input.scrollTop = scrollTop;
        syncSqlHighlightScroll();
      });
    }
  }

  function scrollSqlTabIntoView() {
    var box = $('sqlTabs');
    if (!box) return;
    var active = box.querySelector('.sql-tab.active');
    if (!active) return;
    var boxRect = box.getBoundingClientRect();
    var tabRect = active.getBoundingClientRect();
    if (tabRect.left < boxRect.left) {
      box.scrollLeft -= (boxRect.left - tabRect.left + 4);
    } else if (tabRect.right > boxRect.right) {
      box.scrollLeft += (tabRect.right - boxRect.right + 4);
    }
  }

  function renderSqlTabs() {
    var box = $('sqlTabs');
    if (!box) return;
    box.innerHTML = visibleSqlTabs().map(function (tab) {
      var active = tab.id === state.activeSqlTabId;
      return '<div class="sql-tab' + (active ? ' active' : '') + '" role="tab" tabindex="'
        + (active ? '0' : '-1') + '" aria-selected="' + (active ? 'true' : 'false')
        + '" data-sql-tab="' + esc(tab.id) + '" title="' + esc(tab.title) + '">'
        + '<span class="sql-tab-title">' + esc(tab.title) + '</span>'
        + '<button class="sql-tab-close" type="button" data-sql-tab-close="' + esc(tab.id)
        + '" title="关闭标签页" aria-label="关闭标签页">×</button></div>';
    }).join('');
    scrollSqlTabIntoView();
  }

  function syncSqlTabActiveDom() {
    var box = $('sqlTabs');
    if (!box) return;
    var items = box.querySelectorAll('.sql-tab');
    for (var i = 0; i < items.length; i++) {
      var active = items[i].getAttribute('data-sql-tab') === state.activeSqlTabId;
      items[i].classList.toggle('active', active);
      items[i].setAttribute('aria-selected', active ? 'true' : 'false');
      items[i].setAttribute('tabindex', active ? '0' : '-1');
    }
    scrollSqlTabIntoView();
  }

  async function persistSqlTabs() {
    if (!state.sqlTabs.length) return;
    var tabs = state.sqlTabs.map(function (tab) {
      return {
        id: tab.id,
        title: tab.title,
        customTitle: !!tab.customTitle,
        sql: tab.sql || '',
        scrollTop: Number(tab.scrollTop) || 0,
        selStart: Number(tab.selStart) || 0,
        selEnd: Number(tab.selEnd) || 0,
        connectionId: tab.connectionId || '',
        connectionType: tab.connectionType || ''
      };
    });
    await persistKey(STORE.sqlTabs, tabs);
    await persistKey(STORE.activeSqlTabId, state.activeSqlTabId);
    await persistKey(STORE.lastTabByConnection, state.lastTabByConnection);
  }

  async function saveSqlTabsNow() {
    if (sqlSaveTimer) {
      clearTimeout(sqlSaveTimer);
      sqlSaveTimer = 0;
    }
    await persistSqlTabs();
  }

  function saveCurrentSqlSoon() {
    syncActiveTabFromEditor();
    if (sqlSaveTimer) clearTimeout(sqlSaveTimer);
    sqlSaveTimer = setTimeout(saveCurrentSqlNow, 300);
  }
  async function saveCurrentSqlNow() {
    sqlSaveTimer = 0;
    await persistSqlTabs();
  }

  function initSqlTabs() {
    if (!state.sqlTabs.length) {
      var migrated = state.sqlByConnection && typeof state.sqlByConnection === 'object'
        ? state.sqlByConnection : {};
      Object.keys(migrated).forEach(function (connectionId) {
        var text = String(migrated[connectionId] || '');
        if (!text.trim()) return;
        var conn = findConnection(connectionId);
        var tab = newSqlTab(text, connectionId, conn ? conn.type : 'mysql');
        tab.selStart = tab.selEnd = tab.sql.length;
        state.sqlTabs.push(tab);
        if (!state.activeSqlTabId && connectionId === state.activeId) {
          state.activeSqlTabId = tab.id;
        }
      });
      if (!state.sqlTabs.length) {
        var blank = newSqlTab('');
        state.sqlTabs.push(blank);
        state.activeSqlTabId = blank.id;
      }
    }
    // 老数据里的 tab 没有连接归属：回填到当前连接，避免切换后消失
    var fallbackConn = activeConnection();
    state.sqlTabs.forEach(function (tab) {
      if (!tab.connectionId) {
        tab.connectionId = fallbackConn ? fallbackConn.id : '';
        tab.connectionType = fallbackConn ? fallbackConn.type : 'mysql';
      }
      if (!tab.connectionType) tab.connectionType = 'mysql';
      if (fallbackConn && tab.connectionId === fallbackConn.id
          && !state.lastTabByConnection[fallbackConn.id]) {
        state.lastTabByConnection[fallbackConn.id] = tab.id;
      }
    });
    if (!state.activeSqlTabId || !findSqlTab(state.activeSqlTabId)) {
      state.activeSqlTabId = state.sqlTabs[0].id;
    }
    // 优先恢复当前连接上次活跃的 tab
    var activeConn = activeConnection();
    if (activeConn) {
      var lastId = state.lastTabByConnection[activeConn.id];
      var lastTab = lastId ? findSqlTab(lastId) : null;
      if (lastTab && lastTab.connectionId === activeConn.id) state.activeSqlTabId = lastTab.id;
    }
    renderSqlTabs();
    loadSqlTabIntoEditor(activeSqlTab());
    saveSqlTabsNow();
  }

  function createSqlTab() {
    syncActiveTabFromEditor();
    var tab = newSqlTab(''); // 自动归属当前连接
    state.sqlTabs.push(tab);
    state.activeSqlTabId = tab.id;
    rememberTabForConnection(state.activeId, tab.id);
    loadSqlTabIntoEditor(tab);
    renderSqlTabs();
    saveSqlTabsNow();
    var input = $('sqlInput');
    if (input) input.focus();
  }

  function switchSqlTab(id) {
    if (!id || id === state.activeSqlTabId) return;
    var target = findSqlTab(id);
    if (!target) return;
    syncActiveTabFromEditor();
    state.activeSqlTabId = id;
    rememberTabForConnection(state.activeId, id);
    loadSqlTabIntoEditor(target);
    syncSqlTabActiveDom();
    saveSqlTabsNow();
  }

  function closeSqlTab(id) {
    var index = state.sqlTabs.findIndex(function (tab) { return tab.id === id; });
    if (index < 0) return;
    syncActiveTabFromEditor();
    var wasActive = state.activeSqlTabId === id;
    var closing = state.sqlTabs[index];
    state.sqlTabs.splice(index, 1);
    if (closing && state.lastTabByConnection[closing.connectionId] === id) {
      delete state.lastTabByConnection[closing.connectionId];
    }
    if (wasActive) {
      // 只在当前连接可见的 tab 之间切换；没有则补一个属于当前连接的空 tab
      var visible = visibleSqlTabs();
      var next;
      if (visible.length) {
        next = visible[Math.min(index, visible.length - 1)];
      } else {
        next = newSqlTab('');
        state.sqlTabs.push(next);
      }
      state.activeSqlTabId = next.id;
      rememberTabForConnection(state.activeId, next.id);
      loadSqlTabIntoEditor(next);
    }
    renderSqlTabs();
    saveSqlTabsNow();
    if (wasActive) {
      var input = $('sqlInput');
      if (input) input.focus();
    }
  }

  function startRenameSqlTab(id) {
    var tab = findSqlTab(id);
    var box = $('sqlTabs');
    if (!tab || !box) return;
    var items = box.querySelectorAll('.sql-tab');
    var tabElement = null;
    for (var i = 0; i < items.length; i++) {
      if (items[i].getAttribute('data-sql-tab') === id) {
        tabElement = items[i];
        break;
      }
    }
    if (!tabElement) return;
    var titleEl = tabElement.querySelector('.sql-tab-title');
    if (!titleEl || titleEl.querySelector('.sql-tab-rename-input')) return;
    titleEl.textContent = '';
    var input = document.createElement('input');
    input.className = 'sql-tab-rename-input';
    input.type = 'text';
    input.value = tab.title;
    input.maxLength = 80;
    input.setAttribute('aria-label', '标签页名称');
    titleEl.appendChild(input);
    input.focus();
    input.select();
    var done = false;
    function finish(commit, restoreFocus) {
      if (done) return;
      done = true;
      if (commit) {
        var value = input.value.trim();
        if (value) {
          tab.customTitle = true;
          tab.title = value;
        } else {
          tab.customTitle = false;
          tab.title = sqlTabTitleFromSql(tab.sql);
        }
      }
      titleEl.textContent = tab.title;
      tabElement.setAttribute('title', tab.title);
      saveSqlTabsNow();
      if (restoreFocus) tabElement.focus();
    }
    input.addEventListener('keydown', function (event) {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        finish(true, true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finish(false, true);
      }
    });
    input.addEventListener('click', function (event) { event.stopPropagation(); });
    input.addEventListener('dblclick', function (event) { event.stopPropagation(); });
    input.addEventListener('blur', function () { finish(true, false); });
  }
  function insertAtCursor(text) {
    var input = $('sqlInput');
    if (!input) return;
    var start = input.selectionStart || 0;
    var end = input.selectionEnd || 0;
    input.value = input.value.slice(0, start) + text + input.value.slice(end);
    var pos = start + text.length;
    input.selectionStart = input.selectionEnd = pos;
    input.focus();
    updateEditorUi();
    scheduleSqlHighlight();
    scheduleSuggest();
    saveCurrentSqlSoon();
  }

  function stripSqlLiterals(sql) {
    var out = '';
    var i = 0;
    var n = sql.length;
    while (i < n) {
      var ch = sql[i];
      var next = sql[i + 1];
      if (ch === '-' && next === '-') {
        while (i < n && sql[i] !== '\n') i++;
        out += ' ';
      } else if (ch === '#') {
        while (i < n && sql[i] !== '\n') i++;
        out += ' ';
      } else if (ch === '/' && next === '*') {
        i += 2;
        while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        i = Math.min(n, i + 2);
        out += ' ';
      } else if (ch === '\'' || ch === '"' || ch === '`') {
        var q = ch;
        i++;
        while (i < n) {
          if (sql[i] === '\\') { i += 2; continue; }
          if (sql[i] === q) {
            if (sql[i + 1] === q) { i += 2; continue; }
            i++;
            break;
          }
          i++;
        }
        out += ' ';
      } else {
        out += ch;
        i++;
      }
    }
    return out;
  }
  function splitSqlStatements(sql) {
    var out = [];
    var text = String(sql || '');
    var start = 0;
    var i = 0;
    var n = text.length;
    var quote = '';
    while (i < n) {
      var ch = text[i];
      var next = text[i + 1];
      if (quote) {
        if (ch === '\\') { i += 2; continue; }
        if (ch === quote) {
          if (text[i + 1] === quote) { i += 2; continue; }
          quote = '';
        }
        i++;
        continue;
      }
      if (ch === '\'' || ch === '"' || ch === '`') {
        quote = ch;
        i++;
        continue;
      }
      if (ch === '-' && next === '-') {
        i += 2;
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      if (ch === '#') {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i = Math.min(n, i + 2);
        continue;
      }
      if (ch === ';') {
        var part = text.slice(start, i);
        if (part.trim()) {
          out.push({ text: part.trim(), start: start, end: i + 1 });
        }
        start = i + 1;
      }
      i++;
    }
    var tail = text.slice(start);
    if (tail.trim()) out.push({ text: tail.trim(), start: start, end: n });
    return out;
  }
  // Unified statement splitter: ES uses Dev Tools request syntax, others use SQL.
  function statementsFor(conn, text) {
    if (conn && conn.type === 'elasticsearch' && window.ESClient) {
      return ESClient.splitRequests(text).map(function (req) {
        var lines = String(text || '').split('\n');
        var start = 0;
        for (var i = 0; i < Math.min(req.startLine - 1, lines.length); i++) start += lines[i].length + 1;
        var end = Math.min(text.length, start + req.text.length);
        return { text: req.text, start: start, end: end };
      });
    }
    return splitSqlStatements(text);
  }
  function firstKeyword(sql) {
    var clean = stripSqlLiterals(sql).replace(/^\s+/, '');
    var m = clean.match(/^([A-Za-z]+)/);
    return m ? m[1].toUpperCase() : '';
  }
  function classifyStatement(sql) {
    var first = firstKeyword(sql);
    if (!first) return 'other';
    if (DML_KEYWORDS.indexOf(first) >= 0) return 'dml';
    if (DDL_KEYWORDS.indexOf(first) >= 0) return 'ddl';
    if (READ_KEYWORDS.indexOf(first) >= 0) {
      if (first === 'WITH') {
        var clean = stripSqlLiterals(sql).toUpperCase();
        if (/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|TRUNCATE|RENAME|GRANT|REVOKE)\b/.test(clean)) {
          return /\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(clean) ? 'dml' : 'ddl';
        }
      }
      return 'read';
    }
    return 'other';
  }
  function isReadOnlySql(sql, conn) {
    if (conn && conn.type === 'elasticsearch') return true; // ES requests have no read-only guard here
    var statements = splitSqlStatements(sql);
    if (!statements.length) return true;
    return statements.every(function (stmt) { return classifyStatement(stmt.text) === 'read'; });
  }
  function isReadOnlyEsRequest(req) {
    var method = String((req && req.method) || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') return true;
    if (method !== 'POST') return false;
    var path = String((req && req.path) || '').split('?')[0].toLowerCase();
    // Search-style POST endpoints are read-only in Elasticsearch.
    return /(?:^|\/)_(?:search|count|mget|msearch|validate\/query|field_caps|terms_enum)(?:\/|$)/.test(path);
  }
  // 直连关系型数据库（支持自动 LIMIT / 表数据预览）；网站接口走站点自己的分页规则，不在此列
  function isDirectSqlType(type) {
    return type === 'mysql' || type === 'postgres' || type === 'sqlite';
  }

  // 扫描顶层（括号深度 0）的单词 token，跳过字符串、引号标识符与注释；返回原始下标以便在
  // 不破坏注释/字面量的前提下定位 LIMIT、FOR UPDATE 等子句的位置。
  function topLevelWords(sql) {
    var text = String(sql || '');
    var out = [];
    var depth = 0;
    var i = 0;
    var n = text.length;
    while (i < n) {
      var ch = text[i];
      var next = text[i + 1];
      if ((ch === '-' && next === '-') || ch === '#') {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i = Math.min(n, i + 2);
        continue;
      }
      if (ch === '\'' || ch === '"' || ch === '`') {
        var q = ch;
        i++;
        while (i < n) {
          if (text[i] === '\\' && q !== '`') { i += 2; continue; }
          if (text[i] === q) {
            if (text[i + 1] === q) { i += 2; continue; }
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (ch === '(') { depth++; i++; continue; }
      if (ch === ')') { if (depth > 0) depth--; i++; continue; }
      if (/[A-Za-z_]/.test(ch)) {
        var st = i;
        while (i < n && /[A-Za-z0-9_$]/.test(text[i])) i++;
        if (depth === 0) out.push({ word: text.slice(st, i).toUpperCase(), start: st, end: i });
        continue;
      }
      i++;
    }
    return out;
  }

  // 给单条 SELECT / WITH…SELECT 追加 LIMIT；已有 LIMIT/FETCH 或非查询语句返回 null（不改写）。
  function applyAutoLimitToStatement(text, limit) {
    var body = String(text || '');
    if (!body.trim()) return null;
    var first = firstKeyword(body);
    if (first !== 'SELECT' && first !== 'WITH') return null;
    if (classifyStatement(body) !== 'read') return null;
    var words = topLevelWords(body);
    if (!words.length) return null;
    for (var i = 0; i < words.length; i++) {
      if (words[i].word === 'LIMIT' || words[i].word === 'FETCH') return null;
    }
    // LIMIT 必须写在 FOR UPDATE / FOR SHARE / LOCK IN SHARE MODE 之前
    var lockAt = -1;
    for (var j = 0; j < words.length; j++) {
      var w = words[j].word;
      var nw = words[j + 1] ? words[j + 1].word : '';
      if (w === 'FOR' && (nw === 'UPDATE' || nw === 'SHARE' || nw === 'NO' || nw === 'KEY')) {
        lockAt = words[j].start;
        break;
      }
      if (w === 'LOCK' && nw === 'IN') { lockAt = words[j].start; break; }
    }
    if (lockAt >= 0) {
      return body.slice(0, lockAt).replace(/\s+$/, '') + '\nLIMIT ' + limit + ' ' + body.slice(lockAt);
    }
    // 另起一行追加：即使语句末尾是 -- 行注释也不会把 LIMIT 吞进注释
    return body + '\nLIMIT ' + limit;
  }

  // 逐条处理多语句文本，返回 { sql, applied }；未改动时原样返回输入。
  function applyAutoLimitSql(sql, limit) {
    var text = String(sql || '');
    var parts = splitSqlStatements(text);
    if (!parts.length) return { sql: text, applied: false };
    var applied = false;
    var out = '';
    var cursor = 0;
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      var raw = text.slice(p.start, p.end);
      var lead = (raw.match(/^\s*/) || [''])[0];
      var trimmed = raw.trim();
      var semi = trimmed.slice(-1) === ';' ? ';' : '';
      var stmtText = semi ? trimmed.slice(0, -1) : trimmed;
      var rewritten = applyAutoLimitToStatement(stmtText, limit);
      out += text.slice(cursor, p.start);
      if (rewritten !== null) {
        applied = true;
        out += lead + rewritten + semi;
      } else {
        out += raw;
      }
      cursor = p.end;
    }
    out += text.slice(cursor);
    return { sql: applied ? out : text, applied: applied };
  }

  // ===== 主键 / 唯一索引等值查询识别 =====
  // 若单表 SELECT 的 WHERE（顶层 AND 合取）包含主键列或单列唯一索引的等值常量条件，
  // 结果最多 1 行：无需自动追加 LIMIT、无需后台 COUNT，也无需服务端分页。
  function sqlTokens(sql) {
    var text = String(sql || '');
    var out = [];
    var i = 0;
    var n = text.length;
    while (i < n) {
      var ch = text[i];
      var next = text[i + 1];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '-' && next === '-') {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      if (ch === '#') {
        while (i < n && text[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < n && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i = Math.min(n, i + 2);
        continue;
      }
      if (ch === "'") {
        var st = i; i++;
        while (i < n) {
          if (text[i] === '\\') { i += 2; continue; }
          if (text[i] === "'") {
            if (text[i + 1] === "'") { i += 2; continue; }
            i++;
            break;
          }
          i++;
        }
        out.push({ type: 'string', value: text.slice(st + 1, Math.max(st + 1, i - 1)), start: st, end: i });
        continue;
      }
      if (ch === '`' || ch === '"' || ch === '[') {
        var close = ch === '[' ? ']' : ch;
        var st2 = i; i++;
        while (i < n) {
          if (close !== ']' && text[i] === '\\') { i += 2; continue; }
          if (text[i] === close) {
            if (close !== ']' && text[i + 1] === close) { i += 2; continue; }
            i++;
            break;
          }
          i++;
        }
        out.push({ type: 'ident', value: text.slice(st2 + 1, Math.max(st2 + 1, i - 1)), start: st2, end: i });
        continue;
      }
      if (/[0-9]/.test(ch) || (ch === '.' && next && /[0-9]/.test(next))) {
        var st3 = i;
        while (i < n && /[0-9]/.test(text[i])) i++;
        if (text[i] === '.') {
          i++;
          while (i < n && /[0-9]/.test(text[i])) i++;
        }
        if ((text[i] === 'e' || text[i] === 'E')
          && (/[0-9]/.test(text[i + 1] || '')
            || ((text[i + 1] === '+' || text[i + 1] === '-') && /[0-9]/.test(text[i + 2] || '')))) {
          i += 2;
          while (i < n && /[0-9]/.test(text[i])) i++;
        }
        out.push({ type: 'number', value: text.slice(st3, i), start: st3, end: i });
        continue;
      }
      if (/[A-Za-z_\u0080-\uffff]/.test(ch)) {
        var st4 = i;
        while (i < n && /[A-Za-z0-9_$\u0080-\uffff]/.test(text[i])) i++;
        var word = text.slice(st4, i);
        out.push({ type: 'word', value: word, upper: word.toUpperCase(), start: st4, end: i });
        continue;
      }
      var three = text.slice(i, i + 3);
      if (three === '<=>') {
        out.push({ type: 'op', value: three, start: i, end: i + 3 });
        i += 3;
        continue;
      }
      var two = text.slice(i, i + 2);
      if (two === '<=' || two === '>=' || two === '<>' || two === '!=' || two === '||' || two === '&&' || two === '::') {
        out.push({ type: 'op', value: two, start: i, end: i + 2 });
        i += 2;
        continue;
      }
      if (ch === '=' || ch === '<' || ch === '>') {
        out.push({ type: 'op', value: ch, start: i, end: i + 1 });
        i++;
        continue;
      }
      out.push({ type: 'punct', value: ch, start: i, end: i + 1 });
      i++;
    }
    return out;
  }

  function stripParenRange(tokens, from, to) {
    while (to - from >= 2
      && tokens[from].type === 'punct' && tokens[from].value === '('
      && tokens[to - 1].type === 'punct' && tokens[to - 1].value === ')') {
      var depth = 0;
      var wrapsAll = true;
      for (var i = from; i < to; i++) {
        if (tokens[i].type === 'punct' && tokens[i].value === '(') depth++;
        else if (tokens[i].type === 'punct' && tokens[i].value === ')') {
          depth--;
          if (depth === 0 && i < to - 1) { wrapsAll = false; break; }
        }
      }
      if (!wrapsAll) break;
      from++;
      to--;
    }
    return [from, to];
  }

  function splitTopLevelBy(tokens, from, to, keyword) {
    var segs = [];
    var start = from;
    var depth = 0;
    for (var i = from; i < to; i++) {
      var t = tokens[i];
      if (t.type === 'punct' && t.value === '(') depth++;
      else if (t.type === 'punct' && t.value === ')') { if (depth > 0) depth--; }
      else if (depth === 0 && t.type === 'word' && t.value.toUpperCase() === keyword) {
        segs.push([start, i]);
        start = i + 1;
      }
    }
    segs.push([start, to]);
    return segs;
  }

  function matchUniqueEquality(tokens, from, to, uniqueCols, tableAliases) {
    function isIdentTok(t) { return t && (t.type === 'word' || t.type === 'ident'); }
    function readCol(a, b) {
      if (b - a === 1) {
        return isIdentTok(tokens[a]) ? { qual: '', col: tokens[a].value } : null;
      }
      if (b - a === 3 && tokens[a + 1].type === 'punct' && tokens[a + 1].value === '.'
        && isIdentTok(tokens[a]) && isIdentTok(tokens[a + 2])) {
        return { qual: tokens[a].value, col: tokens[a + 2].value };
      }
      return null;
    }
    function isLiteral(a, b) {
      if (b - a === 1) return tokens[a].type === 'string' || tokens[a].type === 'number';
      if (b - a === 2 && tokens[a].type === 'punct' && (tokens[a].value === '+' || tokens[a].value === '-')
        && tokens[a + 1].type === 'number') return true;
      return false;
    }
    var eqIdx = -1;
    var depth = 0;
    for (var i = from; i < to; i++) {
      var t = tokens[i];
      if (t.type === 'punct' && t.value === '(') depth++;
      else if (t.type === 'punct' && t.value === ')') depth--;
      else if (depth === 0 && t.type === 'op' && t.value === '=') {
        if (eqIdx >= 0) return false;
        eqIdx = i;
      }
    }
    if (eqIdx < 0) return false;
    var leftCol = readCol(from, eqIdx);
    var rightCol = readCol(eqIdx + 1, to);
    var col = null;
    if (leftCol && isLiteral(eqIdx + 1, to)) col = leftCol;
    else if (rightCol && isLiteral(from, eqIdx)) col = rightCol;
    if (!col) return false;
    if (!uniqueCols[String(col.col).toLowerCase()]) return false;
    if (col.qual) {
      if (tableAliases.indexOf(String(col.qual).toLowerCase()) < 0) return false;
    }
    return true;
  }

  function whereHasUniqueEquality(tokens, from, to, uniqueCols, tableAliases) {
    var r = stripParenRange(tokens, from, to);
    from = r[0];
    to = r[1];
    if (to <= from) return false;
    // 顶层出现 OR：不能保证只返回一行（保守放弃优化）
    if (splitTopLevelBy(tokens, from, to, 'OR').length > 1) return false;
    var andSegs = splitTopLevelBy(tokens, from, to, 'AND');
    if (andSegs.length > 1) {
      for (var i = 0; i < andSegs.length; i++) {
        if (whereHasUniqueEquality(tokens, andSegs[i][0], andSegs[i][1], uniqueCols, tableAliases)) return true;
      }
      return false;
    }
    return matchUniqueEquality(tokens, from, to, uniqueCols, tableAliases);
  }

  function uniqueColumnsOfTable(table) {
    var map = {};
    if (!table) return map;
    var cols = Array.isArray(table.columns) ? table.columns : [];
    var priCols = cols.filter(function (c) { return String(c && c.key || '').toUpperCase() === 'PRI'; });
    // 只有单列主键才是唯一键；复合主键的任一列前缀不能保证单行
    if (priCols.length === 1) map[String(priCols[0].name).toLowerCase()] = true;
    cols.forEach(function (c) {
      if (String(c && c.key || '').toUpperCase() === 'UNI') map[String(c.name).toLowerCase()] = true;
    });
    var indexes = Array.isArray(table.indexes) ? table.indexes : [];
    indexes.forEach(function (ix) {
      if (!ix || !Array.isArray(ix.columns)) return;
      var isPrimary = String(ix.name || '').toUpperCase() === 'PRIMARY';
      if ((ix.unique || isPrimary) && ix.columns.length === 1 && ix.columns[0]) {
        map[String(ix.columns[0]).toLowerCase()] = true;
      }
    });
    return map;
  }

  function parseUniqueKeyLookup(sql, tables, database) {
    var text = String(sql || '');
    var parts = splitSqlStatements(text).filter(function (pt) {
      return stripSqlLiterals(pt.text).replace(/[\s;]+/g, '').length > 0;
    });
    if (parts.length !== 1) return null;
    if (firstKeyword(text) !== 'SELECT') return null;
    if (classifyStatement(text) !== 'read') return null;

    var tokens = sqlTokens(text);
    var to = tokens.length;
    while (to > 0 && tokens[to - 1].type === 'punct' && (tokens[to - 1].value === ';')) to--;
    if (!to) return null;

    var depth = 0;
    var fromIdx = -1;
    for (var i = 0; i < to; i++) {
      var t = tokens[i];
      if (t.type === 'punct' && t.value === '(') depth++;
      else if (t.type === 'punct' && t.value === ')') { if (depth > 0) depth--; }
      else if (depth === 0 && t.type === 'word') {
        var up = t.upper || t.value.toUpperCase();
        if (up === 'UNION' || up === 'INTERSECT' || up === 'EXCEPT') return null;
        if (up === 'FROM' && fromIdx < 0) fromIdx = i;
      }
    }
    if (fromIdx < 0) return null;

    function isIdentTok(tk) { return tk && (tk.type === 'word' || tk.type === 'ident'); }
    function kwOf(tk) { return tk && tk.type === 'word' ? tk.value.toUpperCase() : ''; }

    var j = fromIdx + 1;
    if (kwOf(tokens[j]) === 'ONLY') j++;
    if (!isIdentTok(tokens[j])) return null;
    var nameParts = [tokens[j].value];
    j++;
    while (j < to && tokens[j].type === 'punct' && tokens[j].value === '.') {
      if (j + 1 >= to || !isIdentTok(tokens[j + 1])) return null;
      nameParts.push(tokens[j + 1].value);
      j += 2;
    }
    if (nameParts.length > 2) return null;
    var qualifier = nameParts.length === 2 ? nameParts[0] : '';
    var tableName = nameParts.length === 2 ? nameParts[1] : nameParts[0];
    if (qualifier) {
      var dbLow = String(database || '').toLowerCase();
      if (!dbLow || qualifier.toLowerCase() !== dbLow) return null;
    }

    var AFTER_TABLE = { WHERE: 1, GROUP: 1, HAVING: 1, ORDER: 1, LIMIT: 1, OFFSET: 1, FETCH: 1, FOR: 1, LOCK: 1, WINDOW: 1 };
    var JOIN_KW = { JOIN: 1, LEFT: 1, RIGHT: 1, INNER: 1, OUTER: 1, CROSS: 1, FULL: 1, NATURAL: 1, STRAIGHT_JOIN: 1, ON: 1, USING: 1 };
    var alias = '';
    if (j < to && kwOf(tokens[j]) === 'AS') {
      if (j + 1 >= to || !isIdentTok(tokens[j + 1])) return null;
      alias = tokens[j + 1].value;
      j += 2;
    } else if (j < to && isIdentTok(tokens[j])
      && !AFTER_TABLE[kwOf(tokens[j])] && !JOIN_KW[kwOf(tokens[j])]) {
      alias = tokens[j].value;
      j++;
    }
    if (j < to) {
      var nt = tokens[j];
      if (nt.type === 'punct' && nt.value === ',') return null;
      if (!(nt.type === 'word' && AFTER_TABLE[kwOf(nt)])) return null;
    }

    depth = 0;
    var whereIdx = -1;
    for (var w = j; w < to; w++) {
      var tw = tokens[w];
      if (tw.type === 'punct' && tw.value === '(') depth++;
      else if (tw.type === 'punct' && tw.value === ')') { if (depth > 0) depth--; }
      else if (depth === 0 && kwOf(tw) === 'WHERE') { whereIdx = w; break; }
    }
    if (whereIdx < 0) return null;

    var STOP_KW = { GROUP: 1, HAVING: 1, ORDER: 1, LIMIT: 1, OFFSET: 1, FETCH: 1, FOR: 1, LOCK: 1, WINDOW: 1, UNION: 1, INTERSECT: 1, EXCEPT: 1, PROCEDURE: 1 };
    var whereEnd = to;
    depth = 0;
    for (var e = whereIdx + 1; e < to; e++) {
      var te = tokens[e];
      if (te.type === 'punct' && te.value === '(') depth++;
      else if (te.type === 'punct' && te.value === ')') { if (depth > 0) depth--; }
      else if (depth === 0 && te.type === 'word' && STOP_KW[kwOf(te)]) { whereEnd = e; break; }
    }
    if (whereEnd <= whereIdx + 1) return null;

    var lowName = String(tableName).toLowerCase();
    var table = null;
    for (var ti = 0; ti < (tables || []).length; ti++) {
      if (String(tables[ti].name || '').toLowerCase() === lowName) { table = tables[ti]; break; }
    }
    if (!table || table.type === 'view') return null;
    var uniqueCols = uniqueColumnsOfTable(table);
    if (!Object.keys(uniqueCols).length) return null;
    var aliases = [String(table.name).toLowerCase(), String(tableName).toLowerCase()];
    if (alias) aliases.push(String(alias).toLowerCase());
    if (!whereHasUniqueEquality(tokens, whereIdx + 1, whereEnd, uniqueCols, aliases)) return null;
    return { table: table.name, column: '' };
  }

  // ===== 自动分页时的稳定排序 =====
  // 自动分页查询若未写 ORDER BY，翻页查询顺序可能不一致导致漏行/重复：
  // 自动选取主键 > 唯一索引 > 首列作为排序字段；无法定位单表或含 GROUP/DISTINCT/聚合时退化为 ORDER BY 1。
  function hasTopLevelOrderBy(sql) {
    var tokens = sqlTokens(sql);
    var depth = 0;
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (t.type === 'punct' && t.value === '(') depth++;
      else if (t.type === 'punct' && t.value === ')') { if (depth > 0) depth--; }
      else if (depth === 0 && t.type === 'word') {
        var up = t.upper || t.value.toUpperCase();
        if (up === 'ORDER' && tokens[i + 1] && tokens[i + 1].type === 'word'
          && (tokens[i + 1].upper || tokens[i + 1].value.toUpperCase()) === 'BY') return true;
      }
    }
    return false;
  }

  function parseSimpleSelectSource(tokens, to, database) {
    var depth = 0;
    var fromIdx = -1;
    var i;
    for (i = 0; i < to; i++) {
      var t = tokens[i];
      if (t.type === 'punct' && t.value === '(') depth++;
      else if (t.type === 'punct' && t.value === ')') { if (depth > 0) depth--; }
      else if (depth === 0 && t.type === 'word') {
        var up = t.upper || t.value.toUpperCase();
        if (up === 'UNION' || up === 'INTERSECT' || up === 'EXCEPT') return null;
        if (up === 'FROM' && fromIdx < 0) fromIdx = i;
      }
    }
    if (fromIdx < 0) return null;

    function isIdentTok(tk) { return tk && (tk.type === 'word' || tk.type === 'ident'); }
    function kwOf(tk) { return tk && tk.type === 'word' ? tk.value.toUpperCase() : ''; }

    var j = fromIdx + 1;
    if (kwOf(tokens[j]) === 'ONLY') j++;
    if (!isIdentTok(tokens[j])) return null;
    var parts = [tokens[j].value];
    j++;
    while (j < to && tokens[j].type === 'punct' && tokens[j].value === '.') {
      if (j + 1 >= to || !isIdentTok(tokens[j + 1])) return null;
      parts.push(tokens[j + 1].value);
      j += 2;
    }
    if (parts.length > 2) return null;
    var qualifier = parts.length === 2 ? parts[0] : '';
    var tableName = parts.length === 2 ? parts[1] : parts[0];
    if (qualifier) {
      var dbLow = String(database || '').toLowerCase();
      if (!dbLow || qualifier.toLowerCase() !== dbLow) return null;
    }

    var AFTER_TABLE = { WHERE: 1, GROUP: 1, HAVING: 1, ORDER: 1, LIMIT: 1, OFFSET: 1, FETCH: 1, FOR: 1, LOCK: 1, WINDOW: 1 };
    var JOIN_KW = { JOIN: 1, LEFT: 1, RIGHT: 1, INNER: 1, OUTER: 1, CROSS: 1, FULL: 1, NATURAL: 1, STRAIGHT_JOIN: 1, ON: 1, USING: 1 };
    var alias = '';
    if (j < to && kwOf(tokens[j]) === 'AS') {
      if (j + 1 >= to || !isIdentTok(tokens[j + 1])) return null;
      alias = tokens[j + 1].value;
      j += 2;
    } else if (j < to && isIdentTok(tokens[j])
      && !AFTER_TABLE[kwOf(tokens[j])] && !JOIN_KW[kwOf(tokens[j])]) {
      alias = tokens[j].value;
      j++;
    }
    if (j < to) {
      var nt = tokens[j];
      if (nt.type === 'punct' && nt.value === ',') return null;
      if (!(nt.type === 'word' && AFTER_TABLE[kwOf(nt)])) return null;
    }
    return { fromIdx: fromIdx, tableName: tableName, alias: alias };
  }

  function quoteOrderIdent(type, name) {
    var v = String(name || '').replace(/[`"\[\]]/g, '');
    return (type === 'postgres' || type === 'sqlite') ? '"' + v + '"' : '`' + v + '`';
  }

  function pickOrderColumns(table) {
    if (!table || !Array.isArray(table.columns) || !table.columns.length) return null;
    var indexed = table.columns.map(function (c, i) { return { c: c, i: i }; });
    indexed.sort(function (a, b) {
      var ao = Number(a.c && a.c.ordinal);
      var bo = Number(b.c && b.c.ordinal);
      if (!isFinite(ao) || ao <= 0) ao = 100000 + a.i;
      if (!isFinite(bo) || bo <= 0) bo = 100000 + b.i;
      return ao - bo;
    });
    var cols = indexed.map(function (x) { return x.c; });
    var primaries = cols.filter(function (c) { return String(c.key || '').toUpperCase() === 'PRI' && c.name; });
    if (primaries.length) return primaries.map(function (c) { return c.name; });
    var uniques = cols.filter(function (c) { return String(c.key || '').toUpperCase() === 'UNI' && c.name; });
    if (uniques.length) return [uniques[0].name];
    var indexes = Array.isArray(table.indexes) ? table.indexes : [];
    for (var i = 0; i < indexes.length; i++) {
      var ix = indexes[i];
      if (!ix || !ix.unique || !Array.isArray(ix.columns) || !ix.columns.length) continue;
      var names = ix.columns.filter(Boolean);
      if (names.length) return names;
    }
    return cols[0] && cols[0].name ? [cols[0].name] : null;
  }

  function selectAllowsRowOrder(tokens, fromIdx, to) {
    var AGG = { COUNT: 1, SUM: 1, AVG: 1, MIN: 1, MAX: 1, GROUP_CONCAT: 1, STRING_AGG: 1, ARRAY_AGG: 1, JSON_AGG: 1, JSONB_AGG: 1, BOOL_AND: 1, BOOL_OR: 1, EVERY: 1, STDDEV: 1, VARIANCE: 1 };
    var depth = 0;
    for (var i = 0; i < to; i++) {
      var t = tokens[i];
      if (t.type === 'punct' && t.value === '(') depth++;
      else if (t.type === 'punct' && t.value === ')') { if (depth > 0) depth--; }
      else if (depth === 0 && t.type === 'word') {
        var up = t.upper || t.value.toUpperCase();
        if (up === 'GROUP' || up === 'HAVING') return false;
        if (i > 0 && i < fromIdx) {
          if (up === 'DISTINCT') return false;
          if (AGG[up]) {
            var nt = tokens[i + 1];
            if (nt && nt.type === 'punct' && nt.value === '(') return false;
          }
        }
      }
    }
    return true;
  }

  function autoOrderByFragment(sql, tables, database, type) {
    var text = String(sql || '');
    if (firstKeyword(text) !== 'SELECT' || classifyStatement(text) !== 'read') return '1';
    var tokens = sqlTokens(text);
    var to = tokens.length;
    while (to > 0 && tokens[to - 1].type === 'punct' && tokens[to - 1].value === ';') to--;
    var info = parseSimpleSelectSource(tokens, to, database);
    if (!info) return '1';
    var table = null;
    var target = String(info.tableName || '').toLowerCase();
    for (var i = 0; i < (tables || []).length; i++) {
      if (String(tables[i].name || '').toLowerCase() === target) { table = tables[i]; break; }
    }
    if (!table || !selectAllowsRowOrder(tokens, info.fromIdx, to)) return '1';
    var cols = pickOrderColumns(table);
    if (!cols || !cols.length) return '1';
    return cols.map(function (c) { return quoteOrderIdent(type, c); }).join(', ');
  }

  function injectOrderByClause(sql, fragment) {
    var text = String(sql || '');
    var tokens = sqlTokens(text);
    var depth = 0;
    var pos = -1;
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (t.type === 'punct' && t.value === '(') { depth++; continue; }
      if (t.type === 'punct' && t.value === ')') { if (depth > 0) depth--; continue; }
      if (depth !== 0) continue;
      if (t.type === 'punct' && t.value === ';') { pos = t.start; break; }
      if (t.type === 'word') {
        var up = t.upper || t.value.toUpperCase();
        if (up === 'LIMIT' || up === 'FETCH') { pos = t.start; break; }
        if (up === 'FOR') {
          var nw = tokens[i + 1] && tokens[i + 1].type === 'word' ? (tokens[i + 1].upper || tokens[i + 1].value.toUpperCase()) : '';
          if (nw === 'UPDATE' || nw === 'SHARE' || nw === 'NO' || nw === 'KEY') { pos = t.start; break; }
        }
        if (up === 'LOCK') {
          var nw2 = tokens[i + 1] && tokens[i + 1].type === 'word' ? (tokens[i + 1].upper || tokens[i + 1].value.toUpperCase()) : '';
          if (nw2 === 'IN') { pos = t.start; break; }
        }
      }
    }
    if (pos < 0) pos = text.length;
    var prefix = text.slice(0, pos).replace(/\s+$/, '');
    var tail = text.slice(pos).trim();
    var out = prefix + '\nORDER BY ' + fragment;
    if (!tail) return out;
    if (tail.charAt(0) === ';') return out + tail;
    return out + ' ' + tail;
  }

  function applyAutoOrderBy(sql, tables, type, database) {
    var text = String(sql || '');
    if (hasTopLevelOrderBy(text)) return text;
    var fragment = autoOrderByFragment(text, tables, database, type);
    if (!fragment) return text;
    return injectOrderByClause(text, fragment);
  }

  async function schemaTablesForLookup(conn, database) {
    var db = database || '';
    var key = conn.id + '|' + db;
    if (state.schema && state.schema.key === key && Array.isArray(state.schema.tables) && state.schema.tables.length) {
      return state.schema.tables;
    }
    try {
      if (conn.type === 'mysql' && window.DBSchemaMeta) {
        var model = await DBSchemaMeta.loadMysql(hostMysqlQuery, {
          host: conn.host,
          port: conn.port || 3306,
          username: conn.username,
          password: conn.password || ''
        }, db);
        return (model && model.tables) || [];
      }
      if (window.DBDrivers) {
        var model2 = await DBDrivers.loadSchema(conn, db);
        return (model2 && model2.tables) || [];
      }
    } catch (e) {
      // 结构读取失败时退回普通分页逻辑，不影响查询执行
    }
    return [];
  }

  // 解析单条 SELECT / WITH…SELECT 末尾的顶层 LIMIT 子句（仅数值字面量）。
  // 支持 LIMIT n、LIMIT n OFFSET m、LIMIT m, n（MySQL/SQLite）；返回子句位置与数值，无法识别时返回 null。
  function parseLimitClause(sql) {
    var text = String(sql || '');
    var parts = splitSqlStatements(text);
    var effective = parts.filter(function (p) {
      return stripSqlLiterals(p.text).replace(/[\s;]+/g, '').length > 0;
    });
    if (effective.length !== 1) return null;
    var first = firstKeyword(text);
    if (first !== 'SELECT' && first !== 'WITH') return null;
    if (classifyStatement(text) !== 'read') return null;
    var words = topLevelWords(text);
    var limitIdx = -1;
    for (var i = 0; i < words.length; i++) {
      if (words[i].word === 'LIMIT') { limitIdx = i; break; }
    }
    if (limitIdx < 0) return null;
    var lockStart = -1;
    for (var j = limitIdx + 1; j < words.length; j++) {
      var w = words[j].word;
      var nw = words[j + 1] ? words[j + 1].word : '';
      if (w === 'FOR' && (nw === 'UPDATE' || nw === 'SHARE' || nw === 'NO' || nw === 'KEY')) {
        lockStart = words[j].start;
        break;
      }
      if (w === 'LOCK' && nw === 'IN') { lockStart = words[j].start; break; }
    }
    var clauseEnd = lockStart >= 0 ? lockStart : text.length;
    var clause = text.slice(words[limitIdx].end, clauseEnd)
      .replace(/--[^\n]*/g, ' ')
      .replace(/#[^\n]*/g, ' ')
      .replace(/\/\*[\s\S]*?\*\//g, ' ');
    if (lockStart < 0) clause = clause.replace(/;\s*$/, '');
    clause = clause.trim();
    var limit = NaN;
    var offset = 0;
    var m;
    if ((m = /^(\d+)$/.exec(clause))) {
      limit = parseInt(m[1], 10);
    } else if ((m = /^(\d+)\s+OFFSET\s+(\d+)$/i.exec(clause))) {
      limit = parseInt(m[1], 10);
      offset = parseInt(m[2], 10);
    } else if ((m = /^(\d+)\s*,\s*(\d+)$/.exec(clause))) {
      offset = parseInt(m[1], 10);
      limit = parseInt(m[2], 10);
    } else {
      return null;
    }
    if (!isFinite(limit) || !isFinite(offset) || limit < 0 || offset < 0) return null;
    return {
      limit: limit,
      offset: offset,
      clauseStart: words[limitIdx].start,
      lockStart: lockStart
    };
  }

  // 用新的 LIMIT / OFFSET 改写原语句，保留 FOR UPDATE 等锁子句与结尾分号。
  function buildLimitSql(sql, parsed, limit, offset) {
    var text = String(sql || '');
    var prefix = text.slice(0, parsed.clauseStart).replace(/\s+$/, '');
    var clause = 'LIMIT ' + limit + (offset > 0 ? ' OFFSET ' + offset : '');
    if (parsed.lockStart >= 0) {
      var rest = text.slice(parsed.lockStart).replace(/;\s*$/, '');
      return prefix + '\n' + clause + ' ' + rest + ';';
    }
    var hadSemi = /;\s*$/.test(text);
    return prefix + '\n' + clause + (hadSemi ? ';' : '');
  }

  // 去掉 LIMIT 子句（及顶层 ORDER BY、锁子句），包一层 COUNT(*) 统计总行数。
  function buildCountSql(sql, parsed) {
    var text = String(sql || '');
    var base = text.slice(0, parsed.clauseStart).replace(/\s+$/, '');
    var words = topLevelWords(base);
    for (var i = 0; i + 1 < words.length; i++) {
      if (words[i].word === 'ORDER' && words[i + 1].word === 'BY') {
        base = base.slice(0, words[i].start).replace(/\s+$/, '');
        break;
      }
    }
    return 'SELECT COUNT(*) AS total FROM (\n' + base + '\n) AS __xt_count';
  }

  function writeGuard(sql) {
    var first = firstKeyword(sql);
    if (first !== 'UPDATE' && first !== 'DELETE') return { ok: true };
    var clean = stripSqlLiterals(sql);
    var whereAt = clean.search(/\bWHERE\b/i);
    if (whereAt < 0) return { ok: false, reason: 'UPDATE/DELETE 缺少 WHERE 条件' };
    var rest = clean.slice(whereAt).replace(/^\s*WHERE\b/i, '');
    rest = rest.replace(/\b(ORDER\s+BY|LIMIT)\b[\s\S]*$/i, '').trim();
    if (!rest) return { ok: false, reason: 'WHERE 后面没有条件' };
    if (/^(true|1)\s*$/i.test(rest)) return { ok: false, reason: 'WHERE 条件恒为真（' + rest + '）' };
    if (/^(\d+)\s*=\s*(\d+)\s*$/.test(rest)) {
      var m = rest.match(/^(\d+)\s*=\s*(\d+)\s*$/);
      if (m[1] === m[2]) return { ok: false, reason: 'WHERE 条件是恒真表达式（' + rest + '）' };
    }
    if (/^([A-Za-z_][\w.]*)\s*=\s*\1\s*$/i.test(rest)) {
      return { ok: false, reason: 'WHERE 条件左右相同（' + rest + '）' };
    }
    return { ok: true };
  }

  function formatSql(sql) {
    var text = String(sql || '');
    var out = '';
    var i = 0;
    var n = text.length;
    while (i < n) {
      var ch = text[i];
      var next = text[i + 1];
      if (ch === '\'' || ch === '"' || ch === '`') {
        var q = ch;
        out += ch;
        i++;
        while (i < n) {
          out += text[i];
          if (text[i] === '\\' && i + 1 < n) { i++; out += text[i]; i++; continue; }
          if (text[i] === q) {
            if (text[i + 1] === q) { i++; out += text[i]; i++; continue; }
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (ch === '-' && next === '-') {
        while (i < n && text[i] !== '\n') { out += text[i]; i++; }
        continue;
      }
      if (ch === '#') {
        while (i < n && text[i] !== '\n') { out += text[i]; i++; }
        continue;
      }
      if (ch === '/' && next === '*') {
        while (i < n && !(text[i] === '*' && text[i + 1] === '/')) { out += text[i]; i++; }
        if (i < n) { out += '*/'; i += 2; }
        continue;
      }
      if (/[A-Za-z0-9_$]/.test(ch)) {
        var start = i;
        while (i < n && /[A-Za-z0-9_$]/.test(text[i])) i++;
        var word = text.slice(start, i);
        out += KEYWORD_SET[word.toUpperCase()] ? word.toUpperCase() : word;
        continue;
      }
      out += ch;
      i++;
    }
    return out.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  }

  function hostMysqlQuery(options) {
    if (window.xtool && xtool.mysql && typeof xtool.mysql.query === 'function') {
      return xtool.mysql.query(options);
    }
    if (window.xtool && typeof xtool.invoke === 'function') {
      return xtool.invoke('mysql.query', options).catch(function (e) {
        if (e && e.code === 'METHOD_NOT_FOUND') {
          throw new Error('当前 xtool 版本缺少 mysql.query 宿主桥接，请更新 xtool Web Runtime。');
        }
        throw e;
      });
    }
    return Promise.reject(new Error('当前宿主不支持数据库直连，请更新 xtool Web Runtime。'));
  }

  function normalizeQueryResponse(res) {
    if (!res) return { resultSets: [], message: '', warnings: '' };
    if (res.success === false) {
      throw new Error(res.message || res.error || '数据库执行失败');
    }
    return {
      resultSets: Array.isArray(res.resultSets) ? res.resultSets.map(function (set) {
        return { columns: set.columns, rows: set.rows, label: set.label || '', json: set.json };
      }) : [],
      message: res.message || '',
      warnings: res.warnings || ''
    };
  }
  async function executeOnConnection(conn, sql, database) {
    if (!conn) throw new Error('没有可用连接');
    var started = performance.now();
    var result;
    if (conn.type === 'website') {
      var site = siteFor(conn);
      if (!site) throw new Error('网站配置不存在：' + (conn.siteId || '未设置'));
      result = await DBSite.query(site, conn, {
        sql: sql,
        database: database || '',
        page: 1,
        pageSize: 1000
      });
    } else if (conn.type === 'mysql') {
      result = await hostMysqlQuery({
        host: conn.host,
        port: conn.port || 3306,
        username: conn.username,
        password: conn.password || '',
        database: database || '',
        sql: sql,
        timeoutMs: 120000
      });
    } else {
      if (!window.DBDrivers) throw new Error('数据库驱动未加载');
      result = await DBDrivers.query(conn, sql, database);
    }
    var normalized = normalizeQueryResponse(result);
    normalized.elapsedMs = performance.now() - started;
    return normalized;
  }

  function resultSetToObjects(set) {
    var columns = (set && Array.isArray(set.columns)) ? set.columns : [];
    var rows = (set && Array.isArray(set.rows)) ? set.rows : [];
    return rows.map(function (row) {
      if (row && typeof row === 'object' && !Array.isArray(row)) return row;
      var out = {};
      columns.forEach(function (col, i) { out[col] = Array.isArray(row) ? row[i] : null; });
      return out;
    });
  }
  function getResultTabs() {
    if (!state.result) return [];
    var tabs = (state.result.resultSets || []).map(function (set, index) {
      return { kind: 'result', index: index };
    });
    if (state.result.message || state.result.warnings) {
      tabs.push({ kind: 'message' });
    }
    if (!tabs.length) tabs.push({ kind: 'message' });
    return tabs;
  }
  function currentResultTab() {
    var tabs = getResultTabs();
    return tabs[state.resultIndex] || tabs[0] || null;
  }
  function currentResultSet() {
    var tab = currentResultTab();
    if (!tab || tab.kind !== 'result') return null;
    return state.result.resultSets[tab.index] || null;
  }

  function fmtCount(n) {
    var v = Number(n);
    if (!isFinite(v)) return String(n === undefined || n === null ? '' : n);
    return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  // 未写 LIMIT 的查询自动分页（无上限）：后台执行 COUNT(*) 统计匹配总行数，返回后更新页码与总数
  function startServerPageCount(res, conn, database) {
    var sp = res && res.serverPage;
    if (!sp || !conn || !sp.countSql || !sp.counting) return;
    executeOnConnection(conn, sp.countSql, database || '').then(function (out) {
      if (state.result !== res || res.serverPage !== sp) return;
      var set = out && out.resultSets && out.resultSets[0];
      var row = set && set.rows && set.rows[0];
      var raw = Array.isArray(row) ? row[0] : (row ? row.total : null);
      var total = Number(raw);
      if (raw === null || raw === undefined || raw === '' || !isFinite(total) || total < 0) {
        throw new Error('无法解析 COUNT 结果');
      }
      sp.total = total;
      sp.counting = false;
      sp.countError = '';
      var pageSize = sp.pageSize || currentPageSize();
      var totalPages = Math.max(1, Math.ceil(total / pageSize));
      if (!sp.loading && state.resultPage > totalPages) {
        loadServerPage(totalPages);
        return;
      }
      if (sp.limit === null || sp.limit === undefined) sp.hasMore = state.resultPage < totalPages;
      renderResults();
    }).catch(function (e) {
      if (state.result !== res || res.serverPage !== sp) return;
      sp.counting = false;
      sp.countError = e && e.message ? e.message : String(e);
      renderResults();
    });
  }

  // 服务端分页结果判定：
  // - limit 为 null（未写 LIMIT 自动分页）：无上限，每页多取 1 行判断是否还有下一页；total 由 COUNT 提供
  // - limit 为数值（显式大 LIMIT）：不超过原 LIMIT 上限，不执行 COUNT
  function applyServerPageResult(sp, offset, fetched) {
    var pageSize = sp.pageSize || currentPageSize();
    var baseOffset = sp.offset || 0;
    var rows = fetched.slice();
    if (sp.limit === null || sp.limit === undefined) {
      sp.capped = false;
      if (rows.length > pageSize) {
        rows.length = pageSize;
        sp.hasMore = true;
      } else {
        sp.hasMore = false;
        if (sp.total === null || sp.total === undefined) sp.total = (offset - baseOffset) + rows.length;
      }
      return rows;
    }
    var remaining = sp.limit - (offset - baseOffset);
    var allowed = Math.max(0, Math.min(pageSize, remaining));
    if (!(allowed > 0)) {
      sp.total = sp.limit;
      sp.capped = true;
      sp.hasMore = false;
      return [];
    }
    if (rows.length > allowed) {
      rows.length = allowed;
      if (remaining <= pageSize) {
        // 原查询 LIMIT 的上限在这一页用尽（含剩余行数正好等于页大小的最后一页）
        sp.total = sp.limit;
        sp.capped = true;
        sp.hasMore = false;
      } else {
        sp.total = null;
        sp.capped = false;
        sp.hasMore = true;
      }
    } else {
      sp.total = (offset - baseOffset) + rows.length;
      sp.capped = false;
      sp.hasMore = false;
    }
    return rows;
  }

  function activeServerPage() {
    var res = state.result;
    if (!res || !res.serverPage) return null;
    var tab = currentResultTab();
    return tab && tab.index === 0 ? res.serverPage : null;
  }

  // 翻页后结果区域回到顶部，避免停留在上一页的滚动位置
  function scrollResultBodyToTop() {
    var body = $('resultBody');
    if (body) body.scrollTop = 0;
  }

  // 服务端分页：把原始 SQL 的 LIMIT 改写为 每页行数(+1 探测) OFFSET 偏移，仅取目标页
  async function loadServerPage(page) {
    var res = state.result;
    if (!res || !res.serverPage || state.querying) return;
    var sp = res.serverPage;
    if (sp.loading) return;
    var conn = resultConnection();
    if (!conn) { toast('找不到结果对应的连接', 'err'); return; }
    var pageSize = sp.pageSize || currentPageSize();
    var baseOffset = sp.offset || 0;
    var unlimited = sp.limit === null || sp.limit === undefined;
    var target = parseInt(page, 10);
    if (!isFinite(target) || target < 1) target = 1;
    var req = (sp.req = (sp.req || 0) + 1);
    if (sp.total !== null && sp.total !== undefined) {
      var knownPages = Math.max(1, Math.ceil(sp.total / pageSize));
      if (target > knownPages) target = knownPages;
    }
    var before = (target - 1) * pageSize;
    if (!unlimited && before >= sp.limit) {
      sp.hasMore = false;
      sp.total = (sp.total !== null && sp.total !== undefined) ? sp.total : sp.limit;
      renderResults();
      toast('已是最后一页', 'info');
      return;
    }
    var offset = baseOffset + before;
    var queryLimit = pageSize + 1;
    if (!unlimited) {
      var remaining = sp.limit - before;
      queryLimit = Math.min(pageSize, remaining) + 1;
    }
    var pageSql = buildLimitSql(sp.originalSql, sp.limitInfo, queryLimit, offset);
    sp.loading = true;
    renderResults();
    try {
      var out = await executeOnConnection(conn, pageSql, res.database || '');
      if (state.result !== res || res.serverPage !== sp || sp.req !== req) return;
      var set = out && out.resultSets && out.resultSets[0];
      var fetched = set && Array.isArray(set.rows) ? set.rows : [];
      var rows = applyServerPageResult(sp, offset, fetched);
      if (!rows.length && target > 1) {
        // 空页：保留当前页数据并标记为最后一页
        sp.total = before;
        sp.capped = false;
        sp.hasMore = false;
        sp.counting = false;
        sp.loading = false;
        renderResults();
        toast('已是最后一页', 'info');
        return;
      }
      if (unlimited && !sp.hasMore) sp.counting = false;
      if (Object.keys(state.rowEdits).length) {
        toast('切换分页后有未保存的行修改被清除', 'info');
      }
      state.rowEdits = {};
      state.rowEditMode = false;
      state.rowDetailIndex = -1;
      hideModal('rowDetailModal');
      res.resultSets = res.resultSets && res.resultSets.length ? res.resultSets : [{}];
      res.resultSets[0] = {
        columns: set && Array.isArray(set.columns) ? set.columns : [],
        rows: rows,
        label: (set && set.label) || '',
        json: set ? set.json : undefined
      };
      res.sql = pageSql;
      if (out && out.elapsedMs !== undefined) res.elapsedMs = out.elapsedMs;
      sp.loading = false;
      state.resultPage = target;
      state.resultIndex = 0;
      renderResults();
      scrollResultBodyToTop();
    } catch (e) {
      if (state.result !== res || res.serverPage !== sp || sp.req !== req) return;
      sp.loading = false;
      renderResults();
      toast('加载分页失败：' + (e && e.message ? e.message : String(e)), 'err');
    }
  }

  function renderResults() {
    var tabsBox = $('resultTabs');
    var toolbar = $('resultToolbar');
    var body = $('resultBody');
    var footer = $('resultFooter');
    if (!tabsBox || !toolbar || !body || !footer) return;
    if (state.queryError) {
      tabsBox.innerHTML = '';
      toolbar.style.display = 'none';
      footer.style.display = 'none';
      body.innerHTML = '<div class="result-error"><div class="result-error-title">执行失败</div><div class="result-error-text">'
        + esc(state.queryError) + '</div></div>';
      return;
    }
    if (!state.result) {
      tabsBox.innerHTML = '';
      toolbar.style.display = 'none';
      footer.style.display = 'none';
      body.innerHTML = '<div class="empty-state result-empty"><div class="empty-icon">'
        + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"></rect><path d="M3 9h18"></path><path d="M9 9v11"></path></svg></div>'
        + '<div class="empty-title">执行 SQL 查看结果</div><div class="empty-sub">连接数据库后，在编辑器输入查询并按 Ctrl/Cmd + Enter</div></div>';
      return;
    }
    var tabs = getResultTabs();
    if (state.resultIndex >= tabs.length) state.resultIndex = Math.max(0, tabs.length - 1);
    tabsBox.innerHTML = tabs.map(function (tab, index) {
      var label = tab.kind === 'message' ? '消息' : '结果 ' + (tab.index + 1);
      var rows = tab.kind === 'result' ? ((state.result.resultSets[tab.index] || {}).rows || []).length : 0;
      if (tab.kind === 'result') {
        var setLabel = (state.result.resultSets[tab.index] || {}).label;
        if (setLabel) label = setLabel;
        var spTab = tab.index === 0 ? state.result.serverPage : null;
        if (spTab) {
          if (spTab.counting) {
            label += ' · 分页查询';
          } else if (spTab.total !== null && spTab.total !== undefined) {
            label += (spTab.capped ? ' · 前 ' : ' · 共 ') + fmtCount(spTab.total) + ' 行';
          } else {
            label += ' · 分页查询';
          }
        } else {
          label += ' · ' + rows + ' 行';
        }
      }
      return '<button type="button" class="result-tab' + (index === state.resultIndex ? ' active' : '')
        + '" data-result-tab="' + index + '">' + esc(label) + '</button>';
    }).join('');
    var tab = tabs[state.resultIndex] || tabs[0];
    if (!tab) return;
    if (tab.kind === 'message') {
      toolbar.style.display = 'none';
      footer.style.display = 'none';
      var messages = [];
      if (state.result.message) messages.push(state.result.message);
      if (state.result.warnings) messages.push('Warnings:\n' + state.result.warnings);
      if (!messages.length) messages.push('执行成功');
      body.innerHTML = '<div class="result-message ok"><div class="message-title">执行成功</div><pre>'
        + esc(messages.join('\n\n')) + '</pre></div>';
      return;
    }
    var set = state.result.resultSets[tab.index] || { columns: [], rows: [] };
    var columns = Array.isArray(set.columns) ? set.columns : [];
    var rows = Array.isArray(set.rows) ? set.rows : [];
    var editCtx = rowEditContext();
    if (!editCtx.editable) state.rowEditMode = false;
    var sp = tab.index === 0 ? state.result.serverPage : null;
    var pageSize = sp ? (sp.pageSize || currentPageSize()) : currentPageSize();
    var totalPages;
    var start;
    var slice;
    var pageNumBase = 0;
    if (sp) {
      // 服务端分页：rows 即当前页数据，翻页由 loadServerPage 重新查询
      totalPages = (sp.total !== null && sp.total !== undefined)
        ? Math.max(1, Math.ceil(sp.total / pageSize)) : 0;
      if (state.resultPage < 1) state.resultPage = 1;
      start = 0;
      slice = rows;
      pageNumBase = (sp.offset || 0) + (state.resultPage - 1) * pageSize;
    } else {
      totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
      if (state.resultPage > totalPages) state.resultPage = totalPages;
      if (state.resultPage < 1) state.resultPage = 1;
      start = (state.resultPage - 1) * pageSize;
      slice = rows.slice(start, start + pageSize);
    }
    toolbar.style.display = 'flex';
    var meta = [];
    if (sp) {
      var spUnlimited = sp.limit === null || sp.limit === undefined;
      if (sp.counting) {
        meta.push('<span class="meta-pill success">第 ' + fmtCount(state.resultPage) + ' 页 · 本页 ' + fmtCount(rows.length) + ' 行 · 统计总行数中…</span>');
      } else if (sp.countError) {
        meta.push('<span class="meta-pill success">第 ' + fmtCount(state.resultPage) + ' 页 · 本页 ' + fmtCount(rows.length) + ' 行</span>');
        meta.push('<span class="meta-pill err" title="' + esc(sp.countError) + '">统计总行数失败</span>');
      } else if (sp.total !== null && sp.total !== undefined) {
        meta.push('<span class="meta-pill success">' + (sp.capped ? '前 ' : '共 ') + fmtCount(sp.total) + ' 行</span>');
      } else {
        meta.push('<span class="meta-pill success">第 ' + fmtCount(state.resultPage) + ' 页 · 本页 ' + fmtCount(rows.length) + ' 行</span>');
      }
      var spTitle = spUnlimited
        ? '未写 LIMIT 的查询已自动按每页 ' + fmtCount(pageSize) + ' 行分页加载（每页多取 1 行探测下一页），并自动执行 COUNT(*) 统计匹配总行数，可一直翻页查看全部数据；编辑器中的 SQL 保持不变'
        : '原查询 LIMIT ' + fmtCount(sp.limit) + (sp.offset ? ' OFFSET ' + fmtCount(sp.offset) : '')
          + ' 大于 ' + SQL_AUTO_PAGE_THRESHOLD + '，已自动按每页 ' + fmtCount(pageSize)
          + ' 行分页查询（翻页时按需查询，不执行 COUNT 统计总数）；编辑器中的 SQL 保持不变';
      meta.push('<span class="meta-pill auto-page" title="' + esc(spTitle) + '">已自动分页 · 每页 ' + fmtCount(pageSize) + ' 行</span>');
    } else {
      meta.push('<span class="meta-pill success">' + fmtCount(rows.length) + ' 行</span>');
    }
    if (state.result.autoLimit) {
      var hitCap = rows.length >= state.result.autoLimit;
      meta.push('<span class="meta-pill auto-limit' + (hitCap ? ' hit' : '') + '" title="多语句查询中未写 LIMIT 的语句已自动加上 LIMIT '
        + state.result.autoLimit + '（安全上限，不自动 COUNT）；需要更多请在 SQL 中显式写 LIMIT / OFFSET">'
        + (hitCap ? '已达自动 LIMIT ' + state.result.autoLimit + ' 上限' : '已自动加 LIMIT ' + state.result.autoLimit) + '</span>');
    }
    if (state.result.elapsedMs !== undefined) meta.push('<span class="meta-pill">' + esc(fmtDuration(state.result.elapsedMs)) + '</span>');
    meta.push('<span class="meta-pill">' + esc(state.result.connectionName || '') + '</span>');
    if (state.result.database) meta.push('<span class="meta-pill">' + esc(state.result.database) + '</span>');
    var isJson = state.resultView === 'json';
    var editBtn = $('btnEditMode');
    if (editBtn) {
      var editableHere = editCtx.editable && !isJson;
      editBtn.style.display = editableHere ? '' : 'none';
      editBtn.classList.toggle('active', editableHere && state.rowEditMode);
      editBtn.classList.toggle('editing', editableHere && state.rowEditMode);
      editBtn.textContent = editableHere && state.rowEditMode ? '退出编辑' : '编辑数据';
    }
    var dirty = 0;
    if (editCtx.editable) {
      Object.keys(state.rowEdits).forEach(function (key) {
        var parts = String(key).split(':');
        if (Number(parts[0]) !== editCtx.setIndex) return;
        dirty += rowChanges(editCtx, Number(parts[1])).length;
      });
      if (dirty) meta.push('<span class="meta-pill dirty">' + dirty + ' 处未保存改动</span>');
    }
    var saveAll = $('btnSaveEdits');
    if (saveAll) {
      saveAll.style.display = (editCtx.editable && dirty) ? '' : 'none';
      saveAll.textContent = '保存改动' + (dirty ? ' (' + dirty + ')' : '');
      saveAll.disabled = rowSaving;
    }
    $('resultMeta').innerHTML = meta.join('');
    if ($('btnViewTable')) $('btnViewTable').classList.toggle('active', !isJson);
    if ($('btnViewJson')) $('btnViewJson').classList.toggle('active', isJson);
    if (isJson) {
      var payload = (set.json !== null && set.json !== undefined) ? set.json : resultSetToObjects(set);
      var jsonText = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
      body.innerHTML = '<pre class="result-json">' + highlightJson(jsonText) + '</pre>';
      footer.style.display = 'none';
      return;
    }
    footer.style.display = 'flex';
    var sizeSelect = $('pageSizeSelect');
    if (sizeSelect) sizeSelect.disabled = !!(sp && sp.loading);
    if (sp) {
      if (sp.loading) {
        $('pageInfo').textContent = '加载中…';
        $('btnPageFirst').disabled = true;
        $('btnPagePrev').disabled = true;
        $('btnPageNext').disabled = true;
        $('btnPageLast').disabled = true;
      } else {
        $('pageInfo').textContent = totalPages
          ? (state.resultPage + ' / ' + totalPages)
          : ('第 ' + state.resultPage + ' 页');
        var hasPrev = state.resultPage > 1;
        var hasNext = totalPages ? (state.resultPage < totalPages) : sp.hasMore;
        $('btnPageFirst').disabled = !hasPrev;
        $('btnPagePrev').disabled = !hasPrev;
        $('btnPageNext').disabled = !hasNext;
        $('btnPageLast').disabled = !totalPages || state.resultPage >= totalPages;
      }
    } else {
      $('pageInfo').textContent = state.resultPage + ' / ' + totalPages;
      $('btnPageFirst').disabled = state.resultPage <= 1;
      $('btnPagePrev').disabled = state.resultPage <= 1;
      $('btnPageNext').disabled = state.resultPage >= totalPages;
      $('btnPageLast').disabled = state.resultPage >= totalPages;
    }
    if (!columns.length && !rows.length) {
      body.innerHTML = '<div class="empty-state result-empty"><div class="empty-title">查询成功，无数据</div></div>';
      footer.style.display = 'none';
      return;
    }
    if (!rows.length) {
      body.innerHTML = '<div class="empty-state result-empty"><div class="empty-title">查询成功，无数据</div>'
        + '<div class="empty-sub">' + (columns.length ? esc(columns.join(', ')) : '') + '</div></div>';
      footer.style.display = 'none';
      return;
    }
    var html = '<div class="result-table-wrapper"><table class="result-table'
      + (state.rowEditMode && editCtx.editable ? ' edit-mode' : '') + '"><thead><tr><th class="row-num">#</th>';
    columns.forEach(function (col) { html += '<th>' + esc(col) + '</th>'; });
    html += '</tr></thead><tbody>';
    slice.forEach(function (row, localIndex) {
      var absoluteIndex = start + localIndex;
      var rowNum = sp ? (pageNumBase + localIndex + 1) : (absoluteIndex + 1);
      var rowEdits = rowEditOf(editCtx.setIndex, absoluteIndex);
      html += '<tr data-row-index="' + absoluteIndex + '"><td class="row-num">' + rowNum + '</td>';
      columns.forEach(function (col, colIndex) {
        var value = Array.isArray(row) ? row[colIndex] : (row ? row[col] : null);
        var e = rowEdits[col];
        var shown = e ? (e.isNull ? null : e.value) : value;
        var changed = !!e && ((e.isNull ? null : String(e.value)) !== originalOf(value));
        var cls = [];
        if (changed) cls.push('cell-edited');
        if (shown === null || shown === undefined) cls.push('cell-null');
        else if (/^-?\d+(\.\d+)?$/.test(String(shown))) cls.push('cell-number');
        html += '<td class="' + cls.join(' ') + '" data-col="' + esc(col) + '">'
          + (shown === null || shown === undefined ? 'NULL' : esc(shown)) + '</td>';
      });
      html += '</tr>';
    });
    html += '</tbody></table></div>';
    body.innerHTML = html;
  }

  function setQuerying(value) {
    state.querying = value;
    ['btnRun', 'btnRunSelection'].forEach(function (id) {
      var button = $(id);
      if (button) button.disabled = value;
    });
    var run = $('btnRun');
    if (run) {
      var text = run.querySelector('span');
      if (text) text.textContent = value ? '运行中…' : '运行';
    }
  }

  function addHistory(entry) {
    var item = {
      id: uid('hist'),
      sql: entry.sql,
      at: Date.now(),
      ms: entry.ms || 0,
      connectionId: entry.connectionId || '',
      connectionName: entry.connectionName || '',
      connectionType: entry.connectionType || '',
      database: entry.database || '',
      success: entry.success !== false,
      rowCount: entry.rowCount || 0,
      error: entry.error || '',
      source: entry.source || 'ui'
    };
    state.history.unshift(item);
    if (state.history.length > 200) state.history.length = 200;
    persistKey(STORE.history, state.history);
    if (state.sidebarTab === 'history') renderHistory();
  }

  async function runFromEditor(mode, options) {
    if (state.querying) return;
    closeSuggest();
    var conn = activeConnection();
    if (!conn) {
      toast('请先新建并选择数据库连接', 'err');
      return;
    }
    var input = $('sqlInput');
    var selected = input.value.slice(input.selectionStart || 0, input.selectionEnd || 0);
    var sql = selected.trim();
    if (!sql && mode === 'selection') {
      var atCursor = statementAtCursor(input.value, input.selectionStart || 0);
      sql = atCursor ? atCursor.text : '';
    }
    if (!sql && mode === 'all') sql = input.value.trim();
    if (!sql) {
      if (mode === 'selection') {
        var fallback = statementAtCursor(input.value, input.selectionStart || 0);
        if (fallback) sql = fallback.text;
      }
    }
    if (!sql) {
      if (mode === 'all') sql = input.value.trim();
    }
    if (!sql) {
      toast('请输入 SQL', 'err');
      return;
    }
    if (conn.readOnly && !isReadOnlySql(sql, conn)) {
      toast('当前连接为只读，不允许执行写操作', 'err');
      return;
    }
    var runOpts = { source: 'ui' };
    if (options) Object.keys(options).forEach(function (k) { runOpts[k] = options[k]; });
    await runSql(conn, sql, state.activeDatabase, runOpts);
  }
  async function runSqlText(sql) {
    if (state.querying) return;
    closeSuggest();
    var conn = activeConnection();
    if (!conn) {
      toast('请先新建并选择数据库连接', 'err');
      return;
    }
    var text = String(sql || '').trim();
    if (!text) {
      toast('请输入 SQL', 'err');
      return;
    }
    if (conn.readOnly && !isReadOnlySql(text, conn)) {
      toast('当前连接为只读，不允许执行写操作', 'err');
      return;
    }
    await runSql(conn, text, state.activeDatabase, { source: 'ui' });
  }
  function statementAtCursor(sql, cursor) {
    var statements = statementsFor(activeConnection(), sql);
    if (!statements.length) return null;
    for (var i = 0; i < statements.length; i++) {
      var s = statements[i];
      if (cursor >= s.start && cursor <= s.end) return s;
    }
    var before = statements.filter(function (s) { return s.start <= cursor; });
    return before.length ? before[before.length - 1] : statements[0];
  }

  async function runSql(conn, sql, database, options) {
    if (state.querying) return;
    var serial = ++querySerial;
    setQuerying(true);
    state.queryError = '';
    var started = performance.now();
    var originalSql = sql;
    var execSql = sql;
    var autoLimit = 0;
    var serverPagePlan = null;
    try {
      if (isDirectSqlType(conn.type)) {
        // 主键 / 单列唯一索引等值查询最多返回 1 行：SQL 原样执行，不加 LIMIT、不 COUNT、不分页
        var lookupTables = [];
        if (!(options && options.skipAutoLimit)) {
          lookupTables = await schemaTablesForLookup(conn, database || '');
        }
        var uniqueLookup = !!(lookupTables && lookupTables.length
          && parseUniqueKeyLookup(sql, lookupTables, database || ''));
        if (uniqueLookup) {
          // keep original execSql
        } else if (!(options && options.skipAutoLimit)) {
          var parsedLimit = parseLimitClause(sql);
          if (parsedLimit) {
            if (parsedLimit.limit > SQL_AUTO_PAGE_THRESHOLD) {
              // 显式 LIMIT 大于阈值：编辑器 SQL 不变，自动按当前页大小服务端分页（每页多取 1 行探测下一页，不执行 COUNT）
              var pageSize = currentPageSize();
              // 无 ORDER BY 时自动补充排序字段，避免翻页顺序漂移漏行/重复
              var orderedPageSql = applyAutoOrderBy(sql, lookupTables, conn.type, database || '');
              var orderedPageLimit = parsedLimit;
              if (orderedPageSql !== sql) {
                var orderedPageInfo = parseLimitClause(orderedPageSql);
                if (orderedPageInfo) orderedPageLimit = orderedPageInfo;
                else orderedPageSql = sql;
              }
              serverPagePlan = {
                originalSql: orderedPageSql,
                limitInfo: orderedPageLimit,
                limit: orderedPageLimit.limit,
                offset: orderedPageLimit.offset,
                pageSize: pageSize,
                count: false,
                countSql: ''
              };
              execSql = buildLimitSql(orderedPageSql, orderedPageLimit, Math.min(pageSize, orderedPageLimit.limit) + 1, orderedPageLimit.offset);
            }
            // 显式 LIMIT ≤ 阈值：完全按原样执行，不改写、不自动 COUNT、不服务端分页
          } else {
            // 未写 LIMIT：不再追加 LIMIT 1000 截断，而是自动按当前页大小+1 分页并后台 COUNT 统计总行数（可一直翻页看全部数据）
            var autoPageSize = currentPageSize();
            var autoSql = applyAutoLimitSql(sql, autoPageSize + 1);
            if (autoSql.applied) {
              var autoInfo = parseLimitClause(autoSql.sql);
              if (autoInfo) {
                // 无 ORDER BY 时自动补充排序字段，保证各页顺序一致
                var orderedAutoSql = applyAutoOrderBy(autoSql.sql, lookupTables, conn.type, database || '');
                if (orderedAutoSql !== autoSql.sql) {
                  var orderedAutoInfo = parseLimitClause(orderedAutoSql);
                  if (orderedAutoInfo) {
                    autoSql.sql = orderedAutoSql;
                    autoInfo = orderedAutoInfo;
                  }
                }
                serverPagePlan = {
                  originalSql: autoSql.sql,
                  limitInfo: autoInfo,
                  limit: null,
                  offset: 0,
                  pageSize: autoPageSize,
                  count: true,
                  countSql: buildCountSql(autoSql.sql, autoInfo)
                };
                execSql = autoSql.sql;
              } else {
                // 多语句等无法统一分页的文本：保留自动 LIMIT 1000 作为安全上限（不自动 COUNT）
                var multiRewrite = applyAutoLimitSql(sql, SQL_AUTO_LIMIT);
                if (multiRewrite.applied) {
                  execSql = multiRewrite.sql;
                  autoLimit = SQL_AUTO_LIMIT;
                }
              }
            }
          }
        }
      }
      var result = await executeOnConnection(conn, execSql, database || '');
      if (serial !== querySerial) return;
      result.connectionId = conn.id;
      result.connectionName = conn.name;
      result.database = database || '';
      result.sql = execSql;
      result.originalSql = originalSql;
      result.autoLimit = autoLimit;
      if (serverPagePlan) {
        var spFirstSet = result.resultSets && result.resultSets[0];
        var spFetched = spFirstSet && Array.isArray(spFirstSet.rows) ? spFirstSet.rows : [];
        var spState = {
          originalSql: serverPagePlan.originalSql,
          limitInfo: serverPagePlan.limitInfo,
          limit: serverPagePlan.limit,
          offset: serverPagePlan.offset,
          pageSize: serverPagePlan.pageSize,
          total: null,
          capped: false,
          counting: !!serverPagePlan.count,
          countError: '',
          countSql: serverPagePlan.countSql || '',
          hasMore: false,
          loading: false
        };
        var spShown = applyServerPageResult(spState, serverPagePlan.offset, spFetched);
        if (spFirstSet) spFirstSet.rows = spShown;
        // 首页已完整返回（不足一页或正好一页无更多）：无需再 COUNT
        if (spState.counting && !spState.hasMore) spState.counting = false;
        result.serverPage = spState;
      }
      result.elapsedMs = result.elapsedMs !== undefined ? result.elapsedMs : (performance.now() - started);
      if (Object.keys(state.rowEdits).length) toast('有未保存的行修改，重新查询后将被清除', 'info');
      state.rowEdits = {};
      state.rowEditMode = false;
      state.rowDetailIndex = -1;
      hideModal('rowDetailModal');
      state.result = result;
      state.resultIndex = 0;
      state.resultPage = 1;
      if (state.resultViewFor !== conn.type) {
        state.resultView = (conn.type === 'elasticsearch' || conn.type === 'mongo') ? 'json' : 'table';
        state.resultViewFor = conn.type;
      }
      var first = result.resultSets && result.resultSets[0];
      addHistory({
        sql: originalSql,
        ms: result.elapsedMs,
        connectionId: conn.id,
        connectionName: conn.name,
        connectionType: conn.type,
        database: database || '',
        success: true,
        rowCount: first && Array.isArray(first.rows) ? first.rows.length : 0,
        source: options && options.source
      });
      if (result.serverPage && result.serverPage.counting) startServerPageCount(result, conn, database || '');
      if (options && options.render !== false) renderResults();
      if (options && options.notify) toast('查询完成', 'ok');
    } catch (e) {
      if (serial !== querySerial) return;
      var message = e && e.message ? e.message : String(e);
      state.queryError = message;
      state.result = null;
      addHistory({
        sql: originalSql,
        ms: performance.now() - started,
        connectionId: conn.id,
        connectionName: conn.name,
        connectionType: conn.type,
        database: database || '',
        success: false,
        error: message,
        source: options && options.source
      });
      if (options && options.render !== false) renderResults();
    } finally {
      if (serial === querySerial) setQuerying(false);
    }
  }

  /* ---------- 结果行编辑：行详情弹框 + 表格列 inline 编辑 ---------- */
  // 只读连接、非关系型连接、含 JOIN/聚合/别名的查询都不允许编辑，避免生成危险的 UPDATE。
  function resultConnection() {
    if (!state.result) return null;
    var id = state.result.connectionId;
    for (var i = 0; i < state.connections.length; i++) {
      if (state.connections[i].id === id) return state.connections[i];
    }
    return activeConnection();
  }

  // 只剥掉字符串字面量与注释，保留反引号标识符（结构树生成的 SQL 常带反引号）
  function rowEditSqlText(sql) {
    return String(sql || '')
      .replace(/'(?:\\.|[^'\\])*'/g, ' ')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/--[^\n]*/g, ' ')
      .replace(/#[^\n]*/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/;+\s*$/, '')
      .trim();
  }

  function rowEditContext() {
    var res = state.result;
    var tab = currentResultTab();
    var ctx = {
      editable: false, reason: '', conn: resultConnection(), type: '', table: '', tableMeta: null,
      setIndex: tab ? tab.index : 0, columns: [], whereCols: [], pk: [], colTypes: {}, database: ''
    };
    if (!res || !tab || tab.kind !== 'result') { ctx.reason = '当前没有可编辑的结果集'; return ctx; }
    var conn = ctx.conn;
    if (!conn) { ctx.reason = '找不到结果对应的连接'; return ctx; }
    if (conn.readOnly) { ctx.reason = '当前连接为只读，不支持编辑数据'; return ctx; }
    if (conn.type !== 'mysql' && conn.type !== 'postgres') { ctx.reason = '当前连接类型不支持行编辑'; return ctx; }
    var clean = rowEditSqlText(res.sql);
    if (!/^select\b/i.test(clean)) { ctx.reason = '只有 SELECT 查询结果可以编辑'; return ctx; }
    if (/\b(join|union|group\s+by|distinct|having|window|lateral|except|intersect)\b/i.test(clean)
      || /\b(count|sum|avg|min|max|group_concat|row_number|rank)\s*\(/i.test(clean)
      || /\bfrom\s*\(/i.test(clean)) {
      ctx.reason = '当前查询含 JOIN / 聚合 / 子查询，无法定位到物理行';
      return ctx;
    }
    var fromAt = clean.search(/\bfrom\b/i);
    var selectList = fromAt < 0 ? clean : clean.slice(0, fromAt);
    if (/\bas\b/i.test(selectList)) { ctx.reason = '查询列含别名，无法确定字段归属'; return ctx; }
    var refs = extractSqlReferences(clean).tables;
    if (refs.length !== 1 || !refs[0]) { ctx.reason = '无法确定查询涉及的表'; return ctx; }
    var set = currentResultSet();
    var columns = (set && Array.isArray(set.columns)) ? set.columns.slice() : [];
    if (!columns.length) { ctx.reason = '结果集缺少列名信息'; return ctx; }
    var meta = findSchemaTable(refs[0]);
    var colTypes = {}, known = {};
    if (meta && Array.isArray(meta.columns)) {
      meta.columns.forEach(function (c) {
        colTypes[c.name] = c.type || '';
        known[String(c.name).toLowerCase()] = true;
      });
      var unknown = columns.filter(function (c) { return !known[String(c).toLowerCase()]; });
      if (unknown.length) {
        ctx.reason = '查询含别名或计算列（' + unknown.slice(0, 2).join(', ') + '），无法生成更新语句';
        return ctx;
      }
    }
    var pk = [];
    if (meta && Array.isArray(meta.columns)) {
      meta.columns.forEach(function (c) {
        if (String(c.key || '').toUpperCase() === 'PRI' && columns.indexOf(c.name) >= 0) pk.push(c.name);
      });
    }
    ctx.editable = true;
    ctx.type = conn.type;
    ctx.table = refs[0];
    ctx.tableMeta = meta;
    ctx.colTypes = colTypes;
    ctx.columns = columns;
    ctx.pk = pk;
    // 无主键信息时退化为「全部原始列值」定位，保证只影响这一行
    ctx.whereCols = pk.length ? pk : columns;
    ctx.database = res.database || '';
    return ctx;
  }

  function rowEditKey(setIndex, rowIndex) { return setIndex + ':' + rowIndex; }
  function cellOf(row, columns, col) {
    if (row === null || row === undefined) return null;
    if (Array.isArray(row)) {
      var i = columns.indexOf(col);
      return i < 0 ? null : row[i];
    }
    return row[col];
  }
  function displayOf(v) { return (v === null || v === undefined) ? '' : String(v); }
  function originalOf(v) { return (v === null || v === undefined) ? null : String(v); }
  function rowEditOf(setIndex, rowIndex) { return state.rowEdits[rowEditKey(setIndex, rowIndex)] || {}; }

  function rowChanges(ctx, rowIndex) {
    var set = currentResultSet();
    var row = set && set.rows[rowIndex];
    if (!row) return [];
    var edits = rowEditOf(ctx.setIndex, rowIndex);
    var out = [];
    ctx.columns.forEach(function (col) {
      var e = edits[col];
      if (!e) return;
      var value = e.isNull ? null : String(e.value);
      if (originalOf(cellOf(row, ctx.columns, col)) === value) return;
      out.push({ col: col, value: value, isNull: e.isNull, type: ctx.colTypes[col] || '' });
    });
    return out;
  }

  function quoteIdentEdit(ctx, name) {
    var v = String(name || '');
    if (ctx.type === 'postgres') return '"' + v.replace(/"/g, '""') + '"';
    return '`' + v.replace(/`/g, '``') + '`';
  }
  // 数值列必须填数字；其余按字符串字面量处理（MySQL / PG 都能隐式转成目标列类型）
  function sqlLiteral(value, type, col, connType, origValue) {
    if (value === null || value === undefined) return 'NULL';
    var s = String(value);
    var t = String(type || '').toLowerCase();
    // 没加载表结构时，宿主返回 number 的列按数值列处理，避免生成 '1' 这类多余引号
    var numeric = /(int|decimal|numeric|real|float|double|bit|serial|money)/.test(t)
      || (!t && typeof origValue === 'number');
    if (/^(bool|boolean)$/.test(t) && /^(true|false|1|0|t|f|yes|no)$/i.test(s)) {
      return /^(true|1|t|yes)$/i.test(s) ? 'TRUE' : 'FALSE';
    }
    if (numeric) {
      if (!/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(s)) throw new Error('「' + col + '」是数值列，请填写数字');
      return s;
    }
    var v = connType === 'mysql' ? s.replace(/\\/g, '\\\\').replace(/'/g, "''") : s.replace(/'/g, "''");
    return "'" + v + "'";
  }
  function buildRowUpdate(ctx, rowIndex) {
    var changes = rowChanges(ctx, rowIndex);
    if (!changes.length) return { error: '没有修改任何字段' };
    var set = currentResultSet();
    var row = set && set.rows[rowIndex];
    if (!row) return { error: '行数据已失效，请重新查询' };
    var assignments = changes.map(function (c) {
      return quoteIdentEdit(ctx, c.col) + ' = '
        + sqlLiteral(c.isNull ? null : c.value, c.type, c.col, ctx.type, cellOf(row, ctx.columns, c.col));
    });
    var where = ctx.whereCols.map(function (col) {
      var v = cellOf(row, ctx.columns, col);
      if (v !== null && v !== undefined && typeof v === 'object') {
        throw new Error('列「' + col + '」的值不能直接作为 WHERE 条件');
      }
      if (v === null || v === undefined) return quoteIdentEdit(ctx, col) + ' IS NULL';
      return quoteIdentEdit(ctx, col) + ' = ' + sqlLiteral(v, ctx.colTypes[col] || '', col, ctx.type, v);
    });
    return {
      sql: 'UPDATE ' + quoteIdentEdit(ctx, ctx.table) + ' SET ' + assignments.join(', ') + ' WHERE ' + where.join(' AND ') + ';',
      changes: changes
    };
  }

  function autoSizeRdInputs() {
    var list = $('rowDetailBody').querySelectorAll('.rd-input');
    Array.prototype.forEach.call(list, function (el) {
      el.style.height = 'auto';
      el.style.height = Math.min(Math.max(el.scrollHeight, 29), 160) + 'px';
    });
  }

  function renderRowDetail(rowIndex) {
    var set = currentResultSet();
    if (!set || !set.rows[rowIndex]) { closeRowDetail(); return; }
    var row = set.rows[rowIndex];
    var ctx = rowEditContext();
    var columns = ctx.columns.length ? ctx.columns : (Array.isArray(set.columns) ? set.columns : []);
    state.rowDetailIndex = rowIndex;
    $('rowDetailTitle').textContent = '行详情 · 第 ' + (rowIndex + 1) + ' 行';
    var sub = [state.result.connectionName || '', state.result.database || ''].filter(Boolean).join(' / ');
    if (ctx.editable) sub += ' · ' + ctx.table + (ctx.pk.length ? ' · 主键 ' + ctx.pk.join(', ') : '');
    $('rowDetailSubtitle').textContent = sub;
    var edits = rowEditOf(ctx.setIndex, rowIndex);
    var html = '<table class="detail-table"><thead><tr><th>字段</th><th>值</th></tr></thead><tbody>';
    columns.forEach(function (col) {
      var orig = cellOf(row, columns, col);
      var e = edits[col];
      var isNull = e ? !!e.isNull : (orig === null || orig === undefined);
      var value = e ? (e.isNull ? '' : String(e.value)) : displayOf(orig);
      var changed = !!e && ((e.isNull ? null : String(e.value)) !== originalOf(orig));
      html += '<tr' + (changed ? ' class="rd-changed-row"' : '') + '><td class="detail-key">' + esc(col)
        + (ctx.pk.indexOf(col) >= 0 ? '<span class="rd-pk">PK</span>' : '') + '</td>';
      if (ctx.editable) {
        html += '<td class="detail-value"><div class="rd-field">'
          + '<textarea class="rd-input' + (changed ? ' changed' : '') + (isNull ? ' is-null' : '') + '" rows="1" spellcheck="false" data-rd-col="' + esc(col) + '"'
          + (isNull ? ' disabled placeholder="NULL"' : '') + '>' + esc(value) + '</textarea>'
          + '<button class="rd-null-btn' + (isNull ? ' active' : '') + '" type="button" data-rd-null="' + esc(col)
          + '" title="设为 NULL / 取消 NULL">NULL</button></div></td>';
      } else {
        html += '<td class="detail-value' + (isNull ? ' detail-null' : '') + '"><div class="rd-readonly">'
          + (isNull ? 'NULL' : esc(value)) + '</div></td>';
      }
      html += '</tr>';
    });
    html += '</tbody></table>';
    $('rowDetailBody').innerHTML = html;
    autoSizeRdInputs();
    refreshRowDetailFooter(ctx, rowIndex);
  }

  function refreshRowDetailFooter(ctx, rowIndex) {
    var status = $('rowDetailStatus');
    var box = $('rowDetailSqlBox');
    var sqlEl = $('rowDetailSql');
    var save = $('btnRowSave'), copy = $('btnRowCopyUpdate'), revert = $('btnRowRevert');
    var actions = $('rowDetailActions');
    if (!ctx.editable) {
      actions.style.display = 'none';
      box.style.display = 'none';
      status.className = 'rd-status warn';
      status.textContent = ctx.reason || '当前连接不支持编辑';
      return;
    }
    actions.style.display = 'flex';
    var built = null, err = '';
    try { built = buildRowUpdate(ctx, rowIndex); } catch (e) { err = e.message || String(e); }
    if (built && built.sql) {
      box.style.display = '';
      sqlEl.textContent = built.sql;
      status.className = 'rd-status ok';
      status.textContent = built.changes.length + ' 个字段已修改 · SQL 已就绪'
        + (ctx.pk.length ? '' : ' · 未检测到主键，WHERE 使用全部原始值');
      save.disabled = false; copy.disabled = false; revert.disabled = false;
    } else {
      box.style.display = 'none';
      status.className = 'rd-status' + (err ? ' warn' : '');
      status.textContent = err || '直接修改上方的值，改动会生成 UPDATE 语句，可保存或复制';
      save.disabled = true; copy.disabled = true;
      revert.disabled = Object.keys(rowEditOf(ctx.setIndex, rowIndex)).length === 0;
    }
  }

  function applyRowChanges(ctx, rowIndex, changes) {
    var set = currentResultSet();
    var row = set && set.rows[rowIndex];
    if (!row) return;
    changes.forEach(function (c) {
      var v = c.isNull ? null : c.value;
      if (Array.isArray(row)) {
        var i = ctx.columns.indexOf(c.col);
        if (i >= 0) row[i] = v;
      } else {
        row[c.col] = v;
      }
    });
    if (set) set.json = undefined; // JSON 视图缓存失效
  }

  var rowSaving = false;
  async function saveRowEdits() {
    if (rowSaving) return;
    var rowIndex = state.rowDetailIndex;
    var ctx = rowEditContext();
    if (!ctx.editable) { toast(ctx.reason || '当前连接不支持编辑', 'err'); return; }
    var built;
    try { built = buildRowUpdate(ctx, rowIndex); } catch (e) { toast(e.message || String(e), 'err'); return; }
    if (!built || built.error) { toast(built && built.error || '没有可保存的修改', 'err'); return; }
    var guard = writeGuard(built.sql);
    if (!guard.ok) { toast(guard.reason, 'err'); return; }
    rowSaving = true;
    $('btnRowSave').disabled = true;
    try {
      var out = await executeOnConnection(ctx.conn, built.sql, ctx.database);
      applyRowChanges(ctx, rowIndex, built.changes);
      delete state.rowEdits[rowEditKey(ctx.setIndex, rowIndex)];
      addHistory({
        sql: built.sql, ms: out && out.elapsedMs || 0,
        connectionId: ctx.conn.id, connectionName: ctx.conn.name, connectionType: ctx.conn.type,
        database: ctx.database, success: true, rowCount: 1, source: 'ui-edit'
      });
      toast('已保存第 ' + (rowIndex + 1) + ' 行 · ' + built.changes.length + ' 个字段', 'ok');
      renderResults();
      renderRowDetail(rowIndex);
    } catch (e) {
      toast('保存失败：' + (e && e.message ? e.message : String(e)), 'err');
      $('btnRowSave').disabled = false;
    } finally {
      rowSaving = false;
    }
  }

  async function saveAllRowEdits() {
    if (rowSaving) return;
    var ctx = rowEditContext();
    if (!ctx.editable) { toast(ctx.reason || '当前连接不支持编辑', 'err'); return; }
    var targets = Object.keys(state.rowEdits).filter(function (key) {
      var parts = String(key).split(':');
      return Number(parts[0]) === ctx.setIndex && rowChanges(ctx, Number(parts[1])).length > 0;
    }).map(function (key) { return Number(String(key).split(':')[1]); });
    if (!targets.length) { toast('没有未保存的改动', 'info'); return; }
    rowSaving = true;
    var saved = 0, failed = '';
    try {
      for (var i = 0; i < targets.length; i++) {
        var idx = targets[i], built;
        try { built = buildRowUpdate(ctx, idx); } catch (e) { failed = e.message || String(e); break; }
        if (!built || built.error) continue;
        var guard = writeGuard(built.sql);
        if (!guard.ok) { failed = guard.reason; break; }
        try {
          await executeOnConnection(ctx.conn, built.sql, ctx.database);
        } catch (e) {
          failed = '第 ' + (idx + 1) + ' 行：' + (e && e.message ? e.message : String(e));
          break;
        }
        applyRowChanges(ctx, idx, built.changes);
        delete state.rowEdits[rowEditKey(ctx.setIndex, idx)];
        addHistory({
          sql: built.sql, connectionId: ctx.conn.id, connectionName: ctx.conn.name,
          connectionType: ctx.conn.type, database: ctx.database,
          success: true, rowCount: 1, source: 'ui-edit'
        });
        saved++;
      }
      if ($('rowDetailModal').classList.contains('show') && state.rowDetailIndex >= 0) {
        renderRowDetail(state.rowDetailIndex);
      }
      toast(failed ? '已保存 ' + saved + ' 行，中断：' + failed : '已保存 ' + saved + ' 行改动', failed ? 'err' : 'ok');
    } finally {
      rowSaving = false;
      renderResults();
    }
  }

  function copyRowUpdateSql() {
    var ctx = rowEditContext(), rowIndex = state.rowDetailIndex;
    if (!ctx.editable) { toast(ctx.reason || '当前连接不支持编辑', 'err'); return; }
    var built;
    try { built = buildRowUpdate(ctx, rowIndex); } catch (e) { toast(e.message || String(e), 'err'); return; }
    if (!built || built.error) { toast(built && built.error || '没有修改任何字段', 'err'); return; }
    copyText(built.sql);
  }
  function revertRowEdits() {
    var ctx = rowEditContext(), rowIndex = state.rowDetailIndex;
    delete state.rowEdits[rowEditKey(ctx.setIndex, rowIndex)];
    renderResults();
    renderRowDetail(rowIndex);
    toast('已还原为原始值', 'info');
  }

  function startCellEdit(td) {
    var ctx = rowEditContext();
    if (!ctx.editable || !state.rowEditMode) return;
    var tr = td.closest('tr[data-row-index]');
    if (!tr) return;
    var rowIndex = parseInt(tr.getAttribute('data-row-index'), 10);
    var col = td.getAttribute('data-col');
    if (!col || td.querySelector('input.cell-editor')) return;
    var set = currentResultSet();
    var row = set && set.rows[rowIndex];
    if (!row) return;
    var e = rowEditOf(ctx.setIndex, rowIndex)[col];
    var value = e ? (e.isNull ? '' : String(e.value)) : displayOf(cellOf(row, ctx.columns, col));
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'cell-editor';
    input.value = value;
    td.textContent = '';
    td.appendChild(input);
    input.focus();
    input.select();
    var done = false;
    function finish(commit) {
      if (done) return;
      done = true;
      if (commit) {
        var key = rowEditKey(ctx.setIndex, rowIndex);
        var map = state.rowEdits[key] || (state.rowEdits[key] = {});
        map[col] = { value: input.value, isNull: false };
      }
      renderResults();
      if ($('rowDetailModal').classList.contains('show') && state.rowDetailIndex === rowIndex) renderRowDetail(rowIndex);
    }
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', function () { finish(true); });
  }

  function openRowDetail(rowIndex) {
    var set = currentResultSet();
    if (!set || !set.rows[rowIndex]) return;
    renderRowDetail(rowIndex);
    showModal('rowDetailModal');
  }
  function closeRowDetail() {
    state.rowDetailIndex = -1;
    hideModal('rowDetailModal');
  }

  function showModal(id) {
    var el = $(id);
    if (!el) return;
    el.classList.add('show');
    el.setAttribute('aria-hidden', 'false');
  }
  function hideModal(id) {
    var el = $(id);
    if (!el) return;
    el.classList.remove('show');
    el.setAttribute('aria-hidden', 'true');
  }

  // In-page confirm: the host WebView blocks window.confirm(), so destructive
  // actions must use our own modal instead.
  var confirmState = null;
  function uiConfirm(message, options) {
    return new Promise(function (resolve) {
      var modal = $('confirmModal');
      if (!modal) { resolve(false); return; }
      if (confirmState) {
        var prev = confirmState;
        confirmState = null;
        prev.resolve(false);
      }
      confirmState = { resolve: resolve };
      var opts = options || {};
      $('confirmTitle').textContent = opts.title || '确认操作';
      $('confirmMessage').textContent = message || '';
      $('btnConfirmOk').textContent = opts.confirmText || '确定';
      $('btnConfirmCancel').textContent = opts.cancelText || '取消';
      $('btnConfirmOk').className = 'btn btn-primary' + (opts.danger ? ' btn-danger-soft' : '');
      showModal('confirmModal');
      $('btnConfirmOk').focus();
    });
  }
  function settleConfirm(value) {
    var st = confirmState;
    confirmState = null;
    hideModal('confirmModal');
    if (st) st.resolve(!!value);
  }

  function copyText(text, message) {
    var label = message || '已复制';
    if (window.xtool && xtool.clipboard && typeof xtool.clipboard.writeText === 'function') {
      return xtool.clipboard.writeText(String(text || '')).then(function () { toast(label, 'ok'); return true; })
        .catch(function () { return fallbackCopy(text, label); });
    }
    return fallbackCopy(text, label);
  }
  function fallbackCopy(text, label) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(String(text || '')).then(function () { toast(label || '已复制', 'ok'); return true; });
      }
    } catch (e) { /* ignore */ }
    toast('复制失败', 'err');
    return Promise.resolve(false);
  }

  var DEFAULT_MCP_ENDPOINT = 'http://127.0.0.1:18765/mcp';
  var MCP_TOOL_PREFIX = 'webplugin/db-query-web/';

  function mcpToolId(name) {
    return (MCP_TOOL_PREFIX + name).replace(/[^A-Za-z0-9_-]/g, '_');
  }

  function mcpMetaToolIds() {
    return {
      list_connections: mcpToolId('list_connections'),
      query_db: mcpToolId('query_db'),
      configure_website: mcpToolId('configure_website'),
      get_website_config: mcpToolId('get_website_config')
    };
  }

  // 真实地址取自「设置 → AI助手 → 对外 MCP 服务」；旧 Runtime 无桥接时用默认端点并提示核对。
  function mcpGatewayServer() {
    if (!window.xtool || typeof xtool.invoke !== 'function') return Promise.resolve(null);
    return xtool.invoke('mcp.gatewayConfig', {}).then(function (res) {
      if (!res || !res.server || !res.server.url) return null;
      return {
        url: String(res.server.url),
        headers: res.server.headers && typeof res.server.headers === 'object' ? res.server.headers : null
      };
    }).catch(function () { return null; });
  }

  function sampleSqlFor(conn) {
    if (conn.type === 'elasticsearch') return 'GET /_cat/indices?format=json';
    if (conn.type === 'redis') return 'PING';
    if (conn.type === 'postgres') return "SELECT table_name FROM information_schema.tables WHERE table_schema='public' LIMIT 20";
    if (conn.type === 'sqlite') return "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 20";
    return 'SHOW TABLES';
  }

  function mcpConnectionTypeLabel(conn) {
    var meta = window.DBDrivers && DBDrivers.meta ? DBDrivers.meta(conn.type) : null;
    return (meta && meta.label) || conn.type || 'MySQL / MariaDB';
  }

  // 当前连接的一句话描述（连接名、类型、地址、默认库、读写权限）
  function mcpConnectionDescription(conn) {
    var db = connectionDatabase(conn);
    var parts = [
      mcpConnectionTypeLabel(conn) + ' 连接「' + conn.name + '」',
      'id: ' + conn.id,
      '目标: ' + connectionTarget(conn)
    ];
    if (db) parts.push('默认数据库: ' + db);
    parts.push(conn.readOnly ? '只读（禁止写操作）' : '可读写');
    parts.push(conn.id === state.activeId ? '当前活动连接' : '非活动连接');
    return parts.join('，');
  }

  function mcpUsageText(conn, server, fromHost) {
    var lines = [
      '1. 本配置对应连接：' + mcpConnectionDescription(conn) + '。',
      '2. AI 助手：如果当前客户端支持 MCP 且用户已明确要求，按「AI助手接入」把 xtool 作为 MCP Streamable HTTP 服务器加入自己的 MCP 配置，再重新加载工具或新开会话；不能自行修改时，把配置交给用户确认。保持 xtool 主程序运行，并确认「设置 → AI助手 → 对外 MCP 服务」已启用。不要把配置只当聊天文本，也不要用 shell/curl 手写 JSON-RPC。',
      '3. 地址就是 AI 助手该页面显示的地址，当前为 ' + server.url + (fromHost ? '（已从本机设置读取）' : '（默认地址，端口被占用时会自动顺延）')
        + '；若页面显示的端口或 Token 与这里不同，请以该页展示的配置为准'
        + (server.headers ? '，并使用已附带的 Authorization 请求头。' : '，设置过 Token 时还要加 headers.Authorization: Bearer <Token>。'),
      '4. 查询这个连接时必须显式传 connection="' + conn.name + '"（或 id "' + conn.id + '"），sql 填单条语句，例如：' + sampleSqlFor(conn) + '；省略 connection 会使用 DB Query 当前活动连接，可能不是这个库。',
      '5. SQL 连接先确认表结构和字段（MySQL/PostgreSQL 用 SHOW TABLES / DESCRIBE，SQLite 查 sqlite_master），再做聚合；多个指标或 TOP N 请拆成多次 query_db，每次只传一条 SQL。优先使用 DB Query 的 query_db；不要用 local/mysqlQuery（MCP 名 local_mysqlQuery）替代已配置连接，除非用户明确要求临时直连。',
      '6. 元工具模式下按 searchTools → toolListByIds → callToolById 调用，不要直接调用 query_db；例如 query_db 的 id 为 ' + mcpToolId('query_db') + '。',
      '7. 只读连接禁止写操作；INSERT/UPDATE/DELETE/REPLACE 需在 DB Query 面板人工确认，DDL 只能通过界面执行。' + (conn.readOnly ? ' 当前连接即为只读连接。' : ''),
      '8. 「AI助手接入」「连接描述」「使用说明」「调用示例」「连接信息」是给 AI 助手看的说明字段；只接受 mcpServers 的客户端只需取 mcpServers。'
    ];
    return lines.join('\n');
  }

  function buildMcpServerConfig() {
    return mcpGatewayServer().then(function (gateway) {
      var fromHost = !!(gateway && gateway.url);
      var server = { type: 'http', url: fromHost ? gateway.url : DEFAULT_MCP_ENDPOINT };
      if (fromHost && gateway.headers && Object.keys(gateway.headers).length) server.headers = gateway.headers;
      return { server: server, fromHost: fromHost };
    });
  }

  function mcpAiAssistantSetup(serverInfo) {
    var server = serverInfo.server;
    var setup = {
      'serverName': 'xtool',
      'transport': 'streamable-http',
      'url': server.url,
      '步骤': [
        '仅在用户明确授权且当前客户端支持 MCP 时，把 xtool 加入自己的 MCP 配置；先读取并备份现有配置，避免覆盖其他 MCP 服务器。',
        '按当前客户端格式添加，然后重新加载 MCP 工具或新开会话，直到工具列表出现 searchTools/toolListByIds/callToolById。',
        '优先使用客户端原生 MCP 工具；不要用 shell/curl 手写 JSON-RPC，那会增加多轮耗时。若不能自行修改自身配置，请停止并把本配置交给用户确认。'
      ],
      '注意': '本地址是 127.0.0.1 本机地址；只有运行在同一台机器上的本地 AI 客户端能直接访问。云端或远程 AI 需要本机桥接/反向代理，不能直接连 127.0.0.1。',
      '客户端格式': {
        'Claude Code / 新版 VS Code Copilot': 'mcpServers：type="http"（Streamable HTTP），url 使用上面的地址',
        'Cursor': 'mcpServers：url；可省略 type',
        'VS Code 旧版 .vscode/mcp.json': 'servers：type="http"，url',
        'DeepSeek Harness': '@deepseek-ai/dsh-mcp-client 配置型 bundle：serverName=xtool，transport=streamable-http，url',
        'Codex': 'config.toml 的 [mcp_servers.xtool] 下填 url',
        'Claude Desktop': '在 Settings → Connectors 添加 remote MCP，或使用 mcp-remote 桥接本地 URL'
      }
    };
    if (server.headers) setup.headers = server.headers;
    return setup;
  }

  function buildMcpConfig(conn) {
    return buildMcpServerConfig().then(function (serverInfo) {
      var server = serverInfo.server;
      var fromHost = serverInfo.fromHost;
      return {
        mcpServers: { xtool: server },
        'AI助手接入': mcpAiAssistantSetup(serverInfo),
        '连接描述': mcpConnectionDescription(conn),
        '使用说明': mcpUsageText(conn, server, fromHost),
        '调用示例': { tool: mcpToolId('query_db'), arguments: { connection: conn.name, sql: sampleSqlFor(conn) } },
        '连接信息': {
          name: conn.name,
          id: conn.id,
          type: conn.type || 'mysql',
          typeLabel: mcpConnectionTypeLabel(conn),
          target: connectionTarget(conn),
          database: connectionDatabase(conn),
          readOnly: !!conn.readOnly,
          active: conn.id === state.activeId
        }
      };
    });
  }

  function copyMcpConfig(connId) {
    var conn = findConnection(connId) || activeConnection();
    if (!conn) { toast('请先选择一个已保存的连接', 'err'); return Promise.resolve(false); }
    return buildMcpConfig(conn).then(function (config) {
      return copyText(JSON.stringify(config, null, 2), '已复制当前连接「' + conn.name + '」的 MCP 配置（含连接描述）');
    });
  }

  function mcpActiveConnectionForConfig() {
    var conn = activeConnection();
    if (!conn) return null;
    return {
      name: conn.name,
      id: conn.id,
      type: conn.type || 'mysql',
      typeLabel: mcpConnectionTypeLabel(conn),
      database: connectionDatabase(conn),
      readOnly: !!conn.readOnly
    };
  }

  function mcpAllConnectionsForConfig() {
    return (state.connections || []).map(function (conn) {
      return {
        name: conn.name,
        id: conn.id,
        type: conn.type || 'mysql',
        typeLabel: mcpConnectionTypeLabel(conn),
        target: connectionTarget(conn),
        database: connectionDatabase(conn),
        readOnly: !!conn.readOnly,
        active: conn.id === state.activeId
      };
    });
  }

  function mcpDbQueryToolSummary() {
    return {
      list_connections: '列出 DB Query 中已配置的数据库连接（不返回密码等敏感字段），包括类型、目标、默认数据库、只读状态和当前活动连接；支持 MySQL、PostgreSQL、SQLite、Elasticsearch、Redis 与 website 连接。通常在 query_db 前调用，用于选择用户指定的连接。',
      query_db: '对已配置的数据库连接执行查询。用户指定 MySQL/PostgreSQL/SQLite/Elasticsearch/Redis 等类型时必须显式传 connection，不要依赖当前活动连接；SQL 连接先 SHOW TABLES / DESCRIBE 确认表结构和字段，每次只执行一条 SQL，多指标或 TOP N 拆成多次调用。优先使用本工具的已配置连接，不要用 local/mysqlQuery（MCP 名 local_mysqlQuery）替代，除非用户明确要求临时直连。connection 可填连接名称或 id；database 可覆盖连接默认库。',
      configure_website: '自动配置公司数据库管理网站的接口适配和 SSO 登录，并可创建/更新 website 连接。完整 site 配置格式和 hooks 说明见该工具描述。',
      get_website_config: '读取当前网站配置、website 连接摘要以及网站配置指南；密码、Token、Cookie 等敏感字段会脱敏。'
    };
  }

  function mcpDbQueryUsageText(serverInfo) {
    var server = serverInfo.server;
    var fromHost = serverInfo.fromHost;
    var active = activeConnection();
    var lines = [
      '1. AI 助手：如果当前客户端支持 MCP 且用户已明确要求，按「AI助手接入」把 xtool 作为 MCP Streamable HTTP 服务器加入自己的 MCP 配置，再重新加载工具或新开会话；不能自行修改时，把配置交给用户确认。保持 xtool 主程序运行，并确认「设置 → AI助手 → 对外 MCP 服务」已启用。不要把配置只当聊天文本，也不要用 shell/curl 手写 JSON-RPC。',
      '2. 地址就是 AI 助手该页面显示的地址，当前为 ' + server.url + (fromHost ? '（已从本机设置读取）' : '（默认地址，端口被占用时会自动顺延）')
        + '；若页面显示的端口或 Token 与这里不同，请以该页展示的配置为准'
        + (server.headers ? '，并使用已附带的 Authorization 请求头。' : '，设置过 Token 时还要加 headers.Authorization: Bearer <Token>。'),
      '3. 元工具模式：先 searchTools（category="database" 或搜索工具名/中文“数据库”）→ toolListByIds 取完整 schema → callToolById 调用；不要直接调用 query_db。工具 ID 见「元工具模式.工具ID」。',
      '4. 先调用 list_connections 确认所有连接和当前活动连接（当前为 ' + (active ? active.name : '无') + '）。用户指定 MySQL/PostgreSQL/SQLite/Elasticsearch/Redis 时，调用 query_db 必须显式传对应 connection，例如 connection="localhost-mysql"；省略 connection 会走当前活动连接，可能不是目标库。',
      '5. SQL 连接先执行 SHOW TABLES / DESCRIBE 确认表名、金额字段和 status 等枚举，再做聚合；成交等业务口径不明确时先问用户，不要猜。查询结果建议附实际 SQL 与口径假设。',
      '6. query_db 每次只执行一条 SQL；成交单量/均价和 TOP10 等指标需拆成多次调用。SQL/ES/Redis 用法：SQL 填单条 SQL（如 SHOW TABLES），ES 填 Dev Tools 风格请求（如 GET /_cat/indices?format=json），Redis 填命令（如 PING）。`USE <db>` 会设置该连接的 MCP 默认数据库。',
      '7. 优先使用 DB Query 的 query_db 和已配置连接；不要用 local/mysqlQuery（MCP 名 local_mysqlQuery）替代，除非用户明确要求临时直连并提供账号/密码。只读连接禁止写操作；INSERT/UPDATE/DELETE/REPLACE 需要在 DB Query 面板人工确认（UPDATE/DELETE 还必须带非空且非恒真的 WHERE），DDL 只能通过界面执行。',
      '8. 网站接口连接使用 configure_website 配置网站适配与 SSO，并可创建/更新 website 连接；get_website_config 读取当前网站配置与脱敏后的连接信息。',
      '9. 「AI助手接入」「当前活动连接」「连接列表」「元工具模式」「工具」「调用示例」「元工具调用示例」等字段是给 AI 助手看的配置和说明；写入只接受 mcpServers 的客户端时，使用「仅复制 MCP 配置」按钮，或只取 mcpServers。'
    ];
    return lines.join('\n');
  }

  function buildDbQueryMcpConfig() {
    return buildMcpServerConfig().then(function (serverInfo) {
      var toolIds = mcpMetaToolIds();
      return {
        mcpServers: { xtool: serverInfo.server },
        'AI助手接入': mcpAiAssistantSetup(serverInfo),
        '当前活动连接': mcpActiveConnectionForConfig(),
        '连接列表': mcpAllConnectionsForConfig(),
        '元工具模式': {
          '顺序': ['searchTools', 'toolListByIds', 'callToolById'],
          '工具ID': toolIds,
          '说明': '启用元工具模式时不要直接调用 query_db；先 searchTools 发现 id，再用 toolListByIds 取 schema，最后 callToolById 调用。不要省略 connection 来依赖当前活动连接。'
        },
        '工具': mcpDbQueryToolSummary(),
        '使用说明': mcpDbQueryUsageText(serverInfo),
        '调用示例': [
          { tool: toolIds.list_connections, arguments: {} },
          { tool: toolIds.query_db, arguments: { connection: '<连接名称或 id>', sql: 'SHOW TABLES' } },
          {
            tool: toolIds.configure_website,
            arguments: {
              site: { id: '<siteId>', name: '<网站名称>', baseUrl: 'https://example.com' },
              connection: { name: '<连接名称>' },
              activate: false
            }
          },
          { tool: toolIds.get_website_config, arguments: {} }
        ],
        '元工具调用示例': [
          { tool: 'searchTools', arguments: { category: 'database' } },
          {
            tool: 'toolListByIds',
            arguments: { ids: [toolIds.list_connections, toolIds.query_db] }
          },
          {
            tool: 'callToolById',
            arguments: {
              id: toolIds.query_db,
              arguments: { connection: '<连接名称或 id>', sql: 'SHOW TABLES' }
            }
          }
        ]
      };
    });
  }

  function copyDbQueryMcpConfig() {
    return buildDbQueryMcpConfig().then(function (config) {
      return copyText(JSON.stringify(config, null, 2), '已复制 DB Query 的 MCP 配置与 AI 使用说明');
    });
  }

  function buildDbQueryMcpClientConfig() {
    return buildMcpServerConfig().then(function (serverInfo) {
      return { mcpServers: { xtool: serverInfo.server } };
    });
  }

  function copyDbQueryMcpClientConfig() {
    return buildDbQueryMcpClientConfig().then(function (config) {
      return copyText(JSON.stringify(config, null, 2), '已复制仅 mcpServers 的标准 MCP 配置');
    });
  }

  var GUIDE_STEP_DATABASES = [
    '在浏览器里拿到「获取数据库列表」的真实 curl：',
    '1. 打开你自己网站的数据库管理后台，按 F12 打开开发者工具，切到「网络 / Network」，勾选「保留日志 / Preserve log」。',
    '2. 刷新页面或切换一次数据库，让页面去请求数据库列表。',
    '3. 在请求列表中找到响应为数据库数组的那个请求（响应 JSON 里通常是 data 或 data.databases，元素带 name / id）。',
    '4. 右键该请求 →「复制 / Copy」→「复制为 cURL（bash）/ Copy as cURL (bash)」。',
    '5. 把复制到的整段 curl 粘贴到下面第 4 步文本框的【获取数据库列表】标记后面。',
    '',
    '注意：不要手动改写域名、Header、Cookie，AI 需要原始的真实请求；Cookie / Token 只在本机使用，不要发给不可信的外部服务。'
  ].join('\n');

  var GUIDE_STEP_QUERY = [
    '在浏览器里拿到「执行查询」的真实 curl：',
    '1. 保持开发者工具打开，在网站后台执行一次查询，例如 SELECT id, name FROM users LIMIT 10。',
    '2. 在 Network 中找到刚发出的查询请求（通常是 POST，请求体里带 sql / database 之类的字段）。',
    '3. 点开「响应 / Response」，确认里面能找到列名和行数据（如 columns / rows，或 data.list 等字段）。',
    '4. 右键该请求 →「复制」→「复制为 cURL（bash）」，粘贴到下面文本框的【执行查询】标记后面。',
    '5. 如果响应里没有明显的 columns / rows 字段，把一小段真实响应 JSON 也贴到文本框末尾，AI 会据此写 hooks 解析。'
  ].join('\n');

  var GUIDE_STEP_SSO = [
    '在浏览器里拿到「登录 / Cookie」的真实 curl：',
    '1. 退出登录，Network 勾选「保留日志」，从登录页完整走一遍 SSO 登录进入后台。',
    '2. 复制登录请求（提交账号密码的 POST，或 SSO 回调请求）的 cURL。',
    '3. 再复制一个登录后带 Cookie / Authorization 头的后台接口请求 cURL（例如上面的数据库列表或查询接口）。',
    '4. 一起粘贴到下面文本框的【SSO 登录 / Cookie】标记后面；没有登录步骤就删掉这段。',
    '',
    '说明：DB Query 会用内置浏览器自动完成登录，这些 curl 只用来让 AI 生成 auth.mode / loginUrl / cookieUrl / sessionCheck 等配置。Cookie 属于敏感信息，请只发给可信的 AI 助手。'
  ].join('\n');

  var GUIDE_AI_PROMPT = [
    '请帮我在 DB Query 插件里配置“网站接口”连接。下面是我从自己网站的浏览器开发者工具（Network → 右键 → 复制为 cURL）复制的真实 curl，请严格按这些 curl 里的真实地址、请求方法、Header、Body 和响应字段生成配置，不要照抄示例域名或占位符。',
    '',
    '【获取数据库列表】',
    '（把对应的 curl 粘贴在这里）',
    '',
    '【执行查询】',
    '（把对应的 curl 粘贴在这里）',
    '',
    '【SSO 登录 / Cookie】（没有登录步骤就删掉这段）',
    '（把对应的 curl 粘贴在这里）',
    '',
    '【可选：查询接口的真实响应 JSON 片段】',
    '（贴一小段即可，用于确认列名和行数据的路径）',
    '',
    '【请你做的事】',
    '1. 调用 DB Query 的 MCP 工具 configure_website，site 参数至少包含：id / name / baseUrl / timeoutMs；auth（mode 为 sso / cookie / none，SSO 时给出 loginUrl、cookieUrl、cookieAll、sessionCheck）；operations.listDatabases（request + response.listPath/namePath）；operations.query（request + response.successPath/errorPath/columnsPath/rowsPath/messagePath）；connectionFields（网站连接需要用户填的字段，如 database、token、cookie）。',
    '2. 同时传 connection 参数创建一个 website 连接，fields 里把需要我手工填写的字段留空或给默认值。',
    '3. 如果 curl 的响应结构和示例不一致，按真实 JSON 路径填写；必要时用 hooks（ctx.http / ctx.rawHttp / ctx.pick）实现，不要让配置去猜字段。',
    '4. Cookie / Token 不要写死在配置里，优先用 {{cookie}} / {{connection.字段名}} 占位符。',
    '5. 配置完成后调用 get_website_config 回读确认，并告诉我连接名称和需要在 DB Query 里手工填写的字段。',
    '',
    '【配置规则摘要】',
    '- 模板占位符：{{baseUrl}}、{{cookie}}、{{connection.字段名}}、{{input.sql}}、{{input.database}}；支持 {{path|默认值}}。',
    '- ctx.http(options) 自动带 SSO/Cookie 鉴权；ctx.rawHttp(options) 不带自动鉴权。',
    '- hooks.query 返回 {resultSets:[{columns:[...],rows:[[...]]}],message?}；hooks.listDatabases 返回 ["库名"]；hooks.schema 返回 {tables:[...]}; hooks.test 返回 {ok,message}。',
    '- 配置示例见插件包内 site-configs.example.json；已有配置可用 get_website_config 查看（敏感字段会脱敏）。'
  ].join('\n');

  function fillWebsiteGuideTexts() {
    var map = {
      guideStepDatabases: GUIDE_STEP_DATABASES,
      guideStepQuery: GUIDE_STEP_QUERY,
      guideStepSso: GUIDE_STEP_SSO
    };
    Object.keys(map).forEach(function (id) {
      var el = $(id);
      if (el) el.textContent = map[id];
    });
    // 用户粘贴的真实 curl 不被再次打开弹窗时覆盖
    var prompt = $('guideAiPrompt');
    if (prompt && !String(prompt.value || '').trim()) prompt.value = GUIDE_AI_PROMPT;
  }
  function openWebsiteGuide() {
    fillWebsiteGuideTexts();
    showModal('websiteGuideModal');
  }
  function closeWebsiteGuide() { hideModal('websiteGuideModal'); }
  function copyAllWebsiteGuide() {
    var prompt = $('guideAiPrompt');
    copyText([
      '=== 1. 获取数据库列表（操作步骤） ===', GUIDE_STEP_DATABASES,
      '', '=== 2. 执行查询（操作步骤） ===', GUIDE_STEP_QUERY,
      '', '=== 3. SSO 登录 / Cookie（操作步骤） ===', GUIDE_STEP_SSO,
      '', '=== 4. 给 AI 助手的说明（含粘贴的 curl） ===', prompt ? prompt.value : GUIDE_AI_PROMPT
    ].join('\n\n'));
  }
  function currentSetAsObjects() {
    var set = currentResultSet();
    if (!set) return null;
    return resultSetToObjects(set);
  }
  function copyCurrentResult() {
    var set = currentResultSet();
    if (!set) return;
    copyText(JSON.stringify({ columns: set.columns || [], rows: resultSetToObjects(set) }, null, 2));
  }
  function exportCurrentCsv() {
    var set = currentResultSet();
    if (!set) return;
    var columns = set.columns || [];
    var rows = set.rows || [];
    var csvCell = function (value) {
      var s = value === null || value === undefined ? '' : String(value);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    var lines = [columns.map(csvCell).join(',')];
    rows.forEach(function (row) { lines.push(columns.map(function (_, i) { return csvCell(Array.isArray(row) ? row[i] : row[columns[i]]); }).join(',')); });
    try {
      var blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'query-result-' + new Date().toISOString().replace(/[:.]/g, '-') + '.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      toast('已导出 CSV', 'ok');
    } catch (e) {
      toast('导出失败：' + (e && e.message ? e.message : e), 'err');
    }
  }

  function updateFavoriteButton() {
    var input = $('sqlInput');
    if (!input) return;
    var text = input.value.trim();
    var button = $('btnFavorite');
    if (button) button.disabled = !text;
  }
  function addFavoriteFromEditor() {
    var input = $('sqlInput');
    if (!input) return;
    var sql = input.value.slice(input.selectionStart || 0, input.selectionEnd || 0).trim() || input.value.trim();
    if (!sql) { toast('没有可收藏的 SQL', 'err'); return; }
    var conn = activeConnection();
    var title = '';
    try { title = window.prompt('收藏名称', shortSql(sql, 60)) || ''; } catch (e) { title = ''; }
    if (!title.trim()) title = shortSql(sql, 60);
    if (state.favorites.some(function (f) { return f.sql.trim() === sql && (f.connectionId || '') === (conn ? conn.id : ''); })) {
      toast('这条 SQL 已经收藏过', 'info');
      return;
    }
    state.favorites.unshift({
      id: uid('fav'),
      title: title.trim(),
      sql: sql,
      connectionId: conn ? conn.id : '',
      connectionName: conn ? conn.name : '',
      connectionType: conn ? conn.type : '',
      at: Date.now()
    });
    persistKey(STORE.favorites, state.favorites);
    renderFavorites();
    if (state.sidebarTab !== 'favorites') showPane('favorites');
    toast('已收藏', 'ok');
  }
  function deleteFavorite(id) {
    state.favorites = state.favorites.filter(function (f) { return f.id !== id; });
    persistKey(STORE.favorites, state.favorites);
    renderFavorites();
  }
  function deleteHistory(id) {
    state.history = state.history.filter(function (h) { return h.id !== id; });
    persistKey(STORE.history, state.history);
    renderHistory();
  }
  function loadSqlFromList(sql) {
    setEditorSql(sql, true);
    var input = $('sqlInput');
    if (input) input.focus();
  }
  // 历史/收藏可能是在连接被改成别的类型之前创建的；仅按 id 找连接会串到 Redis/ES。
  function inferEntryType(entry) {
    if (entry && entry.connectionType) return entry.connectionType;
    var sql = String((entry && entry.sql) || '').trim();
    if (!sql) return '';
    if (/^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+\//i.test(sql)) return 'elasticsearch';
    if (/^[{[]/.test(sql)) return 'elasticsearch';
    if (/^(get|set|del|hget|hset|lrange|rpush|sadd|smembers|zadd|keys|info|ping|incr|expire|ttl|type|exists|mget|mset|flushdb|select)\b/i.test(sql)) return 'redis';
    if (/^(show\s|select\b|insert\b|update\b|delete\b|create\b|alter\b|drop\b|with\b|explain\b|describe\b|desc\b|use\s)/i.test(sql)) return 'mysql';
    return '';
  }
  function resolveEntryConnection(entry) {
    if (!entry) return null;
    var type = inferEntryType(entry);
    var byId = entry.connectionId ? findConnection(entry.connectionId) : null;
    // id 命中但类型已经变了（例如 MySQL 连接被改成 Redis），不能再用它。
    if (byId && (!type || byId.type === type)) return byId;
    var byName = entry.connectionName ? findConnection(entry.connectionName) : null;
    if (byName && (!type || byName.type === type)) return byName;
    if (type) {
      var sameType = state.connections.filter(function (c) { return c.type === type; });
      if (sameType.length === 1) return sameType[0];
      if (sameType.length > 1 && entry.connectionName) {
        var fuzzy = sameType.find(function (c) {
          return c.name.indexOf(entry.connectionName) === 0 || entry.connectionName.indexOf(c.name) === 0;
        });
        if (fuzzy) return fuzzy;
      }
    }
    return null;
  }
  async function openEntry(entry, execute) {
    if (!entry) return;
    if (state.querying) {
      toast('查询进行中，请稍后再试', 'err');
      return;
    }
    var serial = ++historyOpenSerial;
    var conn = resolveEntryConnection(entry);
    var type = inferEntryType(entry);
    if (!conn) {
      setEditorSql(entry.sql, true);
      var label = (type && window.DBDrivers && DBDrivers.meta(type).label) || type || '原类型';
      toast('找不到这条记录对应的 ' + label + ' 连接（' + (entry.connectionName || '未知连接') + '），请先新建一个该类型连接', 'err');
      return;
    }
    var database = entry.database || '';
    if (state.activeId !== conn.id || (database && state.activeDatabase !== database)) {
      var activation = activateConnection(conn.id, { database: database });
      // activateConnection 的同步阶段已完成旧 tab 保存和新连接 tab 恢复，
      // 此时再写入 SQL 才能落到目标连接的编辑框，而不是被恢复的 tab 覆盖。
      if (serial !== historyOpenSerial || state.activeId !== conn.id) return;
      setEditorSql(entry.sql, true);
      await activation;
      if (serial !== historyOpenSerial || state.activeId !== conn.id) return;
      if (database && state.activeDatabase !== database) return;
    } else {
      setEditorSql(entry.sql, true);
    }
    if (!execute) {
      var input = $('sqlInput');
      if (input) input.focus();
      return;
    }
    await runSqlText(entry.sql);
  }
  function openHistoryEntry(entry, execute) { return openEntry(entry, execute); }
  function openFavoriteEntry(entry, execute) { return openEntry(entry, execute); }

  function renderManagerList() {
    var box = $('managerConnectionList');
    if (!box) return;
    if (!state.connections.length) {
      box.innerHTML = '<div class="manager-list-empty">还没有连接</div>';
      return;
    }
    var editing = state.manager.editingId;
    box.innerHTML = state.connections.map(function (conn, index) {
      return '<div class="manager-list-item' + (conn.id === editing ? ' active' : '') + '" data-manager-conn="' + esc(conn.id) + '">'
        + connectionAvatar(conn, index)
        + '<span class="connection-info"><span class="connection-name">' + esc(conn.name) + '</span>'
        + '<span class="connection-meta">' + esc(connectionTarget(conn)) + '</span></span></div>';
    }).join('');
  }

  function renderDynamicSiteFields() {
    var host = $('connDynamicFields');
    var empty = $('connWebsiteEmpty');
    var select = $('connSiteId');
    if (!host || !empty || !select) return;
    var draft = state.manager.draft;
    var site = draft.siteId ? state.sites[draft.siteId] : null;
    if (!site) {
      host.innerHTML = '';
      empty.style.display = 'block';
      return;
    }
    empty.style.display = 'none';
    var fields = site.connectionFields || [];
    if (!fields.length) {
      host.innerHTML = '<div class="form-empty-hint">该网站没有额外连接字段，保存后可直接使用。</div>';
      return;
    }
    host.innerHTML = '<div class="form-grid">' + fields.map(function (field) {
      var value = (draft.fields && draft.fields[field.key] !== undefined) ? draft.fields[field.key] : (field.default !== undefined ? field.default : '');
      var id = 'dyn_' + field.key;
      var span = field.type === 'textarea' || field.type === 'json' ? ' field-span-2' : '';
      var input;
      if (field.type === 'select') {
        var options = Array.isArray(field.options) ? field.options : [];
        input = '<select id="' + esc(id) + '" data-field-key="' + esc(field.key) + '">'
          + options.map(function (option) {
            var ov = option && typeof option === 'object' ? String(option.value !== undefined ? option.value : option.label || '') : String(option);
            var ol = option && typeof option === 'object' ? String(option.label !== undefined ? option.label : ov) : String(option);
            return '<option value="' + esc(ov) + '"' + (String(value) === ov ? ' selected' : '') + '>' + esc(ol) + '</option>';
          }).join('') + '</select>';
      } else if (field.type === 'textarea' || field.type === 'json') {
        input = '<textarea id="' + esc(id) + '" data-field-key="' + esc(field.key) + '" placeholder="'
          + esc(field.placeholder || '') + '">' + esc(value) + '</textarea>';
      } else {
        input = '<input id="' + esc(id) + '" data-field-key="' + esc(field.key) + '" type="'
          + (field.type === 'password' ? 'password' : field.type === 'number' ? 'number' : 'text')
          + '" value="' + esc(value) + '" placeholder="' + esc(field.placeholder || '') + '" autocomplete="off">';
      }
      return '<div class="field' + span + '"><label for="' + esc(id) + '">' + esc(field.label || field.key)
        + (field.required ? ' <span class="required">*</span>' : '')
        + '</label>' + input
        + (field.hint ? '<div class="field-hint">' + esc(field.hint) + '</div>' : '') + '</div>';
    }).join('') + '</div>';
  }

  function renderConnectionManagerForm() {
    var draft = state.manager.draft;
    if (!draft) return;
    var type = state.manager.type || draft.type || 'mysql';
    state.manager.type = type;
    draft.type = type;
    document.querySelectorAll('[data-conn-type]').forEach(function (option) {
      option.classList.toggle('active', option.getAttribute('data-conn-type') === type);
    });
    $('connMysqlFields').style.display = type !== 'website' ? '' : 'none';
    var dm = window.DBDrivers ? DBDrivers.meta(type) : null;
    var isEs = type === 'elasticsearch';
    var isSqlite = type === 'sqlite';
    var hostField = $('connHostField'), portField = $('connPortField');
    var passwordField = $('connPasswordField'), sqliteField = $('connSqliteField');
    var userField = $('connUserField'), dbField = $('connDatabaseField'), authField = $('connAuthSourceField');
    var esScheme = $('connEsSchemeField'), esInsecure = $('connEsInsecureField'), esPrefix = $('connEsPrefixField');
    if (hostField) hostField.style.display = isSqlite ? 'none' : '';
    if (portField) portField.style.display = isSqlite ? 'none' : '';
    if (passwordField) passwordField.style.display = isSqlite ? 'none' : '';
    if (sqliteField) sqliteField.style.display = isSqlite ? '' : 'none';
    if ($('connSqlitePath')) $('connSqlitePath').value = isSqlite ? (draft.file || '') : '';
    if (userField) {
      userField.style.display = (isSqlite || (dm && !dm.user)) ? 'none' : '';
      var userLabel = userField.querySelector('label');
      if (userLabel) userLabel.innerHTML = (isEs ? '用户名 <span class="optional">Basic Auth，留空则无认证</span>' : '用户名 <span class="required">*</span>');
    }
    if (authField) authField.style.display = type === 'mongo' ? '' : 'none';
    if (esScheme) esScheme.style.display = isEs ? '' : 'none';
    if (esInsecure) esInsecure.style.display = isEs ? '' : 'none';
    if (esPrefix) esPrefix.style.display = isEs ? '' : 'none';
    if (dbField) {
      dbField.style.display = isSqlite ? 'none' : '';
      var lab = dbField.querySelector('label');
      if (lab) lab.innerHTML = (dm ? dm.db : '默认数据库') + ' <span class="optional">可选</span>';
    }
    var dbInput = $('connDatabase');
    if (dbInput) dbInput.placeholder = type === 'redis' ? '0 - 15，默认 0'
      : isEs ? '例如：my-index；留空则连接后选择'
        : '例如：app_dev；留空则连接后选择';
    if ($('connEsScheme')) $('connEsScheme').value = draft.scheme || 'http';
    if ($('connEsPathPrefix')) $('connEsPathPrefix').value = draft.pathPrefix || '';
    if ($('connEsInsecure')) $('connEsInsecure').checked = !!draft.insecure;
    $('connWebsiteFields').style.display = type === 'website' ? '' : 'none';
    $('formTitle').textContent = state.manager.editingId ? '编辑连接' : '新建连接';
    $('formBadge').textContent = state.manager.editingId ? '编辑' : '新连接';
    $('formSubtitle').textContent = type === 'website'
      ? '选择网站配置并填写网站要求的连接参数'
      : isEs ? 'Elasticsearch REST 连接，支持 Dev Tools 风格请求（无需本机 CLI）'
        : type === 'redis' ? '填写 Redis 服务器连接信息（无需本机 CLI）'
          : isSqlite ? '选择本机 SQLite 数据库文件（内置驱动，无需服务器与客户端）'
            : '填写 ' + (dm ? dm.label : 'MySQL / MariaDB') + ' 服务器连接信息' + (type === 'mongo'
              ? '（缺少 mongosh 时自动下载运行时）'
              : type === 'postgres' ? '（缺少 psql 时自动下载原生驱动）'
                : type === 'mysql' ? '（缺少 mysql 客户端时自动下载原生驱动）' : '');
    $('connName').value = draft.name || '';
    $('connNameWebsite').value = draft.name || '';
    $('connHost').value = draft.host || '';
    $('connPort').value = draft.port || (dm ? dm.port : 3306);
    $('connUser').value = draft.username || '';
    $('connPassword').value = draft.password || '';
    $('connDatabase').value = type !== 'website' ? (draft.database || '') : '';
    if (authField) $('connAuthSource').value = draft.authSource || '';
    $('connReadOnly').checked = !!draft.readOnly;
    $('btnDeleteConnection').disabled = !state.manager.editingId;
    $('btnCopyMcpConfig').disabled = !state.manager.editingId;
    $('formTestResult').style.display = 'none';
    $('formTestResult').className = 'form-test-result';
    var select = $('connSiteId');
    var sites = Object.keys(state.sites).map(function (id) { return state.sites[id]; })
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    if (type === 'website') {
      select.innerHTML = '<option value="">选择网站配置</option>' + sites.map(function (site) {
        return '<option value="' + esc(site.id) + '"' + (site.id === draft.siteId ? ' selected' : '') + '>'
          + esc(site.name) + ' (' + esc(site.id) + ')</option>';
      }).join('');
      if (!draft.siteId && sites.length) {
        draft.siteId = sites[0].id;
        select.value = draft.siteId;
      }
      if (draft.siteId && !state.sites[draft.siteId]) {
        draft.siteId = sites.length ? sites[0].id : '';
        select.value = draft.siteId;
      }
      $('connWebsiteEmpty').style.display = sites.length ? 'none' : 'block';
      renderDynamicSiteFields();
    } else {
      select.innerHTML = '';
    }
  }

  function readDynamicFields() {
    var out = {};
    document.querySelectorAll('#connDynamicFields [data-field-key]').forEach(function (el) {
      out[el.getAttribute('data-field-key')] = el.value;
    });
    return out;
  }
  function readManagerForm() {
    var draft = state.manager.draft;
    var type = state.manager.type || draft.type || 'mysql';
    draft.type = type;
    draft.readOnly = $('connReadOnly').checked;
    draft.name = (type === 'website' ? $('connNameWebsite').value : $('connName').value).trim();
    if (type !== 'website') {
      draft.host = $('connHost').value.trim();
      draft.port = parseInt($('connPort').value, 10) || (window.DBDrivers ? DBDrivers.meta(type).port : 3306);
      draft.username = $('connUser').value.trim();
      draft.password = $('connPassword').value;
      draft.database = $('connDatabase').value.trim();
      draft.file = type === 'sqlite' && $('connSqlitePath') ? $('connSqlitePath').value.trim() : '';
      draft.authSource = $('connAuthSource') ? $('connAuthSource').value.trim() : '';
      draft.scheme = $('connEsScheme') ? $('connEsScheme').value : 'http';
      draft.pathPrefix = $('connEsPathPrefix') ? $('connEsPathPrefix').value.trim() : '';
      draft.insecure = $('connEsInsecure') ? $('connEsInsecure').checked : false;
      draft.siteId = '';
      draft.fields = {};
    } else {
      draft.siteId = $('connSiteId').value;
      draft.fields = readDynamicFields();
      draft.database = draft.fields.database !== undefined ? String(draft.fields.database) : (draft.database || '');
    }
    return draft;
  }

  function validateConnectionDraft(draft) {
    if (!draft.name) return '请填写连接名称';
    if (draft.type !== 'website') {
      if (draft.type === 'sqlite') {
        if (!draft.file) return '请选择或填写 SQLite 数据库文件';
      } else {
        if (!draft.host) return '请填写主机地址';
        var noUserNeeded = draft.type === 'redis' || draft.type === 'elasticsearch';
        if (!draft.username && !noUserNeeded) return '请填写用户名';
        if (!(draft.port >= 1 && draft.port <= 65535)) return '端口必须在 1-65535 之间';
      }
    } else {
      var site = state.sites[draft.siteId];
      if (!site) return '请选择网站配置';
      var missing = (site.connectionFields || []).filter(function (field) {
        if (!field.required) return false;
        var value = draft.fields ? draft.fields[field.key] : '';
        return value === undefined || value === null || String(value).trim() === '';
      });
      if (missing.length) return '请填写网站连接字段：' + missing.map(function (field) { return field.label || field.key; }).join('、');
    }
    var duplicate = state.connections.some(function (conn) {
      return conn.name === draft.name && conn.id !== state.manager.editingId;
    });
    if (duplicate) return '连接名称已存在';
    return '';
  }

  function buildConnectionFromDraft(draft) {
    var base = {
      id: draft.id || uid(draft.type),
      type: draft.type,
      name: draft.name,
      readOnly: !!draft.readOnly,
      color: draft.color || ''
    };
    if (draft.type === 'website') {
      base.siteId = draft.siteId;
      base.fields = draft.fields || {};
      base.database = draft.database || (base.fields.database || '');
    } else {
      base.host = draft.host;
      base.port = draft.port || (window.DBDrivers ? DBDrivers.meta(draft.type).port : 3306);
      base.username = draft.username;
      base.password = draft.password || '';
      base.database = draft.database || '';
      base.file = draft.file || '';
      base.authSource = draft.authSource || '';
      base.scheme = draft.scheme || 'http';
      base.pathPrefix = draft.pathPrefix || '';
      base.insecure = !!draft.insecure;
    }
    return base;
  }

  function hideConnContextMenu() {
    var menu = $('connContextMenu');
    if (!menu) return;
    menu.classList.remove('open');
    menu.removeAttribute('data-conn-id');
  }
  function showConnContextMenu(event, id) {
    var menu = $('connContextMenu');
    var conn = findConnection(id);
    if (!menu || !conn) return;
    event.preventDefault();
    event.stopPropagation();
    menu.setAttribute('data-conn-id', conn.id);
    var meta = window.DBDrivers && DBDrivers.meta ? DBDrivers.meta(conn.type) : null;
    $('connContextMenuTitle').textContent = conn.name + ' · ' + (meta && meta.label ? meta.label : conn.type);
    menu.classList.add('open');
    var width = menu.offsetWidth || 208;
    var height = menu.offsetHeight || 90;
    menu.style.left = Math.max(4, Math.min(event.clientX, window.innerWidth - width - 6)) + 'px';
    menu.style.top = Math.max(4, Math.min(event.clientY, window.innerHeight - height - 6)) + 'px';
  }

  function openConnectionManager(editId) {
    hideConnContextMenu();
    closeConnDropdown();
    var editing = editId ? findConnection(editId) : null;
    var draft = editing ? cloneConnection(editing) : newConnectionDraft('mysql');
    if (draft.type === 'website' && !draft.siteId) {
      var ids = Object.keys(state.sites);
      draft.siteId = ids.length ? ids[0] : '';
    }
    if (!editing && draft.type === 'website') {
      var first = Object.keys(state.sites)[0];
      draft.siteId = first || '';
    }
    state.manager = {
      open: true,
      editingId: editing ? editing.id : null,
      type: draft.type || 'mysql',
      draft: draft
    };
    renderManagerList();
    renderConnectionManagerForm();
    showModal('connectionModal');
  }
  function closeConnectionManager() {
    state.manager.open = false;
    hideModal('connectionModal');
  }
  function selectManagerConnection(id) {
    var conn = findConnection(id);
    if (!conn) return;
    state.manager.editingId = conn.id;
    state.manager.type = conn.type;
    state.manager.draft = cloneConnection(conn);
    renderManagerList();
    renderConnectionManagerForm();
  }
  function newManagerConnection(type) {
    var draft = newConnectionDraft(type || 'mysql');
    if (draft.type === 'website') {
      var first = Object.keys(state.sites)[0];
      draft.siteId = first || '';
    }
    state.manager.editingId = null;
    state.manager.type = draft.type;
    state.manager.draft = draft;
    renderManagerList();
    renderConnectionManagerForm();
  }
  async function saveManagerConnection() {
    var draft = readManagerForm();
    var error = validateConnectionDraft(draft);
    if (error) { toast(error, 'err'); return; }
    var conn = buildConnectionFromDraft(draft);
    var previous = state.manager.editingId ? findConnection(state.manager.editingId) : null;
    if (previous) {
      // 改连接类型相当于换了一个连接：生成新 id，避免旧历史按 id 串到新类型上
      if (previous.type !== conn.type) {
        conn.id = uid(conn.type === 'website' ? 'web' : (conn.type === 'mysql' ? 'mysql' : conn.type));
        if (state.activeId === previous.id) state.activeId = conn.id;
        var oldSql = state.sqlByConnection[previous.id];
        if (oldSql) state.sqlByConnection[conn.id] = oldSql;
      } else {
        conn.id = previous.id;
      }
      conn.color = previous.color || conn.color;
      var index = state.connections.findIndex(function (item) { return item.id === previous.id; });
      if (index >= 0) state.connections[index] = conn;
    } else {
      conn.id = uid(conn.type === 'website' ? 'web' : (conn.type === 'mysql' ? 'mysql' : conn.type));
      state.connections.push(conn);
    }
    if (!state.activeId) {
      setActive(conn);
    }
    await persistKey(STORE.connections, state.connections);
    await persistKey(STORE.activeId, state.activeId);
    await persistKey(STORE.sqlByConnection, state.sqlByConnection);
    var activeNow = state.activeId === conn.id;
    closeConnectionManager();
    renderAll();
    if (activeNow) await activateConnection(conn.id);
    else toast('连接已保存', 'ok');
  }
  async function deleteManagerConnection() {
    var id = state.manager.editingId;
    if (!id) return;
    var conn = findConnection(id);
    if (!conn) return;
    var confirmed = await uiConfirm('确定删除连接“' + conn.name + '”吗？此操作不可撤销。', {
      title: '删除连接', confirmText: '删除', danger: true
    });
    if (!confirmed) return;
    state.connections = state.connections.filter(function (item) { return item.id !== id; });
    var wasActive = state.activeId === id;
    if (wasActive) {
      if (state.connections.length) setActive(state.connections[0]);
      else clearActive();
    }
    await persistKey(STORE.connections, state.connections);
    await persistKey(STORE.activeId, state.activeId);
    closeConnectionManager();
    renderAll();
    if (wasActive) {
      if (state.activeId) await activateConnection(state.activeId);
      else renderResults();
    } else {
      toast('连接已删除', 'ok');
    }
  }
  async function testManagerConnection() {
    var draft = readManagerForm();
    var error = validateConnectionDraft(draft);
    var box = $('formTestResult');
    if (error) {
      box.style.display = 'block';
      box.className = 'form-test-result err';
      box.textContent = error;
      return;
    }
    box.style.display = 'block';
    box.className = 'form-test-result';
    box.textContent = '正在测试连接…';
    var button = $('btnTestConnection');
    button.disabled = true;
    var temp = buildConnectionFromDraft(draft);
    try {
      var result = await testConnectionObject(temp);
      box.className = 'form-test-result ' + (result.ok ? 'ok' : 'err');
      box.textContent = result.message || (result.ok ? '连接成功' : '连接失败');
    } catch (e) {
      box.className = 'form-test-result err';
      box.textContent = e && e.message ? e.message : String(e);
    } finally {
      button.disabled = false;
    }
  }
  async function testConnectionObject(conn) {
    if (conn.type === 'website') {
      var site = siteFor(conn);
      if (!site) throw new Error('网站配置不存在');
      var result = await DBSite.test(site, conn);
      return { ok: result.ok !== false, message: result.message || (result.ok !== false ? '连接成功' : '连接失败') };
    }
    if (conn.type !== 'mysql') {
      if (!window.DBDrivers) throw new Error('数据库驱动未加载');
      var probe = await DBDrivers.probe(conn, conn.database || '');
      if (probe && probe.success === false) throw new Error(probe.message || '连接失败');
      return { ok: true, message: '连接成功 · ' + DBDrivers.meta(conn.type).short };
    }
    var res = await hostMysqlQuery({
      host: conn.host,
      port: conn.port || 3306,
      username: conn.username,
      password: conn.password || '',
      database: conn.database || '',
      sql: 'SELECT VERSION() AS version',
      timeoutMs: 30000
    });
    var set = res.resultSets && res.resultSets[0];
    var version = set && set.rows && set.rows[0] ? set.rows[0][0] : '';
    return { ok: true, message: '连接成功' + (version ? ' · ' + version : '') };
  }
  async function pickSqliteFile() {
    var input = $('connSqlitePath');
    if (!window.xtool || !xtool.fs || typeof xtool.fs.pickFile !== 'function') {
      toast('当前宿主不支持文件选择，请直接粘贴 SQLite 数据库文件的完整路径', 'err');
      if (input) input.focus();
      return;
    }
    try {
      var res = await xtool.fs.pickFile({ title: '选择 SQLite 数据库文件', persist: 'permanent' });
      var path = res && res.path ? String(res.path) : '';
      if (!path) return;
      if (input) input.value = path;
      if (state.manager && state.manager.draft) state.manager.draft.file = path;
    } catch (e) {
      toast(e && e.message ? e.message : '选择文件失败', 'err');
    }
  }
  function switchManagerType(type) {
    if (state.manager.type === type) return;
    readManagerForm();
    var previousType = state.manager.type;
    state.manager.type = type;
    state.manager.draft.type = type;
    if (type === 'website' && !state.manager.draft.siteId) {
      var first = Object.keys(state.sites)[0];
      state.manager.draft.siteId = first || '';
    }
    if (type !== 'website') {
      state.manager.draft.siteId = '';
      state.manager.draft.fields = {};
      if (window.DBDrivers) {
        var oldPort = DBDrivers.meta(previousType).port;
        var newPort = DBDrivers.meta(type).port;
        if (!state.manager.draft.port || state.manager.draft.port === oldPort) {
          state.manager.draft.port = newPort;
        }
        if (type === 'redis' && state.manager.draft.database && !/^\d+$/.test(state.manager.draft.database)) {
          state.manager.draft.database = '0';
        }
      }
    }
    renderConnectionManagerForm();
  }

  async function activateConnection(id, options) {
    var conn = findConnection(id);
    if (!conn) return;
    // 离开旧连接前：把编辑器内容写回它的 tab，并记住该连接停在哪个 tab
    saveEditorSession();
    if (state.querying) {
      querySerial++;
      setQuerying(false);
      state.querying = false;
    }
    state.activeId = conn.id;
    state.activeDatabase = (options && options.database) || connectionDatabase(conn);
    state.databases = [];
    state.dbLoading = true;
    state.schema = { tables: [], error: '', loading: true, key: '' };
    state.schemaOpen = defaultSchemaOpen(conn);
    state.result = null;
    state.queryError = '';
    state.resultPage = 1;
    persistKey(STORE.activeId, state.activeId);
    // 恢复目标连接的编辑会话：切回上次那个 tab，没有则新建一个属于它的 tab
    restoreTabForConnection(conn);
    renderConnections();
    renderActiveHeader();
    renderSchema();
    renderResults();
    updateFavoriteButton();
    if (state.erOpen) {
      if (!isRelationalConnection(conn)) {
        setErViewOpen(false);
        toast('仅关系型数据库支持 ER 图，已返回查询界面', 'info');
      } else {
        syncErData();
      }
    }
    var dbToken = ++dbSerial;
    try {
      var databaseList = await loadDatabaseList(conn);
      if (dbToken !== dbSerial || state.activeId !== conn.id) return;
      state.databases = databaseList;
      state.dbLoading = false;
      // Prefer a configured database; if it is missing from the server list keep it visible.
      var wanted = (options && options.database) || connectionDatabase(conn) || state.activeDatabase || '';
      if (wanted) {
        state.activeDatabase = wanted;
      } else if (databaseList.length === 1) {
        state.activeDatabase = databaseList[0];
      } else {
        state.activeDatabase = '';
      }
      renderDatabaseSelect();
    } catch (e) {
      if (dbToken !== dbSerial || state.activeId !== conn.id) return;
      state.dbLoading = false;
      state.databases = conn.database ? [conn.database] : [];
      state.activeDatabase = (options && options.database) || conn.database || '';
      renderDatabaseSelect();
      toast('读取数据库列表失败：' + (e && e.message ? e.message : e), 'err');
    }
    renderActiveHeader();
    await loadSchemaForActive(conn);
    if (!options || options.initial !== true) {
      // 激活后不抢占焦点；新连接首次打开时 SQL 编辑器可以直接输入。
    }
  }

  async function loadDatabaseList(conn) {
    if (conn.type === 'website') {
      var site = siteFor(conn);
      if (!site) return connectionDatabase(conn) ? [connectionDatabase(conn)] : [];
      try {
        var list = await DBSite.listDatabases(site, conn);
        if (Array.isArray(list) && list.length) return list;
      } catch (e) {
        // Some sites don't expose a database list. Fall back to the configured field.
      }
      var fallback = connectionDatabase(conn);
      return fallback ? [fallback] : [];
    }
    if (conn.type !== 'mysql') {
      if (!window.DBDrivers) return connectionDatabase(conn) ? [connectionDatabase(conn)] : [];
      var custom = await DBDrivers.databases(conn);
      if (custom.length) return custom;
      var redisFallback = conn.type === 'redis' ? ['0','1','2','3','4','5','6','7','8','9','10','11','12','13','14','15'] : [];
      return redisFallback.length ? redisFallback : (connectionDatabase(conn) ? [connectionDatabase(conn)] : []);
    }
    try {
      var res = await hostMysqlQuery({
        host: conn.host,
        port: conn.port || 3306,
        username: conn.username,
        password: conn.password || '',
        database: '',
        sql: 'SHOW DATABASES',
        timeoutMs: 30000
      });
      var set = res.resultSets && res.resultSets[0];
      var rows = set && Array.isArray(set.rows) ? set.rows : [];
      var names = [];
      rows.forEach(function (row) {
        var name = Array.isArray(row) ? row[0] : (set.columns && set.columns.length ? row[set.columns[0]] : '');
        if (name !== null && name !== undefined && String(name) !== '') names.push(String(name));
      });
      return names;
    } catch (e) {
      if (e && e.code === 'MYSQL_CLIENT_NOT_FOUND') throw e;
      var fallbackMysql = connectionDatabase(conn);
      return fallbackMysql ? [fallbackMysql] : [];
    }
  }

  function loadSchemaForActive(conn) {
    var p = loadSchemaForActiveRun(conn);
    schemaLoadPromise = p;
    return p;
  }

  async function loadSchemaForActiveRun(conn) {
    var token = ++schemaSerial;
    var database = state.activeDatabase || '';
    var key = conn.id + '|' + database;
    // 同一连接/库刷新时保留树展开状态
    if (state.schema.key !== key) state.schemaOpen = defaultSchemaOpen(conn);
    state.schema = { tables: [], routines: [], error: '', loading: true, key: key };
    renderSchema();
    if (!database) {
      state.schema.loading = false;
      state.schema.error = '';
      renderSchema();
      return;
    }
    try {
      var model;
      if (conn.type === 'website') {
        var site = siteFor(conn);
        if (!site) throw new Error('网站配置不存在');
        if (!(site.hooks && site.hooks.schema) && !(site.operations && site.operations.schema)) {
          state.schema = { tables: [], routines: [], error: '该网站未配置结构接口', loading: false, key: key };
          renderSchema();
          return;
        }
        var result = await DBSite.schema(site, conn, database);
        model = DBSchemaMeta.fromWebsite(result);
      } else if (window.DBDrivers && conn.type !== 'mysql') {
        // ES loads all index mappings at once; the active index is only a
        // selection/query context, not a schema filter.
        model = await DBDrivers.loadSchema(conn, conn.type === 'elasticsearch' ? '' : database);
      } else {
        model = await DBSchemaMeta.loadMysql(hostMysqlQuery, {
          host: conn.host,
          port: conn.port || 3306,
          username: conn.username,
          password: conn.password || ''
        }, database);
      }
      if (token !== schemaSerial || state.activeId !== conn.id) return;
      state.schema = {
        tables: model.tables,
        routines: model.routines,
        error: '',
        loading: false,
        key: key
      };
    } catch (e) {
      if (token !== schemaSerial || state.activeId !== conn.id) return;
      state.schema = {
        tables: [],
        routines: [],
        error: (e && e.message ? e.message : String(e)),
        loading: false,
        key: key
      };
    }
    renderSchema();
  }

  async function onDatabaseSelected() {
    var select = $('databaseSelect');
    var conn = activeConnection();
    if (!conn || !select) return;
    var db = select.value || '';
    state.activeDatabase = db;
    conn.database = db;
    if (conn.type === 'website') {
      var site = siteFor(conn);
      if (site && (site.connectionFields || []).some(function (field) { return field.key === 'database'; })) {
        if (!conn.fields) conn.fields = {};
        conn.fields.database = db;
      }
    }
    await persistKey(STORE.connections, state.connections);
    renderActiveHeader();
    await loadSchemaForActive(conn);
  }

  function openMcpWriteAuth(info) {
    return new Promise(function (resolve) {
      if (mcpWritePending) {
        try { mcpWritePending(false); } catch (e) { /* ignore */ }
        mcpWritePending = null;
      }
      mcpWritePending = function (allowed) {
        mcpWritePending = null;
        hideModal('writeAuthModal');
        resolve(!!allowed);
      };
      $('writeAuthMeta').textContent = (info.connectionName || '当前连接')
        + (info.database ? ' · ' + info.database : '') + ' · ' + (info.type === 'website' ? '网站接口' : (window.DBDrivers ? DBDrivers.meta(info.type).short : 'MySQL 直连'));
      $('writeAuthSql').textContent = info.sql || '';
      showModal('writeAuthModal');
    });
  }
  function resolveMcpWriteAuth(allowed) {
    if (mcpWritePending) mcpWritePending(allowed);
  }

  function mcpContextDatabase(conn, fallback) {
    if (!conn) return fallback || '';
    return state.mcpContext[conn.id] || fallback || '';
  }

  async function configureWebsite(args) {
    args = args || {};
    var siteRaw = args.site;
    if (typeof siteRaw === 'string') {
      try { siteRaw = JSON.parse(siteRaw); } catch (e) { throw new Error('site 不是合法 JSON：' + e.message); }
    }
    var site = DBSite.normalizeSiteConfig(siteRaw);
    state.sites[site.id] = site;
    var createdConnection = null;
    if (args.connection) {
      var raw = args.connection;
      if (typeof raw === 'string') {
        try { raw = JSON.parse(raw); } catch (e) { throw new Error('connection 不是合法 JSON：' + e.message); }
      }
      raw = Object.assign({}, raw, { type: 'website', siteId: raw.siteId || site.id });
      var candidate = DBSite.normalizeConnectionConfig(raw);
      candidate.siteId = site.id;
      candidate.fields = candidate.fields || {};
      (site.connectionFields || []).forEach(function (field) {
        if (candidate.fields[field.key] === undefined && field.default !== undefined) {
          candidate.fields[field.key] = field.default;
        }
      });
      var missing = (site.connectionFields || []).filter(function (field) {
        return field.required && (candidate.fields[field.key] === undefined || candidate.fields[field.key] === null || String(candidate.fields[field.key]).trim() === '');
      });
      if (missing.length) {
        throw new Error('网站连接缺少必填字段：' + missing.map(function (f) { return f.key; }).join(', '));
      }
      candidate.database = candidate.fields.database !== undefined ? String(candidate.fields.database) : String(candidate.database || '');
      var existing = raw.id ? state.connections.find(function (c) { return c.id === raw.id; }) : null;
      if (!existing && !raw.id) {
        existing = state.connections.find(function (c) { return c.type === 'website' && c.name === candidate.name; });
      }
      if (existing) {
        candidate.id = existing.id;
        candidate.color = existing.color || candidate.color;
        var idx = state.connections.findIndex(function (c) { return c.id === existing.id; });
        if (idx >= 0) state.connections[idx] = candidate;
      } else {
        state.connections.push(candidate);
      }
      if (args.activate || !state.activeId) setActive(candidate);
      createdConnection = candidate;
    } else if (!state.activeId) {
      // Site-only configuration does not change the active connection.
    }
    await persistKey(STORE.sites, state.sites);
    await persistKey(STORE.connections, state.connections);
    await persistKey(STORE.activeId, state.activeId);
    renderConnections();
    if (state.manager.open) {
      renderManagerList();
      renderConnectionManagerForm();
    }
    if (createdConnection && state.activeId === createdConnection.id) {
      await activateConnection(createdConnection.id);
    }
    return {
      success: true,
      siteId: site.id,
      connectionId: createdConnection ? createdConnection.id : '',
      connectionName: createdConnection ? createdConnection.name : '',
      message: createdConnection ? '网站配置和连接已保存' : '网站配置已保存'
    };
  }

  async function getWebsiteConfig(args) {
    args = args || {};
    var sites = {};
    Object.keys(state.sites).forEach(function (id) {
      if (!args.siteId || args.siteId === id) sites[id] = state.sites[id];
    });
    var connections = state.connections.filter(function (conn) {
      return conn.type === 'website' && (!args.siteId || conn.siteId === args.siteId);
    }).map(function (conn) {
      var copy = connectionSummary(conn);
      copy.fields = maskFields(conn.fields);
      return copy;
    });
    return {
      success: true,
      sites: sites,
      connections: connections,
      guide: window.DB_WEBSITE_GUIDE || ''
    };
  }

  async function listConnectionsForMcp() {
    return {
      success: true,
      connections: state.connections.map(connectionSummary),
      activeConnectionId: state.activeId
    };
  }

  function focusDbWindow() {
    try {
      if (window.xtool && window.xtool.panel && typeof window.xtool.panel.focus === 'function') {
        return Promise.resolve(window.xtool.panel.focus()).then(function () {
          return true;
        }, function () {
          return false;
        });
      }
    } catch (e) {
      /* older Web Runtime versions do not have panel.focus */
    }
    return Promise.resolve(false);
  }

  function mcpTabInfo(tab) {
    if (!tab) return null;
    var conn = findConnection(tab.connectionId);
    return {
      id: tab.id,
      title: tab.title,
      sqlPreview: shortSql(tab.sql, 300),
      connectionId: tab.connectionId,
      connectionName: conn ? conn.name : '',
      connectionType: tab.connectionType,
      active: tab.id === state.activeSqlTabId
    };
  }

  function tabsForConnection(conn) {
    if (!conn) return [];
    return state.sqlTabs.filter(function (tab) {
      return tab.connectionId === conn.id;
    });
  }

  function findMcpTab(conn, filter) {
    var tabs = tabsForConnection(conn);
    if (!filter) return null;
    var key = String(filter).trim();
    if (!key) return null;
    var lower = key.toLowerCase();
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].id === key) return tabs[i];
    }
    for (i = 0; i < tabs.length; i++) {
      if (String(tabs[i].title || '').toLowerCase() === lower) return tabs[i];
    }
    for (i = tabs.length - 1; i >= 0; i--) {
      if (String(tabs[i].title || '').toLowerCase().indexOf(lower) >= 0
        || String(tabs[i].sql || '').toLowerCase().indexOf(lower) >= 0) {
        return tabs[i];
      }
    }
    return null;
  }

  function listTabsForMcp(args) {
    args = args || {};
    var filter = String(args.connection || '').trim();
    var conn = filter ? findConnection(filter) : activeConnection();
    if (filter && !conn) throw new Error('找不到连接：' + filter);
    if (!conn) throw new Error('没有可用的数据库连接。');
    return {
      success: true,
      connectionId: conn.id,
      connectionName: conn.name,
      activeTabId: state.activeId === conn.id ? state.activeSqlTabId : (state.lastTabByConnection[conn.id] || ''),
      tabs: tabsForConnection(conn).map(mcpTabInfo)
    };
  }

  async function focusTabForMcp(args) {
    args = args || {};
    var rawConnection = String(args.connection || '').trim();
    var rawTab = String(args.tab || args.tabId || args.tab_id || '').trim();
    var conn = rawConnection ? findConnection(rawConnection) : null;
    if (rawConnection && !conn) throw new Error('找不到连接：' + rawConnection);
    var target = null;
    if (!conn && rawTab) {
      // A globally unique tab id is enough to infer the connection.
      var byId = findSqlTab(rawTab);
      if (byId) {
        target = byId;
        conn = findConnection(byId.connectionId);
      }
    }
    if (!conn) conn = activeConnection();
    if (!conn) throw new Error('没有可用的数据库连接。');
    if (rawTab && !target) {
      target = findMcpTab(conn, rawTab);
      if (!target) {
        var names = tabsForConnection(conn).map(function (tab) { return tab.title; });
        throw new Error('连接“' + conn.name + '”下找不到标签页“' + rawTab + '”'
          + (names.length ? '；可用标签页：' + names.join('、') : ''));
      }
    }
    if (target && target.connectionId !== conn.id) {
      throw new Error('标签页不属于连接“' + conn.name + '”');
    }
    if (state.activeId !== conn.id) {
      var activation = activateConnection(conn.id, {});
      if (activation && typeof activation.catch === 'function') {
        activation.catch(function (e) {
          console.error('[dbq] focus_tab connection switch failed', e);
        });
      }
    }
    if (target) switchSqlTab(target.id);
    var active = activeSqlTab();
    if (!active) {
      active = newSqlTab('');
      state.sqlTabs.push(active);
      state.activeSqlTabId = active.id;
      rememberTabForConnection(conn.id, active.id);
      loadSqlTabIntoEditor(active);
      renderSqlTabs();
      saveSqlTabsNow();
    }
    var focused = await focusDbWindow();
    return {
      success: true,
      connectionId: conn.id,
      connectionName: conn.name,
      tabId: active.id,
      tabTitle: active.title,
      windowFocused: focused,
      message: focused
        ? '已切换到指定标签页，并将 DB Query 窗口带到前台'
        : '已切换到指定标签页（当前 Web Runtime 不支持聚焦窗口）'
    };
  }

  // MCP/agent queries are also ordinary queries from the user's point of view:
  // put the SQL in a fresh tab and show its result instead of silently running
  // it in the background.  The tab creation is best-effort; a UI/rendering
  // problem must never change the MCP tool result.
  function showMcpQueryTab(conn, sql, database, result, error, started) {
    try {
      if (!conn) return;
      if (state.activeId !== conn.id) {
        var activation = activateConnection(conn.id, { database: database || undefined });
        if (activation && typeof activation.catch === 'function') {
          activation.catch(function (e) {
            console.error('[dbq] MCP query connection activation failed', e);
          });
        }
      }
      syncActiveTabFromEditor();
      var tab = newSqlTab(sql, conn.id, conn.type);
      state.sqlTabs.push(tab);
      state.activeSqlTabId = tab.id;
      rememberTabForConnection(conn.id, tab.id);
      loadSqlTabIntoEditor(tab);
      renderSqlTabs();
      saveSqlTabsNow();

      if (error) {
        state.queryError = error && error.message ? error.message : String(error);
        state.result = null;
      } else {
        var uiResult = {};
        if (result) {
          Object.keys(result).forEach(function (key) {
            uiResult[key] = result[key];
          });
        }
        uiResult.connectionId = conn.id;
        uiResult.connectionName = conn.name;
        uiResult.database = database || '';
        uiResult.sql = sql;
        uiResult.elapsedMs = uiResult.elapsedMs !== undefined
          ? uiResult.elapsedMs
          : (started ? Math.max(0, performance.now() - started) : 0);
        if (Object.keys(state.rowEdits).length) {
          toast('有未保存的行修改，AI 查询已切换结果', 'info');
        }
        state.rowEdits = {};
        state.rowEditMode = false;
        state.rowDetailIndex = -1;
        hideModal('rowDetailModal');
        state.queryError = '';
        state.result = uiResult;
        state.resultIndex = 0;
        state.resultPage = 1;
        if (state.resultViewFor !== conn.type) {
          state.resultView = (conn.type === 'elasticsearch' || conn.type === 'mongo') ? 'json' : 'table';
          state.resultViewFor = conn.type;
        }
      }
      renderResults();
      updateFavoriteButton();
      focusDbWindow();
      return mcpTabInfo(tab);
    } catch (e) {
      console.error('[dbq] MCP query tab presentation failed', e);
      return null;
    }
  }

  async function runMcpQuery(args) {
    args = args || {};
    var silent = args.silent === true || args.silent === 'true' || args.silent === 1;
    var conn = null;
    var databaseOverride = String(args.database || '').trim();
    if (args.connection) {
      conn = findConnection(args.connection);
      if (!conn) throw new Error('找不到连接：' + args.connection);
    } else if (args.database_name) {
      conn = findConnection(args.database_name);
      if (!conn) {
        databaseOverride = String(args.database_name).trim();
        conn = activeConnection();
      }
    }
    if (!conn) conn = activeConnection();
    if (!conn) throw new Error('没有可用的数据库连接，请先在 DB Query 中新建连接。');
    var database = databaseOverride
      || mcpContextDatabase(conn, conn.id === state.activeId ? state.activeDatabase : connectionDatabase(conn))
      || connectionDatabase(conn);
    var sql = String(args.sql || '').trim();
    if (!sql) throw new Error('sql is required');
    if (conn.type === 'elasticsearch') {
      if (!window.ESClient || typeof ESClient.splitRequests !== 'function') {
        throw new Error('ES 客户端未加载');
      }
      var esRequests = ESClient.splitRequests(sql);
      if (!esRequests.length) {
        throw new Error('没有可执行的 Elasticsearch 请求，请输入例如：GET /index/_search');
      }
      if (esRequests.length > 1) {
        throw new Error('query_db 对 Elasticsearch 只接受一条请求；请拆成多次调用。');
      }
      var esReq = esRequests[0];
      if (!isReadOnlyEsRequest(esReq)) {
        throw new Error('query_db 对 Elasticsearch 只允许查询类请求（GET/HEAD 或搜索类 POST）；写操作请在 DB Query 界面中执行。');
      }
      var esStarted = performance.now();
      var esResult;
      try {
        esResult = await executeOnConnection(conn, esReq.text, database);
      } catch (e) {
        if (!silent) showMcpQueryTab(conn, esReq.text, database, null, e, esStarted);
        throw e;
      }
      var esFirst = esResult.resultSets && esResult.resultSets[0] || { columns: [], rows: [] };
      var esColumns = Array.isArray(esFirst.columns) ? esFirst.columns : [];
      var esObjects = resultSetToObjects(esFirst);
      if (!silent) {
        addHistory({
          sql: esReq.text,
          ms: performance.now() - esStarted,
          connectionId: conn.id,
          connectionName: conn.name,
          connectionType: conn.type,
          database: database,
          success: true,
          rowCount: esObjects.length,
          source: 'mcp'
        });
      }
      var esTab = silent ? null : showMcpQueryTab(conn, esReq.text, database, esResult, null, esStarted);
      return {
        success: true,
        silent: silent,
        connectionName: conn.name,
        connectionId: conn.id,
        databaseName: database,
        tabId: esTab ? esTab.id : '',
        tabTitle: esTab ? esTab.title : '',
        sql: esReq.text,
        columns: esColumns,
        rows: esObjects,
        totalCount: esObjects.length,
        elapsedMs: esResult.elapsedMs !== undefined ? esResult.elapsedMs : performance.now() - esStarted,
        message: esResult.message || '',
        warnings: esResult.warnings || '',
        resultSetCount: (esResult.resultSets || []).length
      };
    }
    if (conn.readOnly && !isReadOnlySql(sql, conn)) throw new Error('连接“' + conn.name + '”是只读的，禁止写操作。');
    var statements = splitSqlStatements(sql);
    if (statements.length > 1) {
      throw new Error('query_db 只接受单条 SQL 语句；请拆成多次调用。');
    }
    if (!statements.length) throw new Error('sql is empty');
    var statement = statements[0].text;
    if (firstKeyword(statement) === 'USE') {
      var useMatch = statement.match(/^USE\s+`?([A-Za-z0-9_$-]+)`?\s*$/i);
      if (!useMatch) throw new Error('USE 语句格式不正确');
      state.mcpContext[conn.id] = useMatch[1];
      return {
        success: true,
        connectionName: conn.name,
        connectionId: conn.id,
        databaseName: useMatch[1],
        message: 'MCP 当前数据库已切换为 ' + useMatch[1],
        columns: [],
        rows: [],
        totalCount: 0
      };
    }
    var classify = classifyStatement(statement);
    if (classify === 'other') {
      throw new Error('query_db 仅支持 SELECT/SHOW/DESCRIBE/EXPLAIN/WITH 等读语句和 INSERT/UPDATE/DELETE/REPLACE；DDL 请在界面中手动执行。');
    }
    if (classify === 'ddl') {
      throw new Error('query_db 不允许执行 DDL；请在 DB Query 界面中手动执行。');
    }
    if (classify === 'dml') {
      if (conn.readOnly) throw new Error('连接“' + conn.name + '”是只读的，禁止写操作。');
      var guard = writeGuard(statement);
      if (!guard.ok) throw new Error('写操作被安全检查拒绝：' + guard.reason + '。请补全 WHERE 条件后重试。');
      var allowed = await openMcpWriteAuth({
        sql: statement,
        connectionName: conn.name,
        database: database,
        type: conn.type
      });
      if (!allowed) throw new Error('用户拒绝了本次 MCP 写操作');
    }
    var started = performance.now();
    var result;
    try {
      result = await executeOnConnection(conn, statement, database);
    } catch (e) {
      if (!silent) showMcpQueryTab(conn, statement, database, null, e, started);
      throw e;
    }
    var first = result.resultSets && result.resultSets[0] || { columns: [], rows: [] };
    var columns = Array.isArray(first.columns) ? first.columns : [];
    var objects = resultSetToObjects(first);
    if (!silent) {
      addHistory({
        sql: statement,
        ms: performance.now() - started,
        connectionId: conn.id,
        connectionName: conn.name,
        connectionType: conn.type,
        database: database,
        success: true,
        rowCount: objects.length,
        source: 'mcp'
      });
    }
    var queryTab = silent ? null : showMcpQueryTab(conn, statement, database, result, null, started);
    return {
      success: true,
      silent: silent,
      connectionName: conn.name,
      connectionId: conn.id,
      databaseName: database,
      tabId: queryTab ? queryTab.id : '',
      tabTitle: queryTab ? queryTab.title : '',
      sql: statement,
      columns: columns,
      rows: objects,
      totalCount: objects.length,
      elapsedMs: result.elapsedMs !== undefined ? result.elapsedMs : performance.now() - started,
      message: result.message || '',
      warnings: result.warnings || '',
      resultSetCount: (result.resultSets || []).length
    };
  }

  function initMcp() {
    if (!window.DBMcp || typeof window.DBMcp.registerAll !== 'function') {
      if (window.DBApp) window.DBApp.setMcpStatus('MCP: 不可用', 'err');
      return Promise.resolve();
    }
    return window.DBMcp.registerAll({
      runMcpQuery: runMcpQuery,
      listConnections: listConnectionsForMcp,
      listTabs: listTabsForMcp,
      focusTab: focusTabForMcp,
      configureWebsite: configureWebsite,
      getWebsiteConfig: getWebsiteConfig,
      setStatus: setMcpStatus
    });
  }
  function setMcpStatus(text, cls) {
    var el = $('mcpStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'status-chip' + (cls ? ' ' + cls : '');
    var wrap = $('mcpStatusWrap');
    var connected = cls === 'ok' || /已连接/.test(String(text));
    if (wrap) wrap.classList.toggle('connected', connected);
    if ($('mcpPopUrl')) $('mcpPopUrl').textContent = DEFAULT_MCP_ENDPOINT;
    // 已连接时从宿主读取真实端点（含 Token），悬停面板里显示当前地址
    if (connected && $('mcpPopUrl')) {
      mcpGatewayServer().then(function (gateway) {
        if (gateway && gateway.url) $('mcpPopUrl').textContent = gateway.url;
      });
    }
  }

  function bindEvents() {
    if (window.DBSchemaDialog) DBSchemaDialog.bind();
    if (window.DBLayoutSplit) DBLayoutSplit.init();
    $('btnThemeToggle').addEventListener('click', function () {
      setThemeScheme(state.theme === 'dark' ? 'light' : 'dark', true);
    });
    $('btnManageConnections').addEventListener('click', function () {
      openConnectionManager(activeConnection() ? state.activeId : null);
    });
    $('activeConnectionBtn').addEventListener('click', function () {
      toggleConnDropdown();
    });
    $('activeConnectionBtn').addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      if (!connDropdownOpen()) openConnDropdown();
      focusConnDropdownItem(event.key === 'ArrowUp' ? -1 : 1);
    });
    $('connDropdown').addEventListener('click', function (event) {
      var action = event.target.closest('[data-dd-action]');
      if (action) {
        var kind = action.getAttribute('data-dd-action');
        closeConnDropdown();
        if (kind === 'manage') openConnectionManager(activeConnection() ? state.activeId : null);
        else if (kind === 'new') openConnectionManager(null);
        return;
      }
      var item = event.target.closest('[data-dd-conn]');
      if (item) {
        var id = item.getAttribute('data-dd-conn');
        closeConnDropdown();
        activateConnection(id);
      }
    });
    $('connDropdown').addEventListener('contextmenu', function (event) {
      var item = event.target.closest('[data-dd-conn]');
      if (!item) return;
      var id = item.getAttribute('data-dd-conn');
      closeConnDropdown();
      showConnContextMenu(event, id);
    });
    $('connDropdown').addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        focusConnDropdownItem(event.key === 'ArrowUp' ? -1 : 1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeConnDropdown();
        var btn = $('activeConnectionBtn');
        if (btn) btn.focus();
      }
    });
    $('btnNewConnection').addEventListener('click', function () {
      openConnectionManager(null);
    });
    $('btnModalNewConnection').addEventListener('click', function () {
      newManagerConnection('mysql');
    });
    $('btnCloseConnectionModal').addEventListener('click', closeConnectionManager);
    $('btnDeleteConnection').addEventListener('click', deleteManagerConnection);
    $('btnCopyMcpConfig').addEventListener('click', function () {
      copyMcpConfig(state.manager.editingId);
    });
    $('btnMcpPopCopy').addEventListener('click', function () {
      copyDbQueryMcpConfig();
    });
    $('btnMcpPopCopyPure').addEventListener('click', function () {
      copyDbQueryMcpClientConfig();
    });
    var mcpWrap = $('mcpStatusWrap');
    mcpWrap.addEventListener('mouseenter', function () { mcpWrap.classList.add('hover'); });
    mcpWrap.addEventListener('mouseleave', function () { mcpWrap.classList.remove('hover'); });
    $('btnTestConnection').addEventListener('click', testManagerConnection);
    $('btnSaveConnection').addEventListener('click', saveManagerConnection);
    $('btnPickSqliteFile').addEventListener('click', pickSqliteFile);
    $('btnTogglePassword').addEventListener('click', function () {
      var input = $('connPassword');
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      this.textContent = show ? '隐藏' : '显示';
    });
    $('btnWebsiteGuide').addEventListener('click', openWebsiteGuide);
    $('btnCloseWebsiteGuide').addEventListener('click', closeWebsiteGuide);
    $('btnWebsiteGuideDone').addEventListener('click', closeWebsiteGuide);
    $('btnCopyAllWebsiteGuide').addEventListener('click', copyAllWebsiteGuide);
    $('websiteGuideModal').addEventListener('click', function (event) {
      if (event.target === this) closeWebsiteGuide();
    });
    document.querySelectorAll('[data-guide-copy]').forEach(function (button) {
      button.addEventListener('click', function () {
        var target = $(button.getAttribute('data-guide-copy'));
        if (target) copyText(target.value !== undefined ? target.value : target.textContent);
      });
    });
    $('connectionModal').addEventListener('click', function (event) {
      if (event.target === this) closeConnectionManager();
    });
    $('connTypeSwitch').addEventListener('click', function (event) {
      var button = event.target.closest('[data-conn-type]');
      if (button) switchManagerType(button.getAttribute('data-conn-type'));
    });
    $('connSiteId').addEventListener('change', function () {
      readManagerForm();
      state.manager.draft.siteId = this.value;
      renderDynamicSiteFields();
    });
    $('managerConnectionList').addEventListener('click', function (event) {
      var item = event.target.closest('[data-manager-conn]');
      if (item) selectManagerConnection(item.getAttribute('data-manager-conn'));
    });
    $('connectionList').addEventListener('click', function (event) {
      var edit = event.target.closest('[data-edit-conn]');
      if (edit) {
        openConnectionManager(edit.getAttribute('data-edit-conn'));
        return;
      }
      var item = event.target.closest('[data-conn-id]');
      if (item) activateConnection(item.getAttribute('data-conn-id'));
    });
    $('connectionList').addEventListener('contextmenu', function (event) {
      var item = event.target.closest('[data-conn-id]');
      if (item) showConnContextMenu(event, item.getAttribute('data-conn-id'));
    });
    $('managerConnectionList').addEventListener('contextmenu', function (event) {
      var item = event.target.closest('[data-manager-conn]');
      if (item) showConnContextMenu(event, item.getAttribute('data-manager-conn'));
    });
    $('connMenuCopyMcp').addEventListener('click', function () {
      var menu = $('connContextMenu');
      var id = menu ? menu.getAttribute('data-conn-id') : null;
      hideConnContextMenu();
      copyMcpConfig(id);
    });
    $('connMenuEdit').addEventListener('click', function () {
      var menu = $('connContextMenu');
      var id = menu ? menu.getAttribute('data-conn-id') : null;
      hideConnContextMenu();
      if (id) openConnectionManager(id);
    });
    document.addEventListener('click', function (event) {
      var menu = $('connContextMenu');
      if (menu && menu.classList.contains('open') && !menu.contains(event.target)) hideConnContextMenu();
      var wrap = event.target.closest && event.target.closest('.topbar-connection-wrap');
      if (connDropdownOpen() && !wrap) closeConnDropdown();
    });
    window.addEventListener('resize', function () {
      hideConnContextMenu();
      closeConnDropdown();
    });
    $('databaseSelect').addEventListener('change', onDatabaseSelected);
    document.querySelectorAll('.sidebar-tab').forEach(function (tab) {
      tab.addEventListener('click', function () { showPane(tab.getAttribute('data-tab')); });
    });
    $('historySearch').addEventListener('input', renderHistory);
    $('favoriteSearch').addEventListener('input', renderFavorites);
    $('schemaSearch').addEventListener('input', renderSchema);
    $('btnClearHistory').addEventListener('click', async function () {
      if (!state.history.length) return;
      var confirmed = await uiConfirm('清空全部查询历史？此操作不可撤销。', {
        title: '清空查询历史', confirmText: '清空', danger: true
      });
      if (!confirmed) return;
      state.history = [];
      await persistKey(STORE.history, state.history);
      renderHistory();
      toast('查询历史已清空', 'ok');
    });
    $('btnRefreshSchema').addEventListener('click', function () {
      if (activeConnection()) loadSchemaForActive(activeConnection());
    });
    $('btnAddFavorite').addEventListener('click', addFavoriteFromEditor);
    $('btnFavorite').addEventListener('click', addFavoriteFromEditor);
    $('lineNumbers').addEventListener('click', function (event) {
      var btn = event.target.closest('[data-ln-stmt]');
      if (!btn) return;
      event.stopPropagation();
      var statements = statementsFor(activeConnection(), $('sqlInput').value);
      var stmt = statements[Number(btn.getAttribute('data-ln-stmt'))];
      if (stmt) runSqlText(stmt.text);
    });
    $('historyList').addEventListener('click', function (event) {
      var run = event.target.closest('[data-run-history]');
      if (run) {
        event.stopPropagation();
        var runEntry = state.history.find(function (h) { return h.id === run.getAttribute('data-run-history'); });
        if (runEntry) openHistoryEntry(runEntry, true).catch(function (e) { toast(e && e.message ? e.message : String(e), 'err'); });
        return;
      }
      var del = event.target.closest('[data-delete-history]');
      if (del) {
        event.stopPropagation();
        deleteHistory(del.getAttribute('data-delete-history'));
        return;
      }
      var item = event.target.closest('[data-history-id]');
      if (!item) return;
      var entry = state.history.find(function (h) { return h.id === item.getAttribute('data-history-id'); });
      if (entry) openHistoryEntry(entry, false).catch(function (e) { toast(e && e.message ? e.message : String(e), 'err'); });
    });
    $('favoritesList').addEventListener('click', function (event) {
      var run = event.target.closest('[data-run-favorite]');
      if (run) {
        event.stopPropagation();
        var runEntry = state.favorites.find(function (f) { return f.id === run.getAttribute('data-run-favorite'); });
        if (runEntry) openFavoriteEntry(runEntry, true).catch(function (e) { toast(e && e.message ? e.message : String(e), 'err'); });
        return;
      }
      var del = event.target.closest('[data-delete-favorite]');
      if (del) {
        event.stopPropagation();
        deleteFavorite(del.getAttribute('data-delete-favorite'));
        return;
      }
      var item = event.target.closest('[data-favorite-id]');
      if (!item) return;
      var entry = state.favorites.find(function (f) { return f.id === item.getAttribute('data-favorite-id'); });
      if (entry) openFavoriteEntry(entry, false).catch(function (e) { toast(e && e.message ? e.message : String(e), 'err'); });
    });
    if (window.DBSchemaTree) DBSchemaTree.bind(schemaTreeContext());
    $('btnNewSqlTab').addEventListener('click', createSqlTab);
    $('sqlTabs').addEventListener('click', function (event) {
      var close = event.target.closest('[data-sql-tab-close]');
      if (close) {
        event.stopPropagation();
        closeSqlTab(close.getAttribute('data-sql-tab-close'));
        return;
      }
      var tab = event.target.closest('[data-sql-tab]');
      if (tab) switchSqlTab(tab.getAttribute('data-sql-tab'));
    });
    $('sqlTabs').addEventListener('dblclick', function (event) {
      var title = event.target.closest('.sql-tab-title');
      if (!title) return;
      var tab = title.closest('[data-sql-tab]');
      if (!tab) return;
      event.preventDefault();
      startRenameSqlTab(tab.getAttribute('data-sql-tab'));
    });
    $('sqlTabs').addEventListener('keydown', function (event) {
      var tabEl = event.target.closest('[data-sql-tab]');
      if (!tabEl || event.target !== tabEl) return;
      var id = tabEl.getAttribute('data-sql-tab');
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        switchSqlTab(id);
      } else if (event.key === 'F2') {
        event.preventDefault();
        event.stopPropagation();
        startRenameSqlTab(id);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        event.stopPropagation();
        var list = visibleSqlTabs();
        var index = list.findIndex(function (tab) { return tab.id === id; });
        var next = list[index + (event.key === 'ArrowRight' ? 1 : -1)];
        if (next) {
          var nextId = next.id;
          switchSqlTab(nextId);
          var box = $('sqlTabs');
          var items = box ? box.querySelectorAll('.sql-tab') : [];
          for (var i = 0; i < items.length; i++) {
            if (items[i].getAttribute('data-sql-tab') === nextId) {
              items[i].focus();
              break;
            }
          }
        }
      }
    });
    var input = $('sqlInput');
    input.addEventListener('input', function () {
      updateEditorUi();
      scheduleSqlHighlight();
      updateFavoriteButton();
      saveCurrentSqlSoon();
      scheduleSuggest();
    });
    input.addEventListener('scroll', function () {
      $('lineNumbers').scrollTop = input.scrollTop;
      syncSqlHighlightScroll();
      closeSuggest();
      var tab = activeSqlTab();
      if (tab) tab.scrollTop = input.scrollTop;
    });
    input.addEventListener('click', function () {
      updateEditorUi();
      closeSuggest();
    });
    input.addEventListener('keyup', updateEditorUi);
    input.addEventListener('keydown', function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        runFromEditor(event.shiftKey ? 'selection' : 'all');
        return;
      }
      if (handleSuggestKey(event)) return;
      // IDEA / VS Code 风格的重新格式化：有选区只排版选区
      if (((event.ctrlKey || event.metaKey) && event.altKey && (event.key === 'l' || event.key === 'L'))
          || (event.shiftKey && event.altKey && (event.key === 'F' || event.key === 'f'))) {
        event.preventDefault();
        formatEditor();
        return;
      }
      if (event.key === 'Tab' && !event.shiftKey) {
        var conn = activeConnection();
        var cursorAt = input.selectionStart || 0;
        var ghost = null;
        if (conn && conn.type === 'redis' && window.RedisHints && !ac.open) {
          ghost = RedisHints.hintAt(input.value, cursorAt);
        } else if (conn && conn.type === 'elasticsearch' && window.ESHints && !ac.open) {
          ghost = ESHints.hintAt(input.value, cursorAt, {
            indices: state.databases,
            defaultIndex: conn.database
          });
        }
        if (ghost) {
          event.preventDefault();
          var tail = input.value.slice(input.selectionEnd);
          input.value = input.value.slice(0, cursorAt) + ghost.text + tail;
          var acceptedAt = cursorAt + ghost.text.length;
          input.setSelectionRange(acceptedAt, acceptedAt);
          updateEditorUi();
          scheduleSqlHighlight();
          scheduleSuggest();
          saveCurrentSqlSoon();
          return;
        }
        event.preventDefault();
        insertAtCursor('  ');
        return;
      }
    });
    input.addEventListener('blur', function () {
      setTimeout(closeSuggest, 80);
    });
    $('btnRun').addEventListener('click', function () { runFromEditor('all'); });
    $('btnRunSelection').addEventListener('click', function () { runFromEditor('selection'); });
    $('btnFormat').addEventListener('click', function () { formatEditor(); });
    $('btnClear').addEventListener('click', function () {
      if (!input.value.trim()) return;
      setEditorSql('', true);
      updateFavoriteButton();
      input.focus();
    });
    $('resultTabs').addEventListener('click', function (event) {
      var tab = event.target.closest('[data-result-tab]');
      if (!tab) return;
      var nextIndex = parseInt(tab.getAttribute('data-result-tab'), 10) || 0;
      if (activeServerPage() && nextIndex === 0) {
        if (state.resultPage !== 1) loadServerPage(1);
        else renderResults();
        return;
      }
      state.resultIndex = nextIndex;
      state.resultPage = 1;
      renderResults();
    });
    $('resultBody').addEventListener('mousedown', function () {
      // 进入结果区时清掉编辑器里可能残留的选区，避免上方查询文字同时也呈选中态
      var editor = $('sqlInput');
      if (editor) {
        if (editor.selectionStart !== editor.selectionEnd) {
          var caret = editor.selectionEnd;
          try { editor.setSelectionRange(caret, caret); } catch (e) { /* ignore */ }
        }
        if (document.activeElement === editor) editor.blur();
      }
    });
    $('resultBody').addEventListener('click', function (event) {
      // 正在选中结果文字时不弹出「行详情」，避免打断选中、影响 Ctrl+C 只复制所选内容
      var selection = window.getSelection && window.getSelection();
      if (selection && !selection.isCollapsed && String(selection).length) return;
      var td = event.target.closest('td[data-col]');
      if (td && state.rowEditMode && rowEditContext().editable) { startCellEdit(td); return; }
      // 编辑模式下点行号仍能打开行详情，方便单条保存 / 复制 UPDATE
      if (event.target.closest('td.row-num') && state.rowEditMode) {
        var numRow = event.target.closest('tr[data-row-index]');
        if (numRow) openRowDetail(parseInt(numRow.getAttribute('data-row-index'), 10));
        return;
      }
      var row = event.target.closest('tr[data-row-index]');
      if (row) openRowDetail(parseInt(row.getAttribute('data-row-index'), 10));
    });
    function selectionInResult() {
      var selection = window.getSelection && window.getSelection();
      if (!selection || selection.isCollapsed || !String(selection).length) return null;
      var anchor = selection.anchorNode && (selection.anchorNode.nodeType === 1 ? selection.anchorNode : selection.anchorNode.parentNode);
      var body = $('resultBody');
      if (!anchor || !body || !body.contains(anchor)) return null;
      return selection;
    }
    function collapseEditorSelection() {
      var editor = $('sqlInput');
      if (!editor || editor.selectionStart === editor.selectionEnd) return;
      var caret = editor.selectionEnd;
      try { editor.setSelectionRange(caret, caret); } catch (e) { /* ignore */ }
    }
    // 只要结果区出现选中文字，就立刻清掉编辑器选区，避免上方查询文字同时呈选中态。
    document.addEventListener('selectionchange', function () {
      if (selectionInResult()) collapseEditorSelection();
    });
    // Ctrl+C 时若选区位于结果区，强制剪贴板只放选中的结果文字。
    // 挂在 document 上，确保无论焦点在哪里都能拦截到结果区选区。
    document.addEventListener('copy', function (event) {
      var selection = selectionInResult();
      if (!selection || !event.clipboardData) return;
      collapseEditorSelection();
      event.clipboardData.setData('text/plain', selection.toString());
      event.preventDefault();
    });
    $('btnViewTable').addEventListener('click', function () { state.resultView = 'table'; renderResults(); });
    $('btnViewJson').addEventListener('click', function () { state.resultView = 'json'; renderResults(); });
    $('btnCopyResult').addEventListener('click', copyCurrentResult);
    $('btnExportCsv').addEventListener('click', exportCurrentCsv);
    $('pageSizeSelect').addEventListener('change', function () {
      state.resultPageSize = parseInt(this.value, 10) || TABLE_PREVIEW_LIMIT;
      state.resultPage = 1;
      var sp = activeServerPage();
      if (sp) {
        // 切换每页大小：保留已有 COUNT 总数（若未写 LIMIT），重新按新页大小加载第 1 页
        sp.pageSize = state.resultPageSize;
        sp.hasMore = true;
        sp.capped = false;
        if (sp.limit !== null && sp.limit !== undefined) {
          sp.total = null;
        } else if (sp.countError) {
          sp.total = null;
        }
        sp.loading = false;
        loadServerPage(1);
        return;
      }
      renderResults();
      scrollResultBodyToTop();
    });
    $('btnPageFirst').addEventListener('click', function () {
      if (activeServerPage()) { loadServerPage(1); return; }
      state.resultPage = 1;
      renderResults();
      scrollResultBodyToTop();
    });
    $('btnPagePrev').addEventListener('click', function () {
      if (activeServerPage()) { loadServerPage(state.resultPage - 1); return; }
      state.resultPage = Math.max(1, state.resultPage - 1);
      renderResults();
      scrollResultBodyToTop();
    });
    $('btnPageNext').addEventListener('click', function () {
      var sp = activeServerPage();
      if (sp) {
        if (sp.hasMore) loadServerPage(state.resultPage + 1);
        return;
      }
      state.resultPage += 1;
      renderResults();
      scrollResultBodyToTop();
    });
    $('btnPageLast').addEventListener('click', function () {
      var sp = activeServerPage();
      if (sp) {
        if (sp.total === null || sp.total === undefined) return;
        loadServerPage(Math.max(1, Math.ceil(sp.total / (sp.pageSize || currentPageSize()))));
        return;
      }
      var set = currentResultSet();
      var total = set && set.rows ? Math.max(1, Math.ceil(set.rows.length / currentPageSize())) : 1;
      state.resultPage = total;
      renderResults();
      scrollResultBodyToTop();
    });
    $('btnCloseRowDetail').addEventListener('click', closeRowDetail);
    $('rowDetailModal').addEventListener('click', function (event) {
      if (event.target === this) closeRowDetail();
    });
    $('btnEditMode').addEventListener('click', function () {
      var ctx = rowEditContext();
      if (!ctx.editable) { toast(ctx.reason || '当前连接不支持编辑', 'err'); return; }
      state.rowEditMode = !state.rowEditMode;
      renderResults();
      toast(state.rowEditMode ? '编辑已开启：单击单元格修改，改动可在行详情中保存' : '已退出编辑模式', 'info');
    });
    $('btnSaveEdits').addEventListener('click', saveAllRowEdits);
    $('btnRowSave').addEventListener('click', saveRowEdits);
    $('btnRowCopyUpdate').addEventListener('click', copyRowUpdateSql);
    $('btnRowRevert').addEventListener('click', revertRowEdits);
    $('btnRowSqlCopy').addEventListener('click', function () {
      var text = $('rowDetailSql').textContent;
      if (text) copyText(text);
    });
    $('rowDetailBody').addEventListener('input', function (event) {
      var ta = event.target.closest && event.target.closest('[data-rd-col]');
      if (!ta) return;
      var ctx = rowEditContext();
      if (!ctx.editable) return;
      var key = rowEditKey(ctx.setIndex, state.rowDetailIndex);
      var map = state.rowEdits[key] || (state.rowEdits[key] = {});
      map[ta.getAttribute('data-rd-col')] = { value: ta.value, isNull: false };
      var set = currentResultSet();
      var orig = cellOf(set && set.rows[state.rowDetailIndex], ctx.columns, ta.getAttribute('data-rd-col'));
      ta.classList.toggle('changed', String(ta.value) !== originalOf(orig));
      var tr = ta.closest('tr');
      if (tr) tr.classList.toggle('rd-changed-row', String(ta.value) !== originalOf(orig));
      autoSizeRdInputs();
      refreshRowDetailFooter(ctx, state.rowDetailIndex);
      renderResults();
    });
    $('rowDetailBody').addEventListener('click', function (event) {
      var btn = event.target.closest && event.target.closest('[data-rd-null]');
      if (!btn) return;
      var ctx = rowEditContext();
      if (!ctx.editable) return;
      var rowIndex = state.rowDetailIndex;
      var col = btn.getAttribute('data-rd-null');
      var key = rowEditKey(ctx.setIndex, rowIndex);
      var map = state.rowEdits[key] || (state.rowEdits[key] = {});
      var set = currentResultSet();
      var orig = cellOf(set && set.rows[rowIndex], ctx.columns, col);
      var current = map[col];
      var isNull = current ? !!current.isNull : (orig === null || orig === undefined);
      if (!isNull) {
        var text = current ? String(current.value) : displayOf(orig);
        map[col] = { value: text, isNull: true, prev: text };
      } else {
        var prev = current && current.prev !== undefined ? current.prev : '';
        map[col] = { value: prev, isNull: false };
      }
      renderRowDetail(rowIndex);
      renderResults();
    });
    $('btnDenyWrite').addEventListener('click', function () { resolveMcpWriteAuth(false); });
    $('btnAllowWrite').addEventListener('click', function () { resolveMcpWriteAuth(true); });
    $('writeAuthModal').addEventListener('click', function (event) {
      if (event.target === this) resolveMcpWriteAuth(false);
    });
    $('btnConfirmOk').addEventListener('click', function () { settleConfirm(true); });
    $('btnConfirmCancel').addEventListener('click', function () { settleConfirm(false); });
    $('confirmModal').addEventListener('click', function (event) {
      if (event.target === this) settleConfirm(false);
    });
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if ($('confirmModal').classList.contains('show')) { settleConfirm(false); return; }
      if (connDropdownOpen()) { closeConnDropdown(); var connBtn = $('activeConnectionBtn'); if (connBtn) connBtn.focus(); return; }
      if ($('connContextMenu').classList.contains('open')) { hideConnContextMenu(); return; }
      if ($('writeAuthModal').classList.contains('show')) { resolveMcpWriteAuth(false); return; }
      if ($('rowDetailModal').classList.contains('show')) { closeRowDetail(); return; }
      if ($('websiteGuideModal').classList.contains('show')) { closeWebsiteGuide(); return; }
      if ($('connectionModal').classList.contains('show')) { closeConnectionManager(); return; }
      if (state.erOpen && window.DBErDiagram && !event.defaultPrevented && DBErDiagram.handleEscape()) return;
      closeSuggest();
    });
    window.dbQuerySiteNotify = function (message, level) { toast(message, level === 'err' ? 'err' : 'info'); };
  }

  /* Smart SQL completion: schema-aware tables/columns, functions and keywords. */
  function closeSuggest() {
    ac.open = false;
    ac.items = [];
    ac.active = 0;
    ac.forceOpen = false;
    var popup = $('suggestPopup');
    if (popup) popup.classList.remove('show');
  }

  function sqlCursorInsideLiteral(before) {
    var quote = '';
    var lineComment = false;
    var blockComment = false;
    var i = 0;
    while (i < before.length) {
      var ch = before[i];
      var next = before[i + 1];
      if (lineComment) {
        if (ch === '\n') lineComment = false;
        i++;
        continue;
      }
      if (blockComment) {
        if (ch === '*' && next === '/') {
          blockComment = false;
          i += 2;
        } else {
          i++;
        }
        continue;
      }
      if (quote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === quote) {
          if (next === quote) {
            i += 2;
            continue;
          }
          quote = '';
        }
        i++;
        continue;
      }
      if (ch === '-' && next === '-') {
        lineComment = true;
        i += 2;
        continue;
      }
      if (ch === '#') {
        lineComment = true;
        i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        blockComment = true;
        i += 2;
        continue;
      }
      if (ch === '\'' || ch === '"' || ch === '`') {
        quote = ch;
      }
      i++;
    }
    return !!(quote || lineComment || blockComment);
  }

  function quoteSqlIdentifier(name) {
    var value = String(name || '');
    if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(value) && !SQL_ALIAS_RESERVED[value.toUpperCase()]) {
      return value;
    }
    return '`' + value.replace(/`/g, '``') + '`';
  }

  function findSchemaTable(name) {
    var target = String(name || '').replace(/`/g, '').trim().toLowerCase();
    if (!target) return null;
    var dot = target.lastIndexOf('.');
    if (dot >= 0) target = target.slice(dot + 1).trim();
    var tables = state.schema.tables || [];
    for (var i = 0; i < tables.length; i++) {
      if (String(tables[i].name || '').toLowerCase() === target) return tables[i];
    }
    return null;
  }

  function extractSqlReferences(sql) {
    var refs = [];
    var aliases = {};
    var ident = '(`[^`]+`|[A-Za-z0-9_$-]+)';
    var re = new RegExp('\\b(?:FROM|JOIN|UPDATE|INTO)\\s+' + ident
      + '(?:\\s*\\.\\s*' + ident + ')?', 'gi');
    var match;
    while ((match = re.exec(sql)) !== null) {
      var first = String(match[1] || '').replace(/`/g, '').trim();
      var second = match[2] ? String(match[2]).replace(/`/g, '').trim() : '';
      var table = second || first;
      if (!table) continue;
      refs.push(table);
      aliases[table.toLowerCase()] = table;
      var after = sql.slice(re.lastIndex);
      var aliasMatch = after.match(/^\s+(?:AS\s+)?(`?[A-Za-z_][A-Za-z0-9_$]*`?)/i);
      if (aliasMatch) {
        var aliasName = aliasMatch[1].replace(/`/g, '').trim();
        if (aliasName && !SQL_ALIAS_RESERVED[aliasName.toUpperCase()]) {
          aliases[aliasName.toLowerCase()] = table;
        }
      }
    }
    return { tables: refs, aliases: aliases };
  }

  function ensureSuggestMirror() {
    if (suggestMirror) return suggestMirror;
    suggestMirror = document.createElement('pre');
    suggestMirror.className = 'sql-suggest-mirror';
    suggestMirror.setAttribute('aria-hidden', 'true');
    document.body.appendChild(suggestMirror);
    return suggestMirror;
  }

  function measureSuggestCaret(input) {
    var mirror = ensureSuggestMirror();
    var style = window.getComputedStyle(input);
    mirror.style.width = input.clientWidth + 'px';
    mirror.style.height = 'auto';
    mirror.style.fontFamily = style.fontFamily;
    mirror.style.fontSize = style.fontSize;
    mirror.style.fontWeight = style.fontWeight;
    mirror.style.fontStyle = style.fontStyle;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.letterSpacing = style.letterSpacing;
    mirror.style.wordSpacing = style.wordSpacing;
    mirror.style.tabSize = style.tabSize;
    mirror.style.padding = style.padding;
    mirror.style.border = '0';
    mirror.style.boxSizing = 'border-box';
    mirror.style.whiteSpace = 'pre';
    mirror.style.wordBreak = 'normal';
    mirror.style.overflowWrap = 'normal';
    mirror.style.fontVariantLigatures = 'none';
    mirror.textContent = input.value.slice(0, input.selectionStart || 0);
    var marker = document.createElement('span');
    marker.textContent = '\u200b';
    mirror.appendChild(marker);
    var lineHeight = parseFloat(style.lineHeight);
    if (!lineHeight || !isFinite(lineHeight)) {
      lineHeight = (parseFloat(style.fontSize) || 13) * 1.65;
    }
    var lineTop = marker.offsetTop - input.scrollTop;
    return {
      left: marker.offsetLeft - input.scrollLeft,
      lineTop: lineTop,
      lineBottom: lineTop + lineHeight,
      lineHeight: lineHeight
    };
  }

  function positionSuggestPopup() {
    var input = $('sqlInput');
    var popup = $('suggestPopup');
    if (!input || !popup || !ac.open) return;
    var caret = measureSuggestCaret(input);
    var availableWidth = Math.max(120, input.clientWidth - 8);
    popup.style.minWidth = Math.min(220, availableWidth) + 'px';
    popup.style.maxWidth = Math.min(340, availableWidth) + 'px';
    var availableBelow = input.clientHeight - caret.lineBottom - 4;
    var availableAbove = caret.lineTop - 4;
    var maxHeight = Math.min(220, Math.max(60, Math.max(availableBelow, availableAbove)));
    popup.style.maxHeight = maxHeight + 'px';
    var width = popup.offsetWidth;
    var height = popup.offsetHeight;
    var top;
    if (availableBelow >= height || availableBelow >= availableAbove) {
      top = caret.lineBottom;
    } else {
      top = caret.lineTop - height;
    }
    top = Math.min(top, input.clientHeight - height - 4);
    top = Math.max(4, top);
    var left = Math.min(Math.max(caret.left, 4), Math.max(4, input.clientWidth - width - 4));
    popup.style.left = left + 'px';
    popup.style.top = top + 'px';
  }

  function renderSuggest() {
    var popup = $('suggestPopup');
    if (!popup) return;
    if (!ac.open || !ac.items.length) {
      closeSuggest();
      return;
    }
    var labels = { table: '表', column: '字段', keyword: '关键字', function: '函数', command: '命令', verb: '请求', path: '接口', index: '索引', dsl: 'DSL' };
    var current = ac.items[ac.active] || {};
    var formatBar = current.format
      ? '<div class="suggest-format">' + esc(current.format) + '</div>' : '';
    popup.innerHTML = formatBar + ac.items.map(function (item, index) {
      return '<div class="suggest-item' + (index === ac.active ? ' active' : '') + '" data-suggest="'
        + index + '" role="option" aria-selected="' + (index === ac.active ? 'true' : 'false') + '">'
        + '<span class="suggest-type">' + esc(labels[item.type] || item.type)
        + '</span><span class="suggest-name">' + esc(item.name) + '</span><span class="suggest-detail">'
        + esc(item.detail || '') + '</span></div>';
    }).join('');
    popup.classList.add('show');
    popup.scrollTop = 0;
    var active = popup.querySelector('.suggest-item.active');
    if (active) {
      if (active.offsetTop < popup.scrollTop) popup.scrollTop = active.offsetTop;
      else if (active.offsetTop + active.offsetHeight > popup.scrollTop + popup.clientHeight) {
        popup.scrollTop = active.offsetTop + active.offsetHeight - popup.clientHeight;
      }
    }
    positionSuggestPopup();
  }

  function acceptSuggest(index) {
    if (!ac.open || !ac.items[index]) return;
    var input = $('sqlInput');
    if (!input) return;
    var item = ac.items[index];
    var value = item.insert !== undefined ? String(item.insert) : String(item.name);
    var cursorBack = Number(item.cursorBack) || 0;
    input.value = input.value.slice(0, ac.start) + value + input.value.slice(ac.end);
    var pos = ac.start + value.length - cursorBack;
    closeSuggest();
    input.focus();
    input.setSelectionRange(pos, pos);
    updateEditorUi();
    scheduleSqlHighlight();
    saveCurrentSqlSoon();
  }

  function handleSuggestKey(event) {
    if (!ac.open) {
      if ((event.ctrlKey || event.metaKey) && event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        ac.forceOpen = true;
        scheduleSuggest();
        return true;
      }
      return false;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      ac.active = (ac.active + 1) % ac.items.length;
      renderSuggest();
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      ac.active = (ac.active - 1 + ac.items.length) % ac.items.length;
      renderSuggest();
      return true;
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !(event.key === 'Tab' && event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      acceptSuggest(ac.active);
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSuggest();
      return true;
    }
    if (event.key === 'Tab' && event.shiftKey) {
      closeSuggest();
      return false;
    }
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].indexOf(event.key) >= 0) {
      closeSuggest();
    }
    return false;
  }

  function handleSuggestClick(event) {
    var item = event.target.closest('[data-suggest]');
    if (!item) return;
    event.preventDefault();
    acceptSuggest(parseInt(item.getAttribute('data-suggest'), 10) || 0);
  }

  function scheduleSuggest() {
    var input = $('sqlInput');
    if (!input) return;
    if (input.selectionStart !== input.selectionEnd) {
      closeSuggest();
      return;
    }
    var cursor = input.selectionStart || 0;
    var before = input.value.slice(0, cursor);
    var forced = !!ac.forceOpen;
    ac.forceOpen = false;
    var activeConn = activeConnection();
    if (activeConn && activeConn.type === 'elasticsearch' && window.ESHints) {
      var es = ESHints.suggest(input.value, cursor, {
        indices: state.databases,
        defaultIndex: activeConn.database,
        forced: forced
      });
      if (!es.items.length) { closeSuggest(); return; }
      ac.items = es.items;
      ac.active = 0;
      ac.start = es.start;
      ac.end = es.end;
      ac.open = true;
      renderSuggest();
      return;
    }
    if (sqlCursorInsideLiteral(before)) {
      closeSuggest();
      return;
    }

    // Redis uses redis-cli style inline argument hints; the popup is only
    // shown on Ctrl/Cmd+Space as a command browser.
    if (activeConn && activeConn.type === 'redis' && window.RedisHints) {
      if (!forced) { closeSuggest(); return; }
      var cmdToken = before.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
      var cmdPrefix = cmdToken ? cmdToken[1] : '';
      var cmdItems = RedisHints.suggest(cmdPrefix);
      if (!cmdItems.length) { closeSuggest(); return; }
      ac.items = cmdItems.slice(0, 80);
      ac.active = 0;
      ac.start = cursor - cmdPrefix.length;
      ac.end = cursor;
      ac.open = true;
      renderSuggest();
      return;
    }

    var prefix = '';
    var start = cursor;
    var mode = 'general';
    var qualifier = '';
    var dotted = before.match(/`?([A-Za-z_][A-Za-z0-9_$-]*)`?\s*\.\s*`?([A-Za-z0-9_$-]*)$/);
    if (dotted) {
      qualifier = dotted[1];
      prefix = dotted[2] || '';
      start = cursor - prefix.length;
      mode = 'qualified';
    } else {
      var token = before.match(/([A-Za-z_][A-Za-z0-9_$]*)$/);
      if (token) {
        prefix = token[1];
        start = cursor - prefix.length;
      }
    }

    if (mode === 'general' && !prefix && !forced) {
      closeSuggest();
      return;
    }

    var statement = statementAtCursor(input.value, cursor);
    var referenceSql = statement ? statement.text : before;
    var refs = extractSqlReferences(referenceSql);
    var allTables = state.schema.tables || [];
    var prefixSql = before.slice(0, start);
    if (statement && statement.start <= start) {
      prefixSql = input.value.slice(statement.start, start);
    }
    var candidates = window.DBSqlHints ? window.DBSqlHints.suggest({
      prefix: prefix,
      mode: mode,
      qualifier: qualifier,
      prefixSql: prefixSql,
      fullSql: referenceSql,
      refs: refs,
      tables: allTables,
      functions: SQL_FUNCTIONS,
      keywords: SQL_KEYWORDS,
      quote: quoteSqlIdentifier,
      forced: forced
    }) : [];
    if (!candidates.length) {
      closeSuggest();
      return;
    }
    ac.items = candidates.slice(0, 80);
    ac.active = 0;
    ac.start = start;
    ac.end = cursor;
    ac.open = true;
    renderSuggest();
  }

  var themeOverride = false;   // 用户手动选过主题后，插件主题完全独立，不跟随宿主

  function updateThemeToggle() {
    var btn = $('btnThemeToggle');
    if (!btn) return;
    var dark = state.theme === 'dark';
    btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
    btn.title = dark ? '切换到亮色主题' : '切换到暗色主题';
  }

  // Recolor only this plugin window's title bar to match; never touch the host.
  function applyFrameTheme(scheme) {
    try {
      if (window.xtool && xtool.theme && typeof xtool.theme.setWindowFrameDark === 'function') {
        var pending = xtool.theme.setWindowFrameDark(scheme === 'dark');
        if (pending && typeof pending.catch === 'function') pending.catch(function () {});
      }
    } catch (e) { /* 旧版运行时忽略 */ }
  }

  function setThemeScheme(scheme, persist) {
    state.theme = scheme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', state.theme);
    updateThemeToggle();
    applyFrameTheme(state.theme);
    if (window.DBSqlHighlight && typeof window.DBSqlHighlight.invalidate === 'function') {
      window.DBSqlHighlight.invalidate();
    }
    if (window.DBErDiagram && state.erOpen) DBErDiagram.refreshTheme();
    if (persist) {
      themeOverride = true;
      persistKey(STORE.themeScheme, state.theme);
    }
  }

  async function applyThemeFromHost() {
    // 用户手动选过主题则优先用本地设置，否则跟随宿主并监听宿主变化
    try {
      var saved = (await readAllStorage())[STORE.themeScheme];
      if (saved === 'dark' || saved === 'light') {
        themeOverride = true;
        setThemeScheme(saved, false);
        return;
      }
    } catch (e) { /* storage is optional */ }
    updateThemeToggle();
    if (!window.xtool || !xtool.theme) return;
    try {
      if (typeof xtool.theme.setInherited === 'function') {
        await xtool.theme.setInherited(false);
      }
      var theme = await xtool.theme.get();
      applyTheme(theme);
      if (typeof xtool.theme.onChanged === 'function') {
        xtool.theme.onChanged(function (value) { if (!themeOverride) applyTheme(value); });
      }
    } catch (e) { /* theme is optional */ }
  }
  function applyTheme(theme) {
    var dark = !!(theme && (theme.scheme === 'dark' || theme.dark === true));
    setThemeScheme(dark ? 'dark' : 'light', false);
  }

  function waitXtoolReady() {
    return new Promise(function (resolve) {
      if (window.xtool && typeof xtool.on === 'function') {
        var done = false;
        var finish = function () { if (!done) { done = true; resolve(); } };
        xtool.on('ready', finish);
        window.addEventListener('xtoolready', finish, { once: true });
        setTimeout(finish, 2500);
      } else {
        window.addEventListener('xtoolready', function () { resolve(); }, { once: true });
        setTimeout(resolve, 2500);
      }
    });
  }

  async function boot() {
    bindEvents();
    $('suggestPopup').addEventListener('mousedown', handleSuggestClick);
    document.title = 'DB Query v' + VERSION;
    var statusRight = $('statusRight');
    if (statusRight) statusRight.textContent = 'v' + VERSION;
    try { await waitXtoolReady(); } catch (e) { /* ignore */ }
    await applyThemeFromHost();
    await loadState();
    renderAll();
    initSqlTabs();
    if (state.activeId) {
      await activateConnection(state.activeId, { initial: true });
    } else {
      renderResults();
      setTimeout(function () { if (!state.connections.length) openConnectionManager(null); }, 250);
    }
    try {
      await initMcp();
    } catch (e) {
      console.error('[dbq] MCP init error', e);
      setMcpStatus('MCP: 注册失败', 'err');
    }
  }

  window.DBApp = {
    state: state,
    runMcpQuery: runMcpQuery,
    listConnectionsForMcp: listConnectionsForMcp,
    listTabsForMcp: listTabsForMcp,
    focusTabForMcp: focusTabForMcp,
    configureWebsite: configureWebsite,
    getWebsiteConfig: getWebsiteConfig,
    setMcpStatus: setMcpStatus,
    maskFields: maskFields,
    toast: toast
  };

  boot().catch(function (e) {
    console.error('[dbq] boot error', e);
    toast('初始化失败：' + (e && e.message ? e.message : e), 'err');
  });
})();
