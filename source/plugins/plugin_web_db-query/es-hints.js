/* Elasticsearch Dev Tools style hints for the DB Query editor.
 *
 * Two layers:
 *   1. inline ghost text after the caret (dimmed, never part of the textarea)
 *   2. Ctrl/Cmd+Space completion popup for verbs, REST paths, indices and DSL
 *
 * Everything is scoped to an Elasticsearch connection by app.js.
 */
(function (global) {
  'use strict';

  var VERBS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD'];
  var VERB_RE = /^(GET|POST|PUT|DELETE|PATCH|HEAD)\b/i;

  // order matters: preferred completion / ghost comes first for each method
  var ENDPOINTS = [
    { m: 'GET', p: '/_cat/indices?format=json', d: '列出全部索引（结果表格化）', body: '' },
    { m: 'GET', p: '/{index}/_search', d: '搜索索引（match_all）', body: '{\n  "query": { "match_all": {} },\n  "size": 10\n}' },
    { m: 'GET', p: '/{index}/_mapping', d: '查看索引映射', body: '' },
    { m: 'GET', p: '/{index}/_count', d: '统计文档数量', body: '' },
    { m: 'GET', p: '/{index}/_doc/{id}', d: '按 ID 读取文档', body: '' },
    { m: 'GET', p: '/_cluster/health', d: '集群健康状态', body: '' },
    { m: 'GET', p: '/_cat/nodes?format=json', d: '查看节点', body: '' },
    { m: 'GET', p: '/_cat/shards?format=json', d: '查看分片', body: '' },
    { m: 'GET', p: '/', d: '集群基本信息', body: '' },
    { m: 'POST', p: '/{index}/_search', d: 'DSL 搜索', body: '{\n  "query": { "match_all": {} },\n  "size": 10\n}' },
    { m: 'POST', p: '/{index}/_doc', d: '新增文档（自动生成 ID）', body: '{\n  "title": "示例文档"\n}' },
    { m: 'POST', p: '/{index}/_refresh', d: '刷新索引使写入可见', body: '' },
    { m: 'POST', p: '/{index}/_bulk', d: '批量写入（NDJSON）', body: '{"index":{"_index":"my-index"}}\n{"title":"示例"}' },
    { m: 'PUT', p: '/{index}', d: '创建索引', body: '{\n  "mappings": {\n    "properties": {\n      "title": { "type": "text" }\n    }\n  }\n}' },
    { m: 'PUT', p: '/{index}/_doc/{id}', d: '写入指定 ID 文档', body: '{\n  "title": "示例文档"\n}' },
    { m: 'DELETE', p: '/{index}/_doc/{id}', d: '删除文档', body: '' },
    { m: 'DELETE', p: '/{index}', d: '删除索引', body: '' },
    { m: 'PATCH', p: '/{index}/_update/{id}', d: '更新文档', body: '{\n  "doc": { "title": "新标题" }\n}' }
  ];

  var DSL_ITEMS = [
    { name: 'query', insert: '"query": ', detail: '查询条件', type: 'dsl' },
    { name: 'match_all', insert: '"match_all": {}', detail: '匹配全部文档', type: 'dsl' },
    { name: 'match', insert: '"match": { "field": "value" }', detail: '全文匹配', type: 'dsl' },
    { name: 'term', insert: '"term": { "field": "value" }', detail: '精确匹配', type: 'dsl' },
    { name: 'terms', insert: '"terms": { "field": ["value"] }', detail: '多值精确匹配', type: 'dsl' },
    { name: 'range', insert: '"range": { "field": { "gte": 0, "lte": 100 } }', detail: '范围查询', type: 'dsl' },
    { name: 'bool', insert: '"bool": { "must": [], "filter": [] }', detail: '组合查询', type: 'dsl' },
    { name: 'must', insert: '"must": []', detail: 'AND 条件', type: 'dsl' },
    { name: 'filter', insert: '"filter": []', detail: '过滤（不评分）', type: 'dsl' },
    { name: 'should', insert: '"should": []', detail: 'OR 条件', type: 'dsl' },
    { name: 'aggs', insert: '"aggs": { "name": { "terms": { "field": "keyword" } } }', detail: '聚合', type: 'dsl' },
    { name: 'sort', insert: '"sort": [{ "field": "asc" }]', detail: '排序', type: 'dsl' },
    { name: '_source', insert: '"_source": ["field"]', detail: '返回字段', type: 'dsl' },
    { name: 'size', insert: '"size": 10', detail: '返回条数', type: 'dsl' },
    { name: 'from', insert: '"from": 0', detail: '分页偏移', type: 'dsl' },
    { name: 'highlight', insert: '"highlight": { "fields": { "title": {} } }', detail: '高亮', type: 'dsl' }
  ];

  var SEARCH_TEMPLATE = '{\n  "query": { "match_all": {} },\n  "size": 10\n}';

  function compactBody(body) {
    if (!body) return '';
    return String(body).replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
  }

  function escapeRegExp(ch) {
    return /[.*+?^${}()|[\]\\]/.test(ch) ? '\\' + ch : ch;
  }

  // Fill {index} / {id} placeholders with real values to build concrete paths.
  function concretePaths(endpoint, options) {
    var opts = options || {};
    var indices = (opts.indices || []).filter(Boolean).slice(0, 40);
    if (!indices.length) indices = [opts.defaultIndex || 'my-index'];
    var idValues = [opts.defaultId || '1'];
    var tpl = endpoint.p;
    var names = [];
    for (var i = 0; i < tpl.length; i++) {
      if (tpl.charAt(i) === '{') {
        var end = tpl.indexOf('}', i);
        if (end > i) { names.push(tpl.slice(i + 1, end)); i = end; }
      }
    }
    var paths = [tpl];
    names.forEach(function (name) {
      var values = name === 'id' ? idValues : indices;
      var next = [];
      paths.forEach(function (path) {
        values.forEach(function (v) {
          next.push(path.replace('{' + name + '}', String(v)));
        });
      });
      paths = next.slice(0, 80);
    });
    return paths;
  }

  // Find a REST template for the typed path. Returns a ghost suffix and meta.
  function matchEndpoint(method, typedPath, options) {
    var path = String(typedPath || '');
    var list = ENDPOINTS.filter(function (ep) { return ep.m === method; });
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var ep = list[i];
      var candidates = concretePaths(ep, options);
      for (var j = 0; j < candidates.length; j++) {
        var candidate = candidates[j];
        if (candidate.indexOf(path) !== 0) continue;
        if (path === '/' && candidate === '/' && ep.p === '/') continue;
        var suffix = candidate.slice(path.length);
        var score = (candidate === path ? 0 : 1) + (ep.p.indexOf('{') < 0 ? 0 : 2) + j * 0.001;
        if (!best || score < best.score) {
          best = { endpoint: ep, suffix: suffix, score: score, candidate: candidate };
        }
        break;
      }
    }
    if (!best) return null;
    var bodyGhost = '';
    if (best.endpoint.body && !best.suffix) bodyGhost = '\n' + compactBody(best.endpoint.body);
    return {
      endpoint: best.endpoint,
      candidate: best.candidate,
      text: best.suffix + bodyGhost
    };
  }

  function lineBefore(text, cursor) {
    var before = String(text || '').slice(0, cursor);
    return before.slice(before.lastIndexOf('\n') + 1);
  }

  function isBodyLine(line) {
    var t = String(line || '').trim();
    return !!(t && t.charAt(0) !== '/' && !VERB_RE.test(t));
  }

  // Dimmed text painted after the caret. Never mutates the textarea value.
  function hintAt(text, cursor, options) {
    var line = lineBefore(text, cursor);
    var trimmed = line.trim();
    if (!trimmed || trimmed.charAt(0) === '/') return null;
    var m = trimmed.match(VERB_RE);
    if (!m) {
      // inside a JSON body: offer the shortest common skeleton on an empty line
      if (!trimmed && isBodyLine(lineBefore(text, cursor - 1))) return null;
      return null;
    }
    var method = m[1].toUpperCase();
    var rest = line.slice(line.toUpperCase().indexOf(method) + method.length);
    if (/\S\s+\S/.test(rest.trim())) return null; // body already started on this line
    var typedPath = rest.trim();
    var match = matchEndpoint(method, typedPath, options);
    if (!match || !match.text) return null;
    var ghost = match.text;
    if (!typedPath && !/\s/.test(rest)) ghost = ' ' + ghost;
    return {
      text: ghost,
      at: cursor,
      method: method,
      endpoint: match.endpoint,
      candidate: match.candidate,
      usage: method + ' ' + match.endpoint.p,
      description: match.endpoint.d
    };
  }

  // Completion source. Returns { items, start, end }.
  function suggest(text, cursor, options) {
    var before = String(text || '').slice(0, cursor);
    var line = lineBefore(text, cursor);
    var leading = (line.match(/^\s*/) || [''])[0];
    var body = line.slice(leading.length);
    var opts = options || {};
    var forced = !!opts.forced;
    var items = [];
    var start = cursor;
    var end = cursor;
    var prefix;
    var i;

    if (isBodyLine(line)) {
      var tokenMatch = before.match(/"?([A-Za-z_][A-Za-z0-9_]*)"?$/);
      prefix = tokenMatch ? tokenMatch[1] : '';
      start = cursor - prefix.length - (tokenMatch && tokenMatch[0].charAt(0) === '"' ? 1 : 0);
      if (start < cursor && line.charAt(start - leading.length - 1) === '"') start--;
      if (!forced && !prefix) return { items: [], start: cursor, end: end };
      var lower = prefix.toLowerCase();
      items = DSL_ITEMS.filter(function (x) { return !lower || x.name.toLowerCase().indexOf(lower) === 0; })
        .map(function (x) {
          return {
            name: x.name, type: 'dsl', detail: x.detail, insert: x.insert,
            format: x.insert + '  —  ' + x.detail
          };
        });
      if (!items.length && !forced) items = [];
      else if (forced && !prefix) items = DSL_ITEMS.map(function (x) {
        return { name: x.name, type: 'dsl', detail: x.detail, insert: x.insert, format: x.insert + '  —  ' + x.detail };
      });
      return { items: items.slice(0, 80), start: Math.max(leading.length, start), end: end };
    }

    var verbMatch = body.match(VERB_RE);
    if (verbMatch && !/\s/.test(body.slice(verbMatch[1].length))) {
      // typing the HTTP verb itself: GET / POST / PUT ...
      prefix = verbMatch[1];
      items = VERBS.filter(function (v) { return v.indexOf(prefix.toUpperCase()) === 0; })
        .map(function (v) {
          return {
            name: v, type: 'verb', detail: v === 'GET' || v === 'HEAD' ? '读取' : '写入 / 修改',
            insert: v + ' /', format: v + ' /path  —  Elasticsearch REST 请求'
          };
        });
      return { items: items, start: cursor - prefix.length, end: end };
    }

    var method = verbMatch ? verbMatch[1].toUpperCase() : 'GET';
    var afterVerb = verbMatch ? body.slice(verbMatch[1].length) : body;
    var pathToken = (afterVerb.trim().match(/^(\S*)/) || [''])[1] || '';
    prefix = pathToken;
    if (!forced && !prefix && !verbMatch) return { items: [], start: cursor, end: end };
    start = cursor - prefix.length;
    if (start < cursor && before.charAt(start - 1) === '/') start--;

    var list = ENDPOINTS.filter(function (ep) { return ep.m === method; });
    var indices = (opts.indices || []).filter(Boolean).slice(0, 40);
    items = [];
    var seen = {};
    list.forEach(function (ep) {
      concretePaths(ep, opts).forEach(function (path) {
        if (path.indexOf(prefix) !== 0 || seen[path]) return;
        seen[path] = true;
        items.push({
          name: path, type: 'path', detail: ep.d,
          insert: path + (ep.body ? '\n' + ep.body : ''),
          format: ep.m + ' ' + ep.p + '  —  ' + ep.d
        });
      });
    });
    if (prefix.charAt(0) === '/' && indices.length) {
      indices.forEach(function (idx) {
        if (idx.indexOf(prefix.replace(/^\//, '')) !== 0 || seen[idx]) return;
        seen[idx] = true;
        items.push({
          name: idx, type: 'index', detail: '索引', insert: '/' + idx + '/_search\n' + SEARCH_TEMPLATE,
          format: 'GET /' + idx + '/_search  —  搜索该索引'
        });
      });
    }
    if (!items.length && !forced) return { items: [], start: start, end: end };
    if (!items.length) {
      items = VERBS.map(function (v) {
        return { name: v + ' /', type: 'verb', detail: 'REST 请求', insert: v + ' /', format: v + ' /path' };
      });
    }
    return { items: items.slice(0, 80), start: Math.max(leading.length, start), end: end };
  }

  global.ESHints = {
    VERBS: VERBS,
    ENDPOINTS: ENDPOINTS,
    DSL_ITEMS: DSL_ITEMS,
    hintAt: hintAt,
    suggest: suggest,
    matchEndpoint: matchEndpoint,
    concretePaths: concretePaths
  };
})(window);
