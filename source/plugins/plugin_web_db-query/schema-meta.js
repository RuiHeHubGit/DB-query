/* schema-meta.js — 结构树元数据采集与规范化（MySQL information_schema） */
(function () {
  'use strict';

  // 宿主返回的 rows 可能是数组（按列序）或对象（按列名）
  function rowsOf(res) {
    var set = res && res.resultSets && res.resultSets[0];
    if (!set || !Array.isArray(set.rows)) return { rows: [], columns: (set && set.columns) || [] };
    return { rows: set.rows, columns: set.columns || [] };
  }

  function cell(row, columns, key, index) {
    if (Array.isArray(row)) return row[index];
    if (!row || typeof row !== 'object') return '';
    if (row[key] !== undefined && row[key] !== null) return row[key];
    var upper = key.toUpperCase();
    if (row[upper] !== undefined && row[upper] !== null) return row[upper];
    // 某些桥接会返回带列名的 columns 数组，按序兜底
    if (columns && columns.length) {
      for (var i = 0; i < columns.length; i++) {
        var name = String(columns[i] && (columns[i].name || columns[i]) || '');
        if (name.toLowerCase() === key.toLowerCase() && row[name] !== undefined) return row[name];
      }
    }
    return '';
  }

  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function boolYes(v) { return str(v).toUpperCase() === 'YES'; }

  // 六路查询互相独立：任何一路失败（权限不足/旧版本）只让对应分组为空
  var QUERIES = {
    tables: "SELECT TABLE_NAME, TABLE_TYPE, TABLE_COMMENT, TABLE_ROWS, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME",
    columns: "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, COLUMN_COMMENT, COLUMN_KEY, IS_NULLABLE, COLUMN_DEFAULT, EXTRA, ORDINAL_POSITION FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION",
    statistics: "SELECT TABLE_NAME, INDEX_NAME, COLUMN_NAME, NON_UNIQUE, SEQ_IN_INDEX FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX",
    foreignKeys: "SELECT TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME, ORDINAL_POSITION FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION",
    routines: "SELECT ROUTINE_NAME, ROUTINE_TYPE, DTD_IDENTIFIER, ROUTINE_COMMENT FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ORDER BY ROUTINE_NAME",
    triggers: "SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME"
  };

  function fetchPart(hostMysqlQuery, creds, database, name) {
    return Promise.resolve()
      .then(function () {
        return hostMysqlQuery({
          host: creds.host,
          port: creds.port || 3306,
          username: creds.username,
          password: creds.password || '',
          database: database,
          sql: QUERIES[name],
          timeoutMs: 30000
        });
      })
      .then(rowsOf)
      .catch(function () { return { rows: [], columns: [] }; });
  }

  function loadMysql(hostMysqlQuery, creds, database) {
    var names = Object.keys(QUERIES);
    return Promise.all(names.map(function (n) { return fetchPart(hostMysqlQuery, creds, database, n); }))
      .then(function (parts) {
        var data = {};
        names.forEach(function (n, i) { data[n] = parts[i]; });
        return normalize(data);
      });
  }

  // 把查询原始数据（或网站结构接口返回的数据）规范成结构树所需模型
  function normalize(data) {
    data = data || {};
    var tableMap = {};
    var ordered = [];
    var get = function (part, row, key, index) { return cell(row, part && part.columns, key, index); };

    function ensureTable(name) {
      if (!tableMap[name]) {
        tableMap[name] = {
          name: name, comment: '', type: 'table', rows: null, engine: '',
          columns: [], indexes: [], foreignKeys: [], triggers: []
        };
        ordered.push(tableMap[name]);
      }
      return tableMap[name];
    }

    (data.tables && data.tables.rows || []).forEach(function (row) {
      var p = data.tables;
      var name = str(get(p, row, 'TABLE_NAME', 0));
      if (!name) return;
      var t = ensureTable(name);
      t.comment = str(get(p, row, 'TABLE_COMMENT', 2));
      var kind = str(get(p, row, 'TABLE_TYPE', 1)).toUpperCase();
      t.type = kind.indexOf('VIEW') >= 0 ? 'view' : 'table';
      t.rows = num(get(p, row, 'TABLE_ROWS', 3));
      t.engine = str(get(p, row, 'ENGINE', 4));
    });

    (data.columns && data.columns.rows || []).forEach(function (row) {
      var p = data.columns;
      var tableName = str(get(p, row, 'TABLE_NAME', 0));
      var colName = str(get(p, row, 'COLUMN_NAME', 1));
      if (!tableName || !colName) return;
      ensureTable(tableName).columns.push({
        name: colName,
        type: str(get(p, row, 'COLUMN_TYPE', 2)),
        comment: str(get(p, row, 'COLUMN_COMMENT', 3)),
        key: str(get(p, row, 'COLUMN_KEY', 4)).toUpperCase(),
        nullable: boolYes(get(p, row, 'IS_NULLABLE', 5)),
        default: str(get(p, row, 'COLUMN_DEFAULT', 6)),
        extra: str(get(p, row, 'EXTRA', 7)),
        ordinal: num(get(p, row, 'ORDINAL_POSITION', 8))
      });
    });

    var indexMap = {};
    (data.statistics && data.statistics.rows || []).forEach(function (row) {
      var p = data.statistics;
      var tableName = str(get(p, row, 'TABLE_NAME', 0));
      var indexName = str(get(p, row, 'INDEX_NAME', 1));
      var colName = str(get(p, row, 'COLUMN_NAME', 2));
      if (!tableName || !indexName) return;
      var t = ensureTable(tableName);
      var id = tableName + '|' + indexName;
      if (!indexMap[id]) {
        var item = {
          name: indexName,
          unique: Number(get(p, row, 'NON_UNIQUE', 3)) === 0,
          columns: []
        };
        indexMap[id] = item;
        t.indexes.push(item);
      }
      if (colName) indexMap[id].columns.push(colName);
    });

    var fkMap = {};
    (data.foreignKeys && data.foreignKeys.rows || []).forEach(function (row) {
      var p = data.foreignKeys;
      var tableName = str(get(p, row, 'TABLE_NAME', 0));
      var constraint = str(get(p, row, 'CONSTRAINT_NAME', 1));
      if (!tableName || !constraint) return;
      var t = ensureTable(tableName);
      var id = tableName + '|' + constraint;
      if (!fkMap[id]) {
        fkMap[id] = {
          name: constraint,
          column: str(get(p, row, 'COLUMN_NAME', 2)),
          refTable: str(get(p, row, 'REFERENCED_TABLE_NAME', 3)),
          refColumn: str(get(p, row, 'REFERENCED_COLUMN_NAME', 4))
        };
        t.foreignKeys.push(fkMap[id]);
      }
    });

    (data.triggers && data.triggers.rows || []).forEach(function (row) {
      var p = data.triggers;
      var tableName = str(get(p, row, 'EVENT_OBJECT_TABLE', 1));
      if (!tableName) return;
      ensureTable(tableName).triggers.push({
        name: str(get(p, row, 'TRIGGER_NAME', 0)),
        timing: str(get(p, row, 'ACTION_TIMING', 2)),
        event: str(get(p, row, 'EVENT_MANIPULATION', 3))
      });
    });

    var routines = [];
    (data.routines && data.routines.rows || []).forEach(function (row) {
      var p = data.routines;
      var name = str(get(p, row, 'ROUTINE_NAME', 0));
      if (!name) return;
      routines.push({
        name: name,
        type: str(get(p, row, 'ROUTINE_TYPE', 1)).toUpperCase() === 'FUNCTION' ? 'function' : 'procedure',
        returns: str(get(p, row, 'DTD_IDENTIFIER', 2)),
        comment: str(get(p, row, 'ROUTINE_COMMENT', 3))
      });
    });

    return { tables: ordered, routines: routines };
  }

  // 网站结构接口只返回 tables/columns；补齐所有可选字段
  function fromWebsite(result) {
    result = result || {};
    var raw = Array.isArray(result.tables) ? result.tables : [];
    var tables = raw.map(function (t) {
      t = t || {};
      var cols = (Array.isArray(t.columns) ? t.columns : []).map(function (c) {
        c = c || {};
        return {
          name: str(c.name || c.column_name), type: str(c.type || c.column_type),
          comment: str(c.comment || c.column_comment), key: str(c.key || c.column_key).toUpperCase(),
          nullable: c.nullable === undefined ? true : !!c.nullable,
          default: str(c.default || c.column_default), extra: str(c.extra), ordinal: num(c.ordinal)
        };
      });
      return {
        name: str(t.name || t.table_name),
        comment: str(t.comment || t.table_comment),
        type: str(t.type || t.table_type).toUpperCase().indexOf('VIEW') >= 0 ? 'view' : 'table',
        rows: num(t.rows || t.table_rows), engine: str(t.engine),
        columns: cols,
        indexes: Array.isArray(t.indexes) ? t.indexes : [],
        foreignKeys: Array.isArray(t.foreignKeys) ? t.foreignKeys : [],
        triggers: Array.isArray(t.triggers) ? t.triggers : []
      };
    }).filter(function (t) { return !!t.name; });
    var routines = (Array.isArray(result.routines) ? result.routines : []).map(function (r) {
      return { name: str(r.name), type: r.type === 'function' ? 'function' : 'procedure', returns: str(r.returns), comment: str(r.comment) };
    });
    return { tables: tables, routines: routines };
  }

  window.DBSchemaMeta = {
    rowsOf: rowsOf,
    cell: cell,
    normalize: normalize,
    loadMysql: loadMysql,
    fromWebsite: fromWebsite
  };
})();
