/* Database driver adapters: SQLite / PostgreSQL / Redis / MongoDB on top of the host bridges. */
(function () {
  'use strict';

  var TYPES = {
    mysql: { label: 'MySQL / MariaDB', short: 'MySQL', port: 3306, syntax: 'sql', user: true, db: '默认数据库' },
    postgres: { label: 'PostgreSQL', short: 'PostgreSQL', port: 5432, syntax: 'sql', user: true, db: '默认数据库' },
    sqlite: { label: 'SQLite', short: 'SQLite', port: 0, syntax: 'sql', user: false, db: '数据库文件', file: true },
    redis: { label: 'Redis', short: 'Redis', port: 6379, syntax: 'command', user: false, db: 'DB 序号' },
    mongo: { label: 'MongoDB', short: 'MongoDB', port: 27017, syntax: 'js', user: true, db: '默认数据库' },
    elasticsearch: { label: 'Elasticsearch', short: 'Elasticsearch', port: 9200, syntax: 'http', user: true, db: '默认索引' },
    website: { label: '管理网站接口', short: '网站接口', port: 0, syntax: 'sql', user: false, db: '' }
  };

  function meta(type) { return TYPES[type] || TYPES.mysql; }

  function invoke(method, params) {
    if (window.xtool && typeof xtool.invoke === 'function') {
      return xtool.invoke(method, params).catch(function (e) {
        if (e && e.code === 'METHOD_NOT_FOUND') {
          throw new Error('当前宿主缺少 ' + method + ' 桥接，请更新 xtool Web Runtime 到 1.0.10+。');
        }
        throw e;
      });
    }
    return Promise.reject(new Error('当前宿主不支持数据库直连，请更新 xtool Web Runtime。'));
  }

  function base(conn, database) {
    return {
      host: conn.host,
      port: Number(conn.port) || meta(conn.type).port,
      username: conn.username || '',
      password: conn.password || '',
      database: database || conn.database || '',
      timeoutMs: 120000
    };
  }

  function query(conn, text, database) {
    var opts = base(conn, database);
    if (conn.type === 'sqlite') {
      return sqliteQuery(conn, text);
    }
    if (conn.type === 'postgres') {
      opts.sql = text;
      return invoke('postgres.query', opts);
    }
    if (conn.type === 'redis') {
      opts.command = text;
      opts.timeoutMs = 30000;
      return invoke('redis.command', opts);
    }
    if (conn.type === 'mongo') {
      opts.command = text;
      opts.authSource = conn.authSource || '';
      return invoke('mongo.command', opts);
    }
    if (conn.type === 'elasticsearch') {
      if (!window.ESClient) return Promise.reject(new Error('ES 客户端未加载'));
      return ESClient.query(conn, text);
    }
    return Promise.reject(new Error('不支持的连接类型：' + conn.type));
  }

  // SQLite files live on disk: the host bridge checks the plugin filesystem
  // scope policy. When the path is not granted yet, ask the user once through
  // fs.requestAccess (native consent dialog) and retry the same query.
  function sqliteQuery(conn, text, retried) {
    var path = String(conn.file || conn.database || '');
    var opts = {
      path: path,
      sql: text,
      readOnly: !!conn.readOnly,
      timeoutMs: 120000
    };
    return invoke('sqlite.query', opts).catch(function (e) {
      var canAsk = !retried && e && e.code === 'FS_OUT_OF_SCOPE'
        && window.xtool && xtool.fs && typeof xtool.fs.requestAccess === 'function' && path;
      if (!canAsk) throw e;
      return xtool.fs.requestAccess({ path: path, mode: conn.readOnly ? 'r' : 'rw' }).then(function () {
        return sqliteQuery(conn, text, true);
      });
    });
  }

  function probe(conn, database) {
    if (conn.type === 'sqlite') return sqliteQuery(conn, 'SELECT sqlite_version() AS version');
    if (conn.type === 'elasticsearch') {
      if (!window.ESClient) return Promise.reject(new Error('ES 客户端未加载'));
      return ESClient.probe(conn).then(function (r) {
        return { success: r.ok !== false, message: r.message || '' };
      });
    }
    var text = conn.type === 'postgres' ? 'SELECT version() AS version'
      : conn.type === 'redis' ? 'PING'
        : 'db.runCommand({ping:1})';
    return query(conn, text, database);
  }

  function quoteIdent(type, name) {
    var v = String(name || '').replace(/[`"\[\]]/g, '');
    return (type === 'postgres' || type === 'sqlite') ? '"' + v + '"' : '`' + v + '`';
  }

  // Quote a Redis key for the command line when it contains whitespace/quotes.
  function redisKeyToken(name) {
    var s = String(name === null || name === undefined ? '' : name);
    if (!s) return '""';
    if (!/[\s"']/.test(s)) return s;
    if (s.indexOf('"') < 0) return '"' + s + '"';
    if (s.indexOf("'") < 0) return "'" + s + "'";
    return s;
  }

  function redisReadCommand(name, keyType) {
    var key = redisKeyToken(name);
    var t = String(keyType || '').toLowerCase();
    if (t === 'hash') return 'HGETALL ' + key;
    if (t === 'list') return 'LRANGE ' + key + ' 0 99';
    if (t === 'set') return 'SMEMBERS ' + key;
    if (t === 'zset') return 'ZRANGE ' + key + ' 0 99 WITHSCORES';
    if (t === 'stream') return 'XRANGE ' + key + ' - + COUNT 100';
    if (t === 'none') return 'TYPE ' + key;
    return 'GET ' + key;
  }

  function openTableText(type, name, keyType, limit) {
    var n = parseInt(limit, 10);
    if (!(n > 0)) n = 100;
    if (type === 'mongo') return 'db.' + name + '.find().limit(' + n + ').toArray()';
    if (type === 'redis') return redisReadCommand(name, keyType);
    if (type === 'elasticsearch') {
      return window.ESClient ? ESClient.openTableText(name) : 'GET /' + name + '/_search';
    }
    // 关系型库不写 LIMIT：由前端自动按每页行数分页并统计总行数，可一直翻页浏览全部行
    return 'SELECT * FROM ' + quoteIdent(type, name) + ';';
  }

  function cell(set, row, col, index) {
    if (!set || !Array.isArray(set.rows)) return '';
    var r = set.rows[row] || [];
    if (Array.isArray(r)) return r[index] === undefined || r[index] === null ? '' : String(r[index]);
    var cols = set.columns || [];
    var value = r[col] !== undefined ? r[col] : r[cols[index]];
    return value === undefined || value === null ? '' : String(value);
  }

  function firstSet(res) {
    return res && Array.isArray(res.resultSets) && res.resultSets[0] ? res.resultSets[0] : { columns: [], rows: [] };
  }

  function table(name) {
    return { name: name, comment: '', columns: [], indexes: [], foreignKeys: [], triggers: [] };
  }

  async function loadPostgresSchema(conn, database) {
    var opts = base(conn, database);
    var tablesSql = "SELECT table_name, table_type FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name";
    var colsSql = "SELECT table_name, column_name, data_type, is_nullable, column_default, ordinal_position FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position";
    var idxSql = "SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname";
    var routinesSql = "SELECT routine_name, routine_type, data_type FROM information_schema.routines WHERE routine_schema = 'public' ORDER BY routine_name";
    var pkSql = "SELECT tc.table_name, kcu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.constraint_schema = kcu.constraint_schema WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public'";
    var fkSql = "SELECT con.conname AS constraint_name, src.relname AS table_name, src_att.attname AS column_name, tgt.relname AS referenced_table_name, tgt_att.attname AS referenced_column_name, k.ord AS ordinal_position FROM pg_constraint con JOIN pg_class src ON src.oid = con.conrelid JOIN pg_class tgt ON tgt.oid = con.confrelid JOIN pg_namespace ns ON ns.oid = con.connamespace JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(src_attnum, tgt_attnum, ord) ON true JOIN pg_attribute src_att ON src_att.attrelid = src.oid AND src_att.attnum = k.src_attnum JOIN pg_attribute tgt_att ON tgt_att.attrelid = tgt.oid AND tgt_att.attnum = k.tgt_attnum WHERE con.contype = 'f' AND ns.nspname = 'public' ORDER BY src.relname, con.conname, k.ord";
    var results = await Promise.all([
      invoke('postgres.query', Object.assign({}, opts, { sql: tablesSql })).catch(function () { return null; }),
      invoke('postgres.query', Object.assign({}, opts, { sql: colsSql })).catch(function () { return null; }),
      invoke('postgres.query', Object.assign({}, opts, { sql: idxSql })).catch(function () { return null; }),
      invoke('postgres.query', Object.assign({}, opts, { sql: routinesSql })).catch(function () { return null; }),
      invoke('postgres.query', Object.assign({}, opts, { sql: pkSql })).catch(function () { return null; }),
      invoke('postgres.query', Object.assign({}, opts, { sql: fkSql })).catch(function () { return null; })
    ]);
    var map = {}, ordered = [];
    function ensure(name) {
      if (!map[name]) { map[name] = table(name); ordered.push(map[name]); }
      return map[name];
    }
    var ts = firstSet(results[0]);
    for (var i = 0; i < (ts.rows || []).length; i++) {
      var name = cell(ts, i, 'table_name', 0);
      if (name) ensure(name).comment = cell(ts, i, 'table_type', 1);
    }
    var cs = firstSet(results[1]);
    for (var j = 0; j < (cs.rows || []).length; j++) {
      var tn = cell(cs, j, 'table_name', 0);
      if (!tn) continue;
      ensure(tn).columns.push({
        name: cell(cs, j, 'column_name', 1),
        type: cell(cs, j, 'data_type', 2),
        comment: '',
        nullable: cell(cs, j, 'is_nullable', 3) === 'YES',
        default: cell(cs, j, 'column_default', 4),
        ordinal: Number(cell(cs, j, 'ordinal_position', 5)) || j
      });
    }
    var is = firstSet(results[2]);
    for (var k = 0; k < (is.rows || []).length; k++) {
      var it = cell(is, k, 'tablename', 0);
      if (!it) continue;
      ensure(it).indexes.push({
        name: cell(is, k, 'indexname', 1),
        unique: /UNIQUE/i.test(cell(is, k, 'indexdef', 2)),
        columns: []
      });
    }
    var ps = firstSet(results[4]);
    for (var p = 0; p < (ps.rows || []).length; p++) {
      var ptn = cell(ps, p, 'table_name', 0);
      var pcn = cell(ps, p, 'column_name', 1);
      if (!ptn || !pcn) continue;
      var pt = ensure(ptn);
      for (var pc = 0; pc < pt.columns.length; pc++) {
        if (pt.columns[pc].name === pcn) { pt.columns[pc].key = 'PRI'; break; }
      }
    }
    var fs = firstSet(results[5]);
    var fkMap = {};
    for (var f = 0; f < (fs.rows || []).length; f++) {
      var ftn = cell(fs, f, 'table_name', 1);
      var fcn = cell(fs, f, 'column_name', 2);
      var frt = cell(fs, f, 'referenced_table_name', 3);
      var frc = cell(fs, f, 'referenced_column_name', 4);
      if (!ftn || !fcn || !frt) continue;
      var fid = ftn + '|' + cell(fs, f, 'constraint_name', 0);
      if (fkMap[fid]) continue;
      var fkT = ensure(ftn);
      fkMap[fid] = { name: cell(fs, f, 'constraint_name', 0), column: fcn, refTable: frt, refColumn: frc || '' };
      fkT.foreignKeys.push(fkMap[fid]);
    }
    var rs = firstSet(results[3]);
    var routines = [];
    for (var m = 0; m < (rs.rows || []).length; m++) {
      routines.push({
        name: cell(rs, m, 'routine_name', 0),
        type: cell(rs, m, 'routine_type', 1) === 'FUNCTION' ? 'function' : 'procedure',
        returns: cell(rs, m, 'data_type', 2),
        comment: ''
      });
    }
    return { tables: ordered, routines: routines };
  }

  async function loadRedisSchema(conn, database) {
    var opts = base(conn, database);
    var pairs = [];
    // One EVAL round-trip returns both key names and their Redis types. Falls
    // back to plain SCAN when scripting is disabled on the server.
    var lua = "local out={} local r=redis.call('SCAN','0','COUNT','200') "
      + "for _,k in ipairs(r[2]) do local t=redis.call('TYPE',k) "
      + "out[#out+1]={k,t['ok']} end return out";
    try {
      var typed = await invoke('redis.command', Object.assign({}, opts, {
        command: ['EVAL', lua, '0'], timeoutMs: 30000
      }));
      var tset = firstSet(typed);
      for (var ti = 0; ti < (tset.rows || []).length; ti++) {
        var tk = cell(tset, ti, 'result', 0);
        if (!tk) continue;
        pairs.push({ name: tk, type: cell(tset, ti, 'result', 1) || '' });
      }
    } catch (e) {
      pairs = [];
    }
    if (!pairs.length) {
      var res = await invoke('redis.command', Object.assign({}, opts, { command: 'SCAN 0 COUNT 200', timeoutMs: 30000 }));
      var set = firstSet(res);
      for (var i = 0; i < (set.rows || []).length; i++) {
        var v = cell(set, i, 'result', 0);
        if (i === 0 && /^\d+$/.test(v)) continue; // SCAN cursor
        if (v) pairs.push({ name: v, type: '' });
      }
    }
    pairs = pairs.slice(0, 200).sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), undefined, { numeric: true });
    });
    var tables = pairs.map(function (p) {
      var t = table(p.name);
      t.redisType = p.type || '';
      t.redisKey = true;
      t.comment = p.type || '';
      t.columns = [{ name: 'value', type: p.type || 'key', comment: 'Redis key' }];
      return t;
    });
    return { tables: tables, routines: [] };
  }

  async function loadMongoSchema(conn, database) {
    var opts = base(conn, database);
    opts.authSource = conn.authSource || '';
    var res = await invoke('mongo.command', Object.assign({}, opts, { command: 'db.getCollectionNames()' }));
    var set = firstSet(res);
    var names = [];
    for (var i = 0; i < (set.rows || []).length; i++) {
      var n = cell(set, i, set.columns && set.columns[0], 0);
      if (n) names.push(n);
    }
    var tables = [];
    for (var j = 0; j < names.slice(0, 30).length; j++) {
      var name = names[j];
      var t = table(name);
      try {
        var sample = await invoke('mongo.command', Object.assign({}, opts,
          { command: 'db[' + JSON.stringify(name) + '].findOne()' }));
        var s = firstSet(sample);
        (s.columns || []).forEach(function (col) {
          t.columns.push({ name: col, type: '', comment: '' });
        });
      } catch (e) { /* collection may be empty or inaccessible */ }
      tables.push(t);
    }
    return { tables: tables, routines: [] };
  }

  async function loadSqliteSchema(conn) {
    var q = function (sql) { return sqliteQuery(conn, sql); };
    var results = await Promise.all([
      q("SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name"),
      q("SELECT m.name AS tbl, p.cid AS cid, p.name AS col, p.type AS col_type, p.\"notnull\" AS not_null, p.dflt_value AS dflt, p.pk AS pk " +
        "FROM sqlite_master m JOIN pragma_table_info(m.name) p " +
        "WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid"),
      q("SELECT m.name AS tbl, il.name AS idx, il.\"unique\" AS uniq, il.origin AS origin, ii.name AS col, ii.seqno AS seqno " +
        "FROM sqlite_master m JOIN pragma_index_list(m.name) il JOIN pragma_index_info(il.name) ii " +
        "WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, il.name, ii.seqno"),
      q("SELECT m.name AS tbl, fk.id AS fk_id, fk.seq AS seq, fk.\"table\" AS ref_table, fk.\"from\" AS from_col, fk.\"to\" AS to_col " +
        "FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) fk " +
        "WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, fk.id, fk.seq"),
      q("SELECT tbl_name, name, sql FROM sqlite_master WHERE type='trigger' ORDER BY tbl_name, name")
    ]);
    var map = {}, ordered = [];
    function ensure(name) {
      if (!map[name]) { map[name] = table(name); ordered.push(map[name]); }
      return map[name];
    }
    var ts = firstSet(results[0]);
    for (var i = 0; i < (ts.rows || []).length; i++) {
      var name = cell(ts, i, 'name', 0);
      if (!name) continue;
      var t = ensure(name);
      t.type = cell(ts, i, 'type', 1) === 'view' ? 'view' : 'table';
      t.engine = 'SQLite';
      t.rows = null;
    }
    var cs = firstSet(results[1]);
    for (var j = 0; j < (cs.rows || []).length; j++) {
      var tn = cell(cs, j, 'tbl', 0);
      var cn = cell(cs, j, 'col', 2);
      if (!tn || !cn) continue;
      var pk = Number(cell(cs, j, 'pk', 6)) || 0;
      ensure(tn).columns.push({
        name: cn,
        type: cell(cs, j, 'col_type', 3) || '',
        comment: '',
        key: pk > 0 ? 'PRI' : '',
        nullable: !Number(cell(cs, j, 'not_null', 4)),
        default: cell(cs, j, 'dflt', 5),
        ordinal: Number(cell(cs, j, 'cid', 1)) + 1
      });
    }
    var ixMap = {}, ixOrder = [];
    var uniqueCols = {};
    var is0 = firstSet(results[2]);
    for (var k = 0; k < (is0.rows || []).length; k++) {
      var itbl = cell(is0, k, 'tbl', 0);
      var iname = cell(is0, k, 'idx', 1);
      var icol = cell(is0, k, 'col', 4);
      var origin = cell(is0, k, 'origin', 3);
      if (!itbl || !iname) continue;
      var id = itbl + '|' + iname;
      if (origin === 'u') {
        if (!uniqueCols[id]) { uniqueCols[id] = { tbl: itbl, cols: [] }; ixOrder.push(id); }
        if (icol) uniqueCols[id].cols.push(icol);
        continue;
      }
      if (origin !== 'c') continue;
      if (!ixMap[id]) {
        var item = { name: iname, unique: Number(cell(is0, k, 'uniq', 2)) === 1, columns: [] };
        ixMap[id] = item;
        ensure(itbl).indexes.push(item);
      }
      if (icol) ixMap[id].columns.push(icol);
    }
    // Single-column UNIQUE constraints become a UQ badge on the column.
    ixOrder.forEach(function (id) {
      var u = uniqueCols[id];
      if (!u || u.cols.length !== 1) return;
      var ut = map[u.tbl];
      if (!ut) return;
      for (var ui = 0; ui < ut.columns.length; ui++) {
        if (ut.columns[ui].name === u.cols[0] && !ut.columns[ui].key) {
          ut.columns[ui].key = 'UNI';
          break;
        }
      }
    });
    var fkMap = {};
    var fs = firstSet(results[3]);
    for (var f = 0; f < (fs.rows || []).length; f++) {
      var ftn = cell(fs, f, 'tbl', 0);
      var fcol = cell(fs, f, 'from_col', 4);
      var fref = cell(fs, f, 'ref_table', 3);
      if (!ftn || !fcol || !fref) continue;
      var fid = ftn + '|' + cell(fs, f, 'fk_id', 1);
      if (fkMap[fid]) continue;
      var refCol = cell(fs, f, 'to_col', 5);
      if (!refCol) {
        // REFERENCES table without column list points at the target primary key.
        var rt = map[fref];
        if (rt) {
          for (var rc = 0; rc < rt.columns.length; rc++) {
            if (rt.columns[rc].key === 'PRI') { refCol = rt.columns[rc].name; break; }
          }
        }
      }
      var fkt = ensure(ftn);
      fkMap[fid] = { name: 'fk_' + ftn + '_' + cell(fs, f, 'fk_id', 1), column: fcol, refTable: fref, refColumn: refCol || '' };
      fkt.foreignKeys.push(fkMap[fid]);
    }
    var trs = firstSet(results[4]);
    for (var g = 0; g < (trs.rows || []).length; g++) {
      var trtbl = cell(trs, g, 'tbl_name', 0);
      var trname = cell(trs, g, 'name', 1);
      if (!trtbl || !trname) continue;
      var trsql = cell(trs, g, 'sql', 2) || '';
      var head = trsql.split(/\bBEGIN\b/i)[0] || '';
      var timing = /INSTEAD\s+OF/i.test(head) ? 'INSTEAD OF' : (/BEFORE/i.test(head) ? 'BEFORE' : 'AFTER');
      var ev = /\bDELETE\b/i.test(head) ? 'DELETE' : (/\bUPDATE\b/i.test(head) ? 'UPDATE' : 'INSERT');
      ensure(trtbl).triggers.push({ name: trname, timing: timing, event: ev });
    }
    return { tables: ordered, routines: [] };
  }

  function loadSchema(conn, database) {
    if (conn.type === 'sqlite') return loadSqliteSchema(conn, database);
    if (conn.type === 'postgres') return loadPostgresSchema(conn, database);
    if (conn.type === 'redis') return loadRedisSchema(conn, database);
    if (conn.type === 'mongo') return loadMongoSchema(conn, database);
    if (conn.type === 'elasticsearch') {
      return window.ESClient ? ESClient.loadSchema(conn, database) : Promise.resolve({ tables: [], routines: [] });
    }
    return Promise.resolve({ tables: [], routines: [] });
  }

  function databases(conn) {
    if (conn.type === 'sqlite') return Promise.resolve(['main']);
    if (conn.type === 'elasticsearch') {
      return window.ESClient ? ESClient.databases(conn) : Promise.resolve([]);
    }
    var text = conn.type === 'postgres'
      ? "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname"
      : conn.type === 'mongo' ? 'db.admin().listDatabases().databases.map(x => x.name)'
        : conn.type === 'redis' ? '' : null;
    if (!text) return Promise.resolve([]);
    return query(conn, text, '').then(function (res) {
      var set = firstSet(res);
      var out = [];
      for (var i = 0; i < (set.rows || []).length; i++) {
        var v = cell(set, i, set.columns && set.columns[0], 0);
        if (v) out.push(v);
      }
      return out;
    }).catch(function () { return []; });
  }

  window.DBDrivers = {
    TYPES: TYPES, meta: meta, query: query, probe: probe,
    quoteIdent: quoteIdent, openTableText: openTableText,
    redisKeyToken: redisKeyToken, redisReadCommand: redisReadCommand,
    loadSchema: loadSchema, databases: databases
  };
})();
