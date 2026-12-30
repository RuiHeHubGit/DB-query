/* Elasticsearch REST client for the Dev Tools style editor.
 *
 * Editor syntax (one or more requests, separated by blank lines or a line that
 * starts with an HTTP verb):
 *
 *   GET /_cat/indices?format=json
 *
 *   GET /my-index/_search
 *   {"query":{"match_all":{}},"size":10}
 *
 * Requests are sent through xtool.http.request (C++ layer, no CORS). The
 * connection supplies host/port/scheme/pathPrefix/auth/insecure.
 */
(function (global) {
  'use strict';

  var VERBS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'];
  var VERB_RE = /^(GET|POST|PUT|DELETE|PATCH|HEAD)\s+(\S+)(?:\s+(.*))?$/i;

  function isVerbLine(line) {
    return VERB_RE.test(String(line || '').trim());
  }

  // Split editor text into requests. A new request begins at a line that looks
  // like "VERB /path". Lines before the first verb (comments) are skipped.
  function splitRequests(text) {
    var lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    var out = [];
    var current = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var m = String(line).trim().match(VERB_RE);
      if (m) {
        if (current) out.push(current);
        current = {
          method: m[1].toUpperCase(),
          path: m[2],
          inline: m[3] || '',
          bodyLines: [],
          startLine: i + 1
        };
      } else if (current) {
        current.bodyLines.push(line);
      }
      // lines before first verb are ignored (comments/blank)
    }
    if (current) out.push(current);
    // Finalize: combine inline remainder + body lines as JSON body.
    out.forEach(function (req) {
      var body = req.inline || '';
      var rest = req.bodyLines.join('\n').trim();
      if (rest) body = body ? body + '\n' + rest : rest;
      req.body = body;
      req.text = req.method + ' ' + req.path + (body ? '\n' + body : '');
      delete req.inline;
      delete req.bodyLines;
    });
    return out;
  }

  // Pretty-print a Dev Tools script: keep "METHOD /path" verbatim and indent
  // each JSON body with 2 spaces. Bodies that are not valid JSON (e.g. contain
  // comments) are left untouched so no user input is lost.
  function formatQuery(text) {
    var src = String(text || '');
    var lines = src.replace(/\r\n?/g, '\n').split('\n');
    var firstVerb = -1;
    for (var i = 0; i < lines.length; i++) {
      if (isVerbLine(lines[i])) { firstVerb = i; break; }
    }
    var prefix = firstVerb > 0 ? lines.slice(0, firstVerb).join('\n').replace(/\s+$/, '') : '';
    var requests = splitRequests(src);
    if (!requests.length) return src;
    var blocks = requests.map(function (req) {
      var head = req.method + ' ' + req.path;
      var body = String(req.body || '').trim();
      if (!body) return head;
      var formatted = body;
      try {
        formatted = JSON.stringify(JSON.parse(body), null, 2);
      } catch (e) { /* keep original body */ }
      return head + '\n' + formatted;
    });
    var out = blocks.join('\n\n');
    return prefix ? prefix + '\n\n' + out : out;
  }

  function baseUrl(conn) {
    var scheme = conn.scheme === 'https' ? 'https' : 'http';
    var host = String(conn.host || 'localhost').trim();
    var port = Number(conn.port) || 9200;
    var prefix = String(conn.pathPrefix || '').trim().replace(/\/+$/, '');
    if (prefix && prefix.charAt(0) !== '/') prefix = '/' + prefix;
    return scheme + '://' + host + ':' + port + prefix;
  }

  function authHeaders(conn) {
    var headers = { 'Accept': 'application/json' };
    if (conn.username) {
      var token = btoa(unescape(encodeURIComponent(conn.username + ':' + (conn.password || ''))));
      headers['Authorization'] = 'Basic ' + token;
    }
    return headers;
  }

  function invokeHttp(options) {
    if (window.xtool && xtool.http && typeof xtool.http.request === 'function') {
      return xtool.http.request(options);
    }
    if (window.xtool && typeof xtool.invoke === 'function') {
      return xtool.invoke('http.request', options);
    }
    return Promise.reject(new Error('当前宿主不支持 http.request，请升级 xtool Web Runtime 到 1.0.13+。'));
  }

  // Send one parsed request; resolves with {status, body, json, headers}.
  function sendRequest(conn, req) {
    var url = baseUrl(conn) + (req.path.charAt(0) === '/' ? '' : '/') + req.path;
    var headers = authHeaders(conn);
    var body = req.body || '';
    if (body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    // Kibana Console accepts "GET /_search { ... }" but sends POST when a
    // body is present, since GET bodies are not reliably supported by HTTP
    // stacks. Keep the verb shown in the editor/result label; only change the
    // method on the wire.
    var sendMethod = (req.method === 'GET' && String(body).trim()) ? 'POST' : req.method;
    var options = {
      url: url,
      method: sendMethod,
      headers: headers,
      body: body,
      timeout: 60000,
      insecure: !!conn.insecure,
      rawResponse: true
    };
    return invokeHttp(options).then(function (res) {
      return {
        status: res.status || 0,
        body: res.body || '',
        json: res.json,
        headers: res.headers || {},
        method: req.method,
        path: req.path
      };
    });
  }

  // Flatten a JSON value into a result set {columns, rows} for the grid.
  function jsonToResultSet(json, meta) {
    if (json === undefined || json === null) {
      return { columns: ['status', 'response'], rows: [[String(meta.status || 0), String(meta.body || '')]] };
    }
    // ES _search: hits.hits[]._source
    if (json && json.hits && Array.isArray(json.hits.hits)) {
      var hits = json.hits.hits.map(function (h) {
        var row = Object.assign({}, h._source || {});
        if (h._id !== undefined) row._id = h._id;
        if (h._score !== undefined) row._score = h._score;
        if (h._index !== undefined) row._index = h._index;
        return row;
      });
      return rowsToSet(hits);
    }
    // _cat APIs and arrays of objects
    if (Array.isArray(json)) {
      if (json.length && json.every(function (x) { return x === null || typeof x !== 'object'; })) {
        return { columns: ['value'], rows: json.map(function (x) { return [x]; }) };
      }
      return rowsToSet(json);
    }
    // Single object: flatten one row (skip nested objects/arrays -> JSON string)
    if (typeof json === 'object') {
      var columns = Object.keys(json);
      var values = columns.map(function (k) {
        var v = json[k];
        return (v && typeof v === 'object') ? JSON.stringify(v) : v;
      });
      return { columns: columns, rows: [values] };
    }
    return { columns: ['value'], rows: [[json]] };
  }

  function rowsToSet(rows) {
    var columns = [];
    var seen = {};
    rows.forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      Object.keys(row).forEach(function (k) {
        if (!seen[k]) { seen[k] = true; columns.push(k); }
      });
    });
    var grid = rows.map(function (row) {
      if (row === null || typeof row !== 'object') return [row];
      return columns.map(function (k) {
        var v = row[k];
        return (v && typeof v === 'object') ? JSON.stringify(v) : v;
      });
    });
    return { columns: columns, rows: grid };
  }

  // Execute all requests in the editor; resolves with a normalized query result.
  function query(conn, text) {
    var reqs = splitRequests(text);
    if (!reqs.length) {
      return Promise.reject(new Error('没有可执行的请求，请输入例如：GET /_cat/indices?format=json'));
    }
    var tasks = reqs.map(function (req) {
      return sendRequest(conn, req).then(function (res) {
        var set = jsonToResultSet(res.json, res);
        return {
          columns: set.columns,
          rows: set.rows,
          meta: res,
          json: res.json !== undefined ? res.json : null,
          label: req.method + ' ' + req.path + ' → ' + res.status
        };
      });
    });
    return Promise.all(tasks).then(function (sets) {
      var messages = [];
      sets.forEach(function (s) {
        var m = s.meta;
        var statusText = m.status >= 400 ? '错误' : '成功';
        messages.push('[' + statusText + ' ' + m.status + '] ' + s.label + '\n' + pretty(m.body));
      });
      return {
        resultSets: sets.map(function (s) {
          return { columns: s.columns, rows: s.rows, label: s.label };
        }),
        message: messages.join('\n\n'),
        warnings: ''
      };
    });
  }

  function pretty(body) {
    if (!body) return '';
    try {
      var obj = JSON.parse(body);
      return JSON.stringify(obj, null, 2);
    } catch (e) {
      return String(body);
    }
  }

  // Simple probe: GET / returns cluster info.
  function probe(conn) {
    return sendRequest(conn, { method: 'GET', path: '/', body: '' }).then(function (res) {
      if (res.status >= 400) throw new Error('HTTP ' + res.status + ': ' + pretty(res.body).slice(0, 300));
      var json = res.json || (function () { try { return JSON.parse(res.body); } catch (e) { return null; } })();
      var name = json && json.cluster_name ? json.cluster_name : '';
      var version = json && json.version && json.version.number ? json.version.number : '';
      return {
        ok: true,
        message: '连接成功' + (name ? ' · ' + name : '') + (version ? ' · ES ' + version : '')
      };
    });
  }

  // List indices via _cat/indices?format=json (h=index).
  function databases(conn) {
    return sendRequest(conn, { method: 'GET', path: '/_cat/indices?format=json&h=index', body: '' })
      .then(function (res) {
        var json = res.json;
        if (!json && res.body) { try { json = JSON.parse(res.body); } catch (e) { json = null; } }
        if (!Array.isArray(json)) return [];
        return json.map(function (row) {
          if (typeof row === 'string') return row;
          return row.index || '';
        }).filter(Boolean).sort();
      }).catch(function () { return []; });
  }

  // Load index mappings as tables/columns for the schema tree.
  // An empty database loads every index via GET /_mapping so the tree can show
  // fields for all indices, not just the active one.
  function loadSchema(conn, database) {
    var index = String(database || '').trim();
    var path = index ? '/' + encodeURIComponent(index) + '/_mapping' : '/_mapping';
    return sendRequest(conn, { method: 'GET', path: path, body: '' })
      .then(function (res) {
        var json = res.json;
        if (!json && res.body) { try { json = JSON.parse(res.body); } catch (e) { json = null; } }
        var tables = [];
        if (!json || typeof json !== 'object' || json.error) return { tables: tables, routines: [] };
        Object.keys(json).forEach(function (idxName) {
          if (idxName.charAt(0) === '_') return;
          var idxBody = json[idxName] || {};
          var mappings = idxBody.mappings || idxBody || {};
          var props = mappings.properties || {};
          var t = {
            name: idxName, type: 'index', comment: 'index',
            columns: [], indexes: [], foreignKeys: [], triggers: []
          };
          function walk(prefix, properties) {
            Object.keys(properties || {}).forEach(function (field) {
              var def = properties[field] || {};
              var full = prefix ? prefix + '.' + field : field;
              var type = def.type || (def.properties ? 'object' : 'dynamic');
              t.columns.push({ name: full, type: type, comment: '' });
              if (def.properties) walk(full, def.properties);
            });
          }
          walk('', props);
          tables.push(t);
        });
        return { tables: tables, routines: [] };
      })
      .catch(function () { return { tables: [], routines: [] }; });
  }

  function openTableText(index) {
    return 'GET /' + index + '/_search\n{\n  "query": { "match_all": {} },\n  "size": 100\n}';
  }

  global.ESClient = {
    VERBS: VERBS,
    splitRequests: splitRequests,
    formatQuery: formatQuery,
    isVerbLine: isVerbLine,
    baseUrl: baseUrl,
    query: query,
    probe: probe,
    databases: databases,
    loadSchema: loadSchema,
    openTableText: openTableText,
    jsonToResultSet: jsonToResultSet
  };
})(window);
