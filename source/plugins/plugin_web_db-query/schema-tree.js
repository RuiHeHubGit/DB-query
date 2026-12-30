/* schema-tree.js — DBeaver 风格数据库导航树（连接 > 数据库 > 对象分组 > 表 > 列/索引/外键/触发器） */
(function () {
  'use strict';

  var current = null;
  var selected = '';
  var menuTarget = null;

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function str(v) { return v === null || v === undefined ? '' : String(v); }

  var ICONS = {
    conn: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><ellipse cx="8" cy="3.6" rx="5.4" ry="2.1"/><path d="M2.6 3.6v8.8c0 1.2 2.4 2.1 5.4 2.1s5.4-.9 5.4-2.1V3.6"/><path d="M2.6 8c0 1.2 2.4 2.1 5.4 2.1s5.4-.9 5.4-2.1"/></svg>',
    database: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><ellipse cx="8" cy="3.5" rx="5.2" ry="2"/><path d="M2.8 3.5v9c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2v-9"/><path d="M2.8 8c0 1.1 2.3 2 5.2 2s5.2-.9 5.2-2"/></svg>',
    schema: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M8 1.8 14 5 8 8.2 2 5z"/><path d="M2 8.3 8 11.5 14 8.3"/><path d="M2 11.2 8 14.4 14 11.2"/></svg>',
    folder: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.8 4.1c0-.6.5-1.1 1.1-1.1h3.2l1.5 1.7h5.3c.6 0 1.1.5 1.1 1.1v6.6c0 .6-.5 1.1-1.1 1.1H2.9c-.6 0-1.1-.5-1.1-1.1z"/></svg>',
    table: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="1.8" y="2.4" width="12.4" height="11.2" rx="1"/><path d="M1.8 6h12.4M1.8 9.6h12.4M6.3 6v8.6"/></svg>',
    key: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="5.2" cy="8" r="2.7"/><path d="M7.9 8h6.3M11.8 8v2.5M14 8v1.9"/></svg>',
    view: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M1.4 8s2.5-4 6.6-4 6.6 4 6.6 4-2.5 4-6.6 4S1.4 8 1.4 8z"/><circle cx="8" cy="8" r="1.9"/></svg>',
    column: '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="5.6" y="2.2" width="4.8" height="11.6" rx="1.1" opacity=".85"/></svg>',
    pk: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="5.4" cy="6" r="2.9"/><path d="M7.5 8.1 13.4 14M11.3 11.7l1.6-1.6M12.9 13.3l1.5-1.5"/></svg>',
    fk: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M6.4 9.6 9.6 6.4"/><path d="M5.3 6.1 6.8 4.6a3 3 0 0 1 4.2 4.2l-1.5 1.5"/><path d="M10.7 9.9 9.2 11.4a3 3 0 0 1-4.2-4.2l1.5-1.5"/></svg>',
    index: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M8.8 1.5 3.2 8.6h4L6.6 14.5 12.8 7H8.6z"/></svg>',
    trigger: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M9 1.6 3.5 8.8H7l-.7 5.6L12.6 6.9H9z"/></svg>',
    proc: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2.5" width="12" height="11" rx="1.4"/><path d="m6.3 6 3.4 2-3.4 2z"/></svg>',
    func: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M10.6 3.2c-.5 2.4-1.4 4-3 4.8M4 5.2h8M8 4.2v9.4c0 1.2-.6 1.8-1.6 1.8"/></svg>',
    sequence: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2.2 4.2h11.6M2.2 8h11.6M2.2 11.8h7.4"/><circle cx="12.4" cy="11.8" r="1.4"/></svg>'
  };

  function icon(name) { return '<span class="dbt-icon dbt-i-' + name + '">' + (ICONS[name] || ICONS.column) + '</span>'; }
  function caret(hasChildren, open) {
    return '<span class="dbt-caret' + (hasChildren ? '' : ' leaf') + (open ? ' open' : '') + '"></span>';
  }
  function badge(text, cls) { return '<span class="dbt-badge ' + (cls || '') + '">' + esc(text) + '</span>'; }
  function count(n) { return '<span class="dbt-count">' + n + '</span>'; }
  function fmtRows(n) {
    if (n === null || n === undefined || !isFinite(n)) return '';
    if (n >= 10000) return (n / 1000).toFixed(1) + 'k';
    return String(n);
  }

  // 生成一行节点；level 控制缩进，path 用作展开状态键
  function node(o) {
    var open = !!o.open;
    var cls = 'dbt-row dbt-' + (o.kind || 'node')
      + (open ? ' open' : '') + (selected === o.path ? ' selected' : '');
    var attrs = ' class="' + cls + '" style="--dbt-level:' + (o.level || 0) + '"'
      + ' data-tree-path="' + esc(o.path || '') + '"'
      + (o.kind ? ' data-tree-kind="' + esc(o.kind) + '"' : '')
      + (o.name ? ' data-tree-name="' + esc(o.name) + '"' : '')
      + (o.toggle !== false ? ' data-tree-toggle="1"' : '')
      + (o.title ? ' title="' + esc(o.title) + '"' : '');
    return '<div' + attrs + '>'
      + caret(o.hasChildren !== false, open)
      + (o.icon ? icon(o.icon) : '')
      + '<span class="dbt-label">' + (o.label || esc(o.name || '')) + '</span>'
      + (o.tags || '')
      + (o.meta || '')
      + (o.actions || '')
      + '</div>' + (open && o.children ? o.children : '');
  }

  function group(ctx, level, key, label, ic, items, children, forcedOpen) {
    items = items || [];
    var path = 'group:' + key;
    var auto = !!forcedOpen && items.length > 0;
    var open = !!(ctx.open[path] || auto);
    return node({
      level: level, path: path, name: label, icon: ic || 'folder', kind: 'group',
      open: open, label: '<b>' + esc(label) + '</b>', meta: count(items.length),
      hasChildren: items.length > 0,
      children: open ? (items.length ? children(items, level + 1)
        : (auto ? '' : '<div class="dbt-none" style="--dbt-level:' + (level + 1) + '">无对象</div>')) : ''
    });
  }

  function columnRow(ctx, level, table, col) {
    var isPk = col.key === 'PRI';
    var isFk = (table.foreignKeys || []).some(function (f) { return f.column === col.name; });
    var isAuto = /auto_increment/i.test(col.extra || '');
    var tags = (isPk ? badge('PK', 'pk') : '')
      + (isFk ? badge('FK', 'fk') : '')
      + (!isPk && !isFk && col.key === 'UNI' ? badge('UQ', 'uq') : '')
      + (isAuto ? badge('AI', 'ai') : '');
    var title = col.name + ' ' + (col.type || '')
      + (col.nullable === false ? ' NOT NULL' : ' NULL')
      + (col.default ? ' DEFAULT ' + col.default : '')
      + (col.comment ? ' — ' + col.comment : '');
    return node({
      level: level, path: 'col:' + table.name + ':' + col.name, name: col.name,
      icon: isPk ? 'pk' : isFk ? 'fk' : 'column', kind: 'column', toggle: false,
      hasChildren: false, title: title,
      tags: tags,
      meta: '<span class="dbt-type">' + esc(col.type || '') + '</span>'
    });
  }

  function tableNode(ctx, level, table) {
    var path = 'table:' + table.name;
    var open = !!(ctx.open[path] || ctx.forceOpen[path]);
    var cols = table.columns || [];
    var indexes = table.indexes || [];
    var fks = table.foreignKeys || [];
    var triggers = table.triggers || [];
    var children = '';
    if (open) {
      var inner = level + 1;
      children += group(ctx, inner, 'columns:' + table.name, '列', 'column', cols, function (items, lv) {
        return items.map(function (c) { return columnRow(ctx, lv, table, c); }).join('');
      }, !!ctx.search);
      children += group(ctx, inner, 'indexes:' + table.name, '索引', 'index', indexes, function (items, lv) {
        return items.map(function (ix) {
          return node({
            level: lv, path: 'index:' + table.name + ':' + ix.name, name: ix.name,
            icon: 'index', kind: 'object', hasChildren: false, toggle: false,
            title: (ix.unique ? 'UNIQUE ' : '') + ix.name + ' (' + (ix.columns || []).join(', ') + ')',
            tags: ix.unique ? badge('UQ', 'uq') : '',
            meta: '<span class="dbt-type">' + esc((ix.columns || []).join(', ')) + '</span>'
          });
        }).join('');
      });
      children += group(ctx, inner, 'foreignKeys:' + table.name, '外键', 'fk', fks, function (items, lv) {
        return items.map(function (fk) {
          return node({
            level: lv, path: 'fk:' + table.name + ':' + fk.name, name: fk.name,
            icon: 'fk', kind: 'object', hasChildren: false, toggle: false,
            title: fk.column + ' → ' + fk.refTable + '.' + fk.refColumn,
            meta: '<span class="dbt-type">' + esc(fk.column || '') + ' → ' + esc((fk.refTable || '') + '.' + (fk.refColumn || '')) + '</span>'
          });
        }).join('');
      });
      children += group(ctx, inner, 'triggers:' + table.name, '触发器', 'trigger', triggers, function (items, lv) {
        return items.map(function (tg) {
          return node({
            level: lv, path: 'tg:' + table.name + ':' + tg.name, name: tg.name,
            icon: 'trigger', kind: 'object', hasChildren: false, toggle: false,
            title: (tg.timing || '') + ' ' + (tg.event || ''),
            meta: '<span class="dbt-type">' + esc((tg.timing || '') + ' ' + (tg.event || '')) + '</span>'
          });
        }).join('');
      });
    }
    var isView = table.type === 'view';
    var meta = (table.rows !== null && table.rows !== undefined && !isView ? '<span class="dbt-rows">' + fmtRows(table.rows) + '</span>' : '')
      + '<span class="dbt-actions">'
      + '<button type="button" class="dbt-act" data-tree-insert="' + esc(table.name) + '" title="插入表名">＋</button>'
      + '<button type="button" class="dbt-act" data-tree-open="' + esc(table.name) + '" title="打开数据（分页浏览全部行）">▸</button>'
      + '</span>';
    return node({
      level: level, path: path, name: table.name, kind: isView ? 'view' : 'table',
      icon: isView ? 'view' : 'table', open: open, hasChildren: true,
      title: table.name + (table.comment ? ' — ' + table.comment : '')
        + (table.engine ? ' · ' + table.engine : '') + '（双击打开数据）',
      meta: meta, children: children
    });
  }

  // Redis key leaf: key name + type badge, with hover actions to insert the
  // key name or read its value with a type-appropriate command.
  function redisKeyNode(ctx, level, table) {
    var rtype = String(table.redisType || '').toLowerCase();
    var meta = '<span class="dbt-actions">'
      + '<button type="button" class="dbt-act" data-tree-insert="' + esc(table.name) + '" title="插入键名">＋</button>'
      + '<button type="button" class="dbt-act" data-tree-open="' + esc(table.name) + '" title="读取键值">▸</button>'
      + '</span>';
    return node({
      level: level, path: 'key:' + table.name, name: table.name, kind: 'redis-key',
      icon: 'key', open: false, hasChildren: false, toggle: false,
      title: table.name + (rtype ? ' · ' + rtype : '') + '（双击读取键值）',
      tags: rtype ? badge(rtype, 'rk-' + rtype) : '',
      meta: meta
    });
  }

  function matchTables(ctx, tables) {
    var q = (ctx.search || '').trim().toLowerCase();
    if (!q) return tables;
    var isRedis = !!(ctx.conn && ctx.conn.type === 'redis');
    return tables.filter(function (t) {
      if (String(t.name).toLowerCase().indexOf(q) >= 0) return true;
      if (isRedis) return String(t.redisType || '').toLowerCase() === q;
      if (String(t.comment || '').toLowerCase().indexOf(q) >= 0) return true;
      return (t.columns || []).some(function (c) {
        return String(c.name).toLowerCase().indexOf(q) >= 0
          || String(c.comment || '').toLowerCase().indexOf(q) >= 0;
      });
    });
  }

  function sequencesOf(ctx) {
    var out = (ctx.schema.sequences || []).map(function (s) {
      return { name: str(s.name), type: str(s.type || 'sequence') };
    });
    if (!out.length) {
      (ctx.schema.tables || []).forEach(function (t) {
        (t.columns || []).forEach(function (c) {
          if (/auto_increment/i.test(c.extra || '')) {
            out.push({ name: t.name + '.' + c.name, type: 'auto_increment' });
          }
        });
      });
    }
    return out;
  }

  // 一个 schema 下的固定对象目录（即使为空也保留分组，形成完整的目录骨架）
  function catalogGroups(ctx, level, prefix, tables, routines, sequences) {
    var base = tables.filter(function (t) { return t.type !== 'view' && t.type !== 'materialized'; });
    var views = tables.filter(function (t) { return t.type === 'view'; });
    var mat = tables.filter(function (t) { return t.type === 'materialized'; });
    var procs = routines.filter(function (r) { return r.type !== 'function'; });
    var funcs = routines.filter(function (r) { return r.type === 'function'; });
    var out = '';
    out += group(ctx, level, prefix + 'tables', '表', 'table', base, function (items, lv) {
      return items.map(function (t) { return tableNode(ctx, lv, t); }).join('');
    }, !!ctx.search);
    out += group(ctx, level, prefix + 'views', '视图', 'view', views, function (items, lv) {
      return items.map(function (t) { return tableNode(ctx, lv, t); }).join('');
    }, !!ctx.search);
    out += group(ctx, level, prefix + 'materialized', '物化视图', 'view', mat, function (items, lv) {
      return items.map(function (t) { return tableNode(ctx, lv, t); }).join('');
    }, !!ctx.search);
    var routineRow = function (r, lv) {
      return node({
        level: lv, path: 'routine:' + r.name, name: r.name,
        icon: r.type === 'function' ? 'func' : 'proc', kind: 'object',
        hasChildren: false, toggle: false,
        title: r.type + ' ' + r.name + (r.returns ? ' : ' + r.returns : ''),
        meta: r.returns ? '<span class="dbt-type">' + esc(r.returns) + '</span>' : ''
      });
    };
    out += group(ctx, level, prefix + 'procedures', '存储过程', 'proc', procs, function (items, lv) {
      return items.map(function (r) { return routineRow(r, lv); }).join('');
    });
    out += group(ctx, level, prefix + 'functions', '函数', 'func', funcs, function (items, lv) {
      return items.map(function (r) { return routineRow(r, lv); }).join('');
    });
    out += group(ctx, level, prefix + 'sequences', '序列 / 自增', 'sequence', sequences, function (items, lv) {
      return items.map(function (s) {
        return node({
          level: lv, path: 'seq:' + s.name, name: s.name, icon: 'sequence',
          kind: 'object', hasChildren: false, toggle: false,
          meta: '<span class="dbt-type">' + esc(s.type) + '</span>'
        });
      }).join('');
    });
    return out;
  }

  // Elasticsearch: an index is the top-level object and its mapping fields are
  // shown directly underneath. No SQL schema / view / procedure groups.
  function esIndexNode(ctx, level, table, active) {
    var cols = table.columns || [];
    var path = 'table:' + table.name;
    var open = active ? (ctx.open[path] !== false || !!ctx.forceOpen[path]) : !!ctx.open[path];
    var children = '';
    if (open) {
      children += group(ctx, level + 1, 'fields:' + table.name, '字段', 'column', cols, function (items, lv) {
        return items.map(function (c) {
          return node({
            level: lv, path: 'col:' + table.name + ':' + c.name, name: c.name,
            icon: 'column', kind: 'column', toggle: false, hasChildren: false,
            title: c.name + ' ' + (c.type || ''),
            meta: '<span class="dbt-type">' + esc(c.type || '') + '</span>'
          });
        }).join('');
      }, !!ctx.search);
      if (!cols.length && !ctx.search) {
        children += '<div class="dbt-none" style="--dbt-level:' + (level + 1) + '">该索引暂无字段映射</div>';
      }
    }
    var meta = count(cols.length)
      + '<span class="dbt-actions">'
      + '<button type="button" class="dbt-act" data-tree-open="' + esc(table.name) + '" title="打开索引数据（GET /index/_search）">▸</button>'
      + '</span>';
    return node({
      level: level, path: path, name: table.name,
      kind: active ? 'table' : 'database-idle', icon: 'table',
      open: open, hasChildren: true,
      label: esc(table.name) + (active ? '' : '<span class="dbt-dim"> · 未激活</span>'),
      title: 'Elasticsearch 索引（双击打开数据）',
      meta: meta, children: children
    });
  }

  function build(ctx) {
    var tables = ctx.schema.tables || [];
    var routines = ctx.schema.routines || [];
    var searched = matchTables(ctx, tables);
    var baseTables = searched.filter(function (t) { return t.type !== 'view'; });
    var views = searched.filter(function (t) { return t.type === 'view'; });
    var conn = ctx.conn || {};
    var db = ctx.activeDatabase || '';
    var target = conn.type === 'website'
      ? (conn.siteId || '网站接口')
      : conn.type === 'sqlite'
        ? (conn.file || '（未选择数据库文件）')
        : ((conn.username || '') + '@' + (conn.host || '') + ':' + (conn.port || 3306));
    var connLabel = '<span>' + esc(conn.name || '未命名连接') + '</span>'
      + '<span class="dbt-conn-target">' + esc(target || (db || '网站接口')) + '</span>';
    var out = '';
    var connOpen = ctx.open['root:conn'] !== false;

    if (conn.type === 'elasticsearch') {
      var byName = {};
      searched.forEach(function (t) { byName[t.name] = t; });
      var esDbs = (ctx.databases || []).slice();
      if (db && esDbs.indexOf(db) < 0) esDbs.unshift(db);
      var esOut = esDbs.map(function (name) {
        return esIndexNode(ctx, 1, byName[name] || { name: name, columns: [] }, name === db);
      }).join('');
      if (ctx.schema.error) {
        esOut += '<div class="dbt-error">无法读取索引映射：' + esc(ctx.schema.error) + '</div>';
      }
      return node({
        level: 0, path: 'root:conn', name: conn.name || '', icon: 'conn',
        kind: 'connection', open: connOpen, label: connLabel,
        meta: conn.readOnly ? badge('RO', 'ro') : '', children: esOut
      });
    }

    if (conn.type === 'redis') {
      var rDbs = (ctx.databases || []).slice();
      if (db && rDbs.indexOf(db) < 0) rDbs.unshift(db);
      if (!rDbs.length && db) rDbs = [db];
      var redisOut = '';
      rDbs.forEach(function (name) {
        var active = name === db;
        var dbOpen = active ? ctx.open['root:db'] !== false : false;
        var children = '';
        if (active && dbOpen) {
          if (ctx.schema.error) {
            children = '<div class="dbt-error" style="--dbt-level:2">无法读取键：' + esc(ctx.schema.error) + '</div>';
          } else {
            children = group(ctx, 2, 'keys', '键', 'key', searched, function (items, lv) {
              return items.map(function (t) { return redisKeyNode(ctx, lv, t); }).join('');
            }, !!ctx.search);
            if (!searched.length && ctx.search) {
              children += '<div class="dbt-none" style="--dbt-level:2">没有匹配的键</div>';
            }
          }
        }
        redisOut += node({
          level: 1, path: 'root:db' + (active ? '' : ':' + name),
          name: name, kind: active ? 'database' : 'database-idle',
          icon: 'database', open: active ? dbOpen : false,
          hasChildren: active, toggle: active,
          label: esc(name) + (active ? '' : '<span class="dbt-dim"> · 未激活</span>'),
          title: active ? ('Redis DB ' + name + '（点击折叠 / 展开键列表）') : ('点击切换到 DB ' + name),
          meta: active ? badge('ACTIVE', 'active') : '',
          children: children
        });
      });
      return node({
        level: 0, path: 'root:conn', name: conn.name || '', icon: 'conn', kind: 'connection',
        open: connOpen, label: connLabel,
        meta: conn.readOnly ? badge('RO', 'ro') : '', children: redisOut
      });
    }

    // 连接根节点
    if (connOpen) {
      if (conn.type === 'sqlite') {
        // SQLite 只有一个主数据库（main），直接在连接下展开对象目录。
        var sqOpen = ctx.open['root:db'] !== false;
        var sqChildren = '';
        if (sqOpen) {
          sqChildren = catalogGroups(ctx, 2, '', searched, routines, sequencesOf(ctx));
          if (ctx.schema.error) {
            sqChildren += '<div class="dbt-error">' + esc(ctx.schema.error) + '</div>';
          }
        }
        out += node({
          level: 1, path: 'root:db', name: 'main', kind: 'database', icon: 'database',
          open: sqOpen, label: 'main', title: 'SQLite 主数据库（main）',
          meta: count(baseTables.length + views.length), children: sqChildren
        });
      } else {
      var dbs = (ctx.databases || []).slice();
      if (db && dbs.indexOf(db) < 0) dbs.unshift(db);
      if (!dbs.length) dbs = db ? [db] : [];
      dbs.forEach(function (name, i) {
        var active = name === db;
        var dbOpen = active ? ctx.open['root:db'] !== false : !!ctx.open['root:db:' + name];
        var label = esc(name) + (active ? '' : '<span class="dbt-dim"> · 未激活</span>');
        var children = '';
        if (dbOpen) {
          var schemaOpen = active ? ctx.open['root:schema'] !== false : !!ctx.open['root:schema:' + name];
          var schemaChildren = '';
          if (schemaOpen) {
            schemaChildren += catalogGroups(ctx, 3, active ? '' : name + ':',
              active ? searched : [], active ? routines : [], active ? sequencesOf(ctx) : []);
            if (active && ctx.schema.error) {
              schemaChildren += '<div class="dbt-error">' + esc(ctx.schema.error) + '</div>';
            }
            if (!active) {
              schemaChildren += '<div class="dbt-hint">点击数据库节点切换到该库以加载对象</div>';
            }
          }
          children += node({
            level: 2, path: 'root:schema' + (active ? '' : ':' + name),
            name: 'public', icon: 'schema',
            kind: 'schema', open: schemaOpen,
            label: esc(conn.type === 'website' ? (name || 'schema') : 'public'),
            meta: active ? count(baseTables.length + views.length) : '',
            children: schemaChildren
          });
        }
        out += node({
          level: 1, path: 'root:db' + (active ? '' : ':' + name),
          name: name, kind: active ? 'database' : 'database-idle',
          icon: 'database', open: dbOpen, label: label,
          title: active ? '当前数据库' : '点击切换到 ' + name,
          meta: active ? badge('ACTIVE', 'active') : '',
          children: children
        });
      });
      }
    }
    return node({
      level: 0, path: 'root:conn', name: conn.name || '', icon: 'conn', kind: 'connection',
      open: connOpen, label: connLabel,
      meta: conn.readOnly ? badge('RO', 'ro') : '', children: out
    });
  }

  function render(ctx) {
    if (!ctx || !ctx.box) return;
    current = ctx;
    ctx.open = ctx.open || {};
    ctx.forceOpen = {};
    ctx.schema = ctx.schema || { tables: [] };
    // 过滤时自动展开命中字段所在的表与列分组（SQL 结构化连接）
    var q = String(ctx.search || '').trim().toLowerCase();
    if (q && !(ctx.conn && ctx.conn.type === 'redis')) {
      (ctx.schema.tables || []).forEach(function (t) {
        var hit = (t.columns || []).some(function (c) {
          return String(c.name).toLowerCase().indexOf(q) >= 0
            || String(c.comment || '').toLowerCase().indexOf(q) >= 0;
        });
        if (hit) {
          ctx.forceOpen['table:' + t.name] = true;
          ctx.forceOpen['group:columns:' + t.name] = true;
          ctx.forceOpen['group:fields:' + t.name] = true;
        }
      });
    }
    var isEs = !!(ctx.conn && ctx.conn.type === 'elasticsearch');
    var isRedis = !!(ctx.conn && ctx.conn.type === 'redis');
    var status = ctx.status;
    if (status) {
      status.textContent = ctx.schema.loading ? (isRedis ? '正在加载 Redis 键…' : '正在加载结构…')
        : (ctx.schema.error ? '结构 · 加载异常'
          : (ctx.schema.key && (ctx.schema.tables || []).length
            ? '结构 · ' + ctx.schema.tables.length
              + (isEs ? ' 个索引' : isRedis ? ' 个键' : ' 个对象') : ''));
    }
    if (!ctx.conn) {
      ctx.box.innerHTML = '<div class="dbt-empty"><div class="dbt-empty-icon">' + ICONS.database + '</div>'
        + '连接数据库后加载结构<br><span>在「连接」中选择一个连接</span></div>';
      if (ctx.footer) ctx.footer.textContent = '未连接';
      return;
    }
    if (!ctx.activeDatabase) {
      ctx.box.innerHTML = '<div class="dbt-empty">请先在顶部选择' + (isEs ? '索引' : isRedis ? ' Redis DB' : '数据库') + '</div>';
      if (ctx.footer) ctx.footer.textContent = isEs ? '未选择索引' : isRedis ? '未选择 DB' : '未选择数据库';
      return;
    }
    if (ctx.schema.loading) {
      ctx.box.innerHTML = '<div class="dbt-empty dbt-loading">'
        + (isEs ? '正在读取索引映射…' : isRedis ? '正在读取 Redis 键…' : '正在读取 information_schema…') + '</div>';
      if (ctx.footer) ctx.footer.textContent = '加载中';
      return;
    }
    var html = build(ctx);
    if (isRedis) {
      if (!(ctx.schema.tables || []).length && !ctx.schema.error && !ctx.search) {
        html += '<div class="dbt-hint">当前 DB 没有键</div>';
      }
    } else if (html.indexOf('dbt-i-table') < 0 && html.indexOf('dbt-i-view') < 0 && !ctx.search
      && !(ctx.schema.tables || []).length && !ctx.schema.error) {
      html += '<div class="dbt-hint">' + (isEs ? '当前连接没有可显示的索引' : '当前数据库没有可显示的对象') + '</div>';
    }
    ctx.box.innerHTML = html;
    if (ctx.footer) {
      if (isRedis) {
        ctx.footer.innerHTML = '<span class="dbt-foot-dot"></span>'
          + 'DB ' + esc(ctx.activeDatabase) + ' · ' + (ctx.schema.tables || []).length + ' 个键';
      } else {
        var cols = (ctx.schema.tables || []).reduce(function (n, t) { return n + ((t.columns || []).length); }, 0);
        ctx.footer.innerHTML = '<span class="dbt-foot-dot"></span>'
          + esc(ctx.activeDatabase) + ' · ' + (ctx.schema.tables || []).length
          + (isEs ? ' 个索引 · ' + cols + ' 个字段' : ' 表/视图 · ' + cols + ' 列');
      }
    }
  }

  function rerender() { if (current) render(current); }

  function expandAll(ctx) {
    ctx.open['root:conn'] = true;
    ctx.open['root:db'] = true;
    ctx.open['root:schema'] = true;
    // 多轮展开：新出现的子节点在下一轮被收进展开集合
    for (var pass = 0; pass < 4; pass++) {
      if (!ctx.box) break;
      var rows = ctx.box.querySelectorAll('[data-tree-path]');
      for (var i = 0; i < rows.length; i++) {
        var p = rows[i].getAttribute('data-tree-path');
        if (!p || p.indexOf('root:') === 0) continue;
        // 空目录保持折叠，不展示「无对象」占位
        if (p.indexOf('group:') === 0) {
          var n = rows[i].querySelector('.dbt-count');
          if (n && n.textContent === '0') continue;
        }
        ctx.open[p] = true;
      }
      rerender();
    }
  }

  function collapseAll(ctx) {
    Object.keys(ctx.open).forEach(function (k) { delete ctx.open[k]; });
    ctx.open['root:conn'] = true;
    ctx.open['root:db'] = true;
    ctx.open['root:schema'] = true;
    rerender();
  }

  function isRelational(conn) {
    if (!conn) return false;
    if (conn.type === 'website') return true;
    if (window.DBDrivers) return DBDrivers.meta(conn.type).syntax === 'sql';
    return conn.type === 'mysql' || conn.type === 'postgres' || conn.type === 'sqlite';
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    } else {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      ta.remove();
    }
    if (current && current.onToast) current.onToast('已复制：' + text, 'ok');
  }

  function hideMenu() {
    if (current && current.menu) current.menu.classList.remove('open');
    menuTarget = null;
  }

  function showMenu(x, y, row) {
    if (!current || !current.menu) return;
    var name = row.getAttribute('data-tree-name') || '';
    var kind = row.getAttribute('data-tree-kind') || '';
    menuTarget = { name: name, kind: kind, path: row.getAttribute('data-tree-path') || '' };
    var menu = current.menu;
    var isTable = kind === 'table' || kind === 'view';
    var isRedisKey = kind === 'redis-key';
    var canEr = !!(current && current.onShowEr && isRelational(current.conn))
      && (isTable || kind === 'database' || kind === 'database-idle' || kind === 'schema' || kind === 'connection');
    var erTop = '';
    if (canEr && !isTable) {
      var erHint = kind === 'database-idle' ? name : (kind === 'connection' ? (current.activeDatabase || '') : '');
      erTop = '<button type="button" data-menu="er">查看 ER 图' + (erHint ? ' <span>' + esc(erHint) + '</span>' : '') + '</button>';
    }
    menu.innerHTML = (name ? '<div class="dbt-menu-title">' + esc(name) + '</div>' : '')
      + erTop
      + (isTable ? '<button type="button" data-menu="structure">查看表结构</button>'
        + (canEr ? '<button type="button" data-menu="er">查看 ER 图 <span>定位此表</span></button>' : '')
        + '<button type="button" data-menu="open">打开数据 <span>分页浏览全部行</span></button>'
        + '<button type="button" data-menu="select">生成 SELECT 语句</button>'
        + '<button type="button" data-menu="ddl">查看建表语句</button>'
        + '<button type="button" data-menu="insert">插入表名到编辑器</button><div class="dbt-menu-sep"></div>' : '')
      + (isRedisKey ? '<button type="button" data-menu="open">读取键值</button>'
        + '<button type="button" data-menu="redis-command">生成读取命令</button>'
        + '<button type="button" data-menu="insert">插入键名到编辑器</button>'
        + '<button type="button" data-menu="copy">复制键名</button><div class="dbt-menu-sep"></div>' : '')
      + (name && !isRedisKey ? '<button type="button" data-menu="copy">复制名称</button>' : '')
      + '<button type="button" data-menu="expand">展开全部</button>'
      + '<button type="button" data-menu="collapse">折叠全部</button>'
      + '<div class="dbt-menu-sep"></div><button type="button" data-menu="refresh">刷新' + (isRedisKey ? '键列表' : '结构') + '</button>';
    menu.classList.add('open');
    var w = menu.offsetWidth || 190;
    var h = menu.offsetHeight || 180;
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 6)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 6)) + 'px';
  }

  function menuAction(action) {
    if (!current || !menuTarget) return;
    var t = menuTarget;
    var q = function (s) { return '`' + String(s).replace(/`/g, '``') + '`'; };
    var connType = current.conn ? current.conn.type : 'mysql';
    var quoteId = function (s) {
      return window.DBDrivers ? DBDrivers.quoteIdent(connType, s) : q(s);
    };
    if (action === 'er' && current.onShowEr) {
      if (t.kind === 'table' || t.kind === 'view') current.onShowEr({ table: t.name });
      else if (t.kind === 'database-idle') current.onShowEr({ database: t.name });
      else current.onShowEr({});
    }
    else if (action === 'structure' && current.onShowStructure) current.onShowStructure(t.name);
    else if (action === 'open' && current.onOpenTable) current.onOpenTable(t.name);
    else if (action === 'select' && current.onSetSql) current.onSetSql('SELECT * FROM ' + quoteId(t.name) + ' LIMIT 100;');
    else if (action === 'ddl' && current.onRunSql) {
      if (connType === 'sqlite') {
        var lit = String(t.name || '').replace(/'/g, "''");
        current.onRunSql("SELECT sql FROM sqlite_master WHERE type = '" + (t.kind === 'view' ? 'view' : 'table') + "' AND name = '" + lit + "';");
      } else {
        current.onRunSql('SHOW CREATE TABLE ' + q(t.name) + ';');
      }
    }
    else if (action === 'redis-command' && current.onSetRedisCommand) current.onSetRedisCommand(t.name);
    else if (action === 'insert' && current.onInsert) {
      current.onInsert(t.kind === 'redis-key' && window.DBDrivers
        ? DBDrivers.redisKeyToken(t.name) : quoteId(t.name));
    }
    else if (action === 'copy') copyText(t.name);
    else if (action === 'expand') expandAll(current);
    else if (action === 'collapse') collapseAll(current);
    else if (action === 'refresh' && current.onRefresh) current.onRefresh();
    hideMenu();
  }

  function bind(ctx) {
    var box = ctx.box;
    if (!box || box.__dbtBound) return;
    box.__dbtBound = true;
    box.addEventListener('click', function (event) {
      var act = event.target.closest('[data-tree-insert]');
      if (act && current) {
        event.stopPropagation();
        var actRow = act.closest('[data-tree-path]');
        var actKind = actRow && actRow.getAttribute('data-tree-kind');
        var actName = act.getAttribute('data-tree-insert');
        current.onInsert(actKind === 'redis-key' && window.DBDrivers
          ? DBDrivers.redisKeyToken(actName) : '`' + actName + '`');
        return;
      }
      var open = event.target.closest('[data-tree-open]');
      if (open && current && current.onOpenTable) {
        event.stopPropagation();
        current.onOpenTable(open.getAttribute('data-tree-open'));
        return;
      }
      var row = event.target.closest('[data-tree-path]');
      if (!row || !current) return;
      var path = row.getAttribute('data-tree-path');
      var kind = row.getAttribute('data-tree-kind');
      selected = path;
      if (kind === 'database-idle' && !event.target.closest('.dbt-caret')) {
        var name = row.getAttribute('data-tree-name');
        if (current.onSwitchDatabase) current.onSwitchDatabase(name);
        return;
      }
      if (row.hasAttribute('data-tree-toggle')) {
        var defaultOpen = (path === 'root:conn' || path === 'root:db' || path === 'root:schema');
        current.open[path] = defaultOpen ? (current.open[path] === false) : !current.open[path];
      }
      rerender();
    });
    box.addEventListener('dblclick', function (event) {
      var row = event.target.closest('[data-tree-kind="table"],[data-tree-kind="view"],[data-tree-kind="redis-key"]');
      if (row && current && current.onOpenTable) {
        current.onOpenTable(row.getAttribute('data-tree-name'));
      }
    });
    box.addEventListener('contextmenu', function (event) {
      var row = event.target.closest('[data-tree-path]');
      if (!row) return;
      event.preventDefault();
      showMenu(event.clientX, event.clientY, row);
    });
    document.addEventListener('click', function (event) {
      if (ctx.menu && !event.target.closest('.dbt-menu')) hideMenu();
    });
    if (ctx.menu) {
      ctx.menu.addEventListener('click', function (event) {
        var btn = event.target.closest('[data-menu]');
        if (btn) menuAction(btn.getAttribute('data-menu'));
      });
    }
    if (ctx.expandBtn) ctx.expandBtn.addEventListener('click', function () { if (current) expandAll(current); });
    if (ctx.collapseBtn) ctx.collapseBtn.addEventListener('click', function () { if (current) collapseAll(current); });
  }

  window.DBSchemaTree = {
    render: render,
    bind: bind,
    expandAll: expandAll,
    collapseAll: collapseAll,
    hideMenu: hideMenu
  };
})();
