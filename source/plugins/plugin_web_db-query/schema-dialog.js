/* schema-dialog.js — 表结构详情弹窗（列 / 索引 / 外键 / 触发器 + 列结构编辑） */
(function () {
  'use strict';

  var current = null;   // { table, ctx, tab, edit, draft, undo, busy }

  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function quote(name) { return '`' + String(name || '').replace(/`/g, '``') + '`'; }
  function pgQuote(name) { return '"' + String(name || '').replace(/"/g, '""') + '"'; }
  function q(name) { return (current && current.ctx && (current.ctx.type === 'postgres' || current.ctx.type === 'sqlite') ? pgQuote : quote)(name); }
  function dash(v) { return v === null || v === undefined || v === '' ? '<span class="sd-empty">—</span>' : esc(v); }
  function str(v) { return String(v === null || v === undefined ? '' : v); }
  function isPg() { return !!(current && current.ctx && current.ctx.type === 'postgres'); }
  function toast(text, level) {
    var ctx = current && current.ctx;
    if (ctx && typeof ctx.onToast === 'function') ctx.onToast(text, level || 'info');
  }

  function badges(col) {
    var out = '';
    if (col.key === 'PRI') out += '<span class="dbt-badge pk" title="主键">PK</span>';
    else if (col.key === 'UNI') out += '<span class="dbt-badge uq" title="唯一键">UQ</span>';
    else if (col.key === 'MUL') out += '<span class="dbt-badge idx" title="索引">IDX</span>';
    if (/auto_increment/i.test(col.extra || '')) out += '<span class="dbt-badge ai" title="自增">AI</span>';
    return out || '<span class="sd-empty">—</span>';
  }

  function table(head, rows, emptyText) {
    if (!rows.length) return '<div class="sd-none">' + esc(emptyText) + '</div>';
    return '<table class="sd-table"><thead><tr>' + head.map(function (h) {
      return '<th' + (h.cls ? ' class="' + h.cls + '"' : '') + '>' + esc(h.label) + '</th>';
    }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table>';
  }

  function columnsPane(t) {
    var rows = (t.columns || []).map(function (c, i) {
      return '<tr><td class="sd-num">' + (i + 1) + '</td>'
        + '<td class="sd-name">' + esc(c.name) + '<span class="sd-badges">' + badges(c) + '</span></td>'
        + '<td class="sd-type">' + dash(c.type) + '</td>'
        + '<td>' + (c.nullable ? '<span class="sd-yes">是</span>' : '<span class="sd-no">否</span>') + '</td>'
        + '<td class="sd-mono">' + dash(c.default) + '</td>'
        + '<td class="sd-mono">' + dash(c.extra) + '</td>'
        + '<td class="sd-comment">' + dash(c.comment) + '</td></tr>';
    });
    return table([
      { label: '#', cls: 'sd-col-idx' }, { label: '字段名' }, { label: '类型' },
      { label: '可空' }, { label: '默认值' }, { label: '额外' }, { label: '注释' }
    ], rows, '没有列信息');
  }

  /* ---------- 列结构编辑 ---------- */

  function origMap() {
    var map = {};
    (current.table.columns || []).forEach(function (c) { map[c.name] = c; });
    return map;
  }
  function cloneDraft(t) {
    return (t.columns || []).map(function (c) {
      return {
        orig: c.name, name: str(c.name), type: str(c.type), nullable: !!c.nullable,
        default: str(c.default), comment: str(c.comment), extra: str(c.extra), key: str(c.key)
      };
    });
  }
  function snapshot() { return JSON.stringify(current.draft); }
  function pushUndo(snap) {
    if (snap === undefined) snap = snapshot();
    current.undo.push(snap);
    if (current.undo.length > 100) current.undo.shift();
  }
  function restore(snap) { current.draft = JSON.parse(snap); }

  var EDIT_FIELDS = ['name', 'type', 'nullable', 'default', 'comment'];

  /* ---------- 类型关键字下拉候选 ---------- */
  var MYSQL_TYPES = [
    { t: 'INT', d: '整数' }, { t: 'BIGINT', d: '长整数' }, { t: 'SMALLINT', d: '短整数' },
    { t: 'TINYINT', d: '微整数' }, { t: 'MEDIUMINT', d: '中等整数' },
    { t: 'DECIMAL(10,2)', d: '精确小数' }, { t: 'FLOAT', d: '单精度浮点' },
    { t: 'DOUBLE', d: '双精度浮点' }, { t: 'BIT(1)', d: '位' },
    { t: 'VARCHAR(255)', d: '变长字符串' }, { t: 'CHAR(32)', d: '定长字符串' },
    { t: 'TEXT', d: '文本' }, { t: 'MEDIUMTEXT', d: '中等文本' }, { t: 'LONGTEXT', d: '长文本' },
    { t: 'ENUM(\'a\',\'b\')', d: '枚举' }, { t: 'SET(\'a\',\'b\')', d: '集合' },
    { t: 'DATE', d: '日期' }, { t: 'DATETIME', d: '日期时间' }, { t: 'TIMESTAMP', d: '时间戳' },
    { t: 'TIME', d: '时间' }, { t: 'YEAR', d: '年份' },
    { t: 'JSON', d: 'JSON 数据' }, { t: 'BOOLEAN', d: '布尔（TINYINT(1)）' },
    { t: 'BLOB', d: '二进制' }, { t: 'VARBINARY(255)', d: '变长二进制' }
  ];
  var PG_TYPES = [
    { t: 'integer', d: '整数' }, { t: 'bigint', d: '长整数' }, { t: 'smallint', d: '短整数' },
    { t: 'serial', d: '自增整数' }, { t: 'bigserial', d: '自增长整数' },
    { t: 'numeric(10,2)', d: '精确小数' }, { t: 'real', d: '单精度浮点' },
    { t: 'double precision', d: '双精度浮点' }, { t: 'boolean', d: '布尔' },
    { t: 'text', d: '文本' }, { t: 'varchar(255)', d: '变长字符串' }, { t: 'char(32)', d: '定长字符串' },
    { t: 'date', d: '日期' }, { t: 'timestamp', d: '时间戳' }, { t: 'timestamptz', d: '带时区时间戳' },
    { t: 'time', d: '时间' }, { t: 'interval', d: '时间间隔' },
    { t: 'json', d: 'JSON 数据' }, { t: 'jsonb', d: '二进制 JSON' },
    { t: 'uuid', d: 'UUID' }, { t: 'bytea', d: '二进制' },
    { t: 'inet', d: 'IP 地址' }, { t: 'cidr', d: '网段' }, { t: 'macaddr', d: 'MAC 地址' }
  ];
  var typeSuggest = { el: null, open: false, items: [], active: -1, input: null };

  function typeOptions() { return isPg() ? PG_TYPES : MYSQL_TYPES; }
  function filterTypes(keyword) {
    var q = str(keyword).trim().toLowerCase();
    if (!q) return typeOptions().slice();
    var prefix = [], contains = [];
    typeOptions().forEach(function (opt) {
      var t = opt.t.toLowerCase();
      if (t.indexOf(q) === 0) prefix.push(opt);
      else if (t.indexOf(q) > 0 || opt.d.indexOf(q) >= 0) contains.push(opt);
    });
    return prefix.concat(contains);
  }
  function ensureTypeSuggest() {
    if (typeSuggest.el) return typeSuggest.el;
    var el = document.createElement('div');
    el.id = 'schemaTypeSuggest';
    el.className = 'sd-suggest';
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', '字段类型候选');
    el.addEventListener('mousedown', function (e) {
      var item = e.target.closest('[data-sd-type-option]');
      if (!item) return;
      // 阻止输入框失焦，保证点击候选项时还能拿到当前行
      e.preventDefault();
      pickTypeSuggest(Number(item.getAttribute('data-sd-type-option')));
    });
    el.addEventListener('mousemove', function (e) {
      var item = e.target.closest('[data-sd-type-option]');
      if (!item) return;
      var idx = Number(item.getAttribute('data-sd-type-option'));
      if (idx !== typeSuggest.active) setTypeSuggestActive(idx, false);
    });
    var host = $('schemaDialogModal') || document.body;
    host.appendChild(el);
    typeSuggest.el = el;
    return el;
  }
  function hideTypeSuggest() {
    if (typeSuggest.el) {
      typeSuggest.el.classList.remove('open');
      typeSuggest.el.innerHTML = '';
    }
    typeSuggest.open = false;
    typeSuggest.items = [];
    typeSuggest.active = -1;
    typeSuggest.input = null;
  }
  function setTypeSuggestActive(idx, scroll) {
    typeSuggest.active = idx;
    var el = typeSuggest.el;
    if (!el) return;
    Array.prototype.forEach.call(el.querySelectorAll('[data-sd-type-option]'), function (node, i) {
      node.classList.toggle('active', i === idx);
    });
    if (scroll && idx >= 0) {
      var node = el.querySelector('[data-sd-type-option="' + idx + '"]');
      if (node && node.scrollIntoView) node.scrollIntoView({ block: 'nearest' });
    }
  }
  function showTypeSuggest(input, showAll) {
    if (!current || !current.edit || current.busy || !input) { hideTypeSuggest(); return; }
    // 聚焦时展示全部候选；输入关键字后按前缀优先过滤
    var items = showAll ? typeOptions().slice() : filterTypes(input.value);
    if (!items.length) { hideTypeSuggest(); return; }
    var el = ensureTypeSuggest();
    typeSuggest.items = items;
    var cur = input.value.trim().toLowerCase();
    var active = cur
      ? items.findIndex(function (opt) { return opt.t.toLowerCase() === cur; })
      : -1;
    if (!showAll && active < 0 && items.length) active = 0;
    typeSuggest.active = active;
    typeSuggest.input = input;
    typeSuggest.open = true;
    el.innerHTML = items.map(function (opt, i) {
      return '<div class="sd-suggest-item' + (i === active ? ' active' : '') + '" role="option" data-sd-type-option="' + i + '">'
        + '<span class="sd-suggest-type">' + esc(opt.t) + '</span>'
        + '<span class="sd-suggest-desc">' + esc(opt.d) + '</span></div>';
    }).join('');
    el.classList.add('open');
    var rect = input.getBoundingClientRect();
    var width = Math.max(rect.width, 230);
    var left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    el.style.width = width + 'px';
    el.style.left = left + 'px';
    var height = el.offsetHeight || 220;
    var top = rect.bottom + 4;
    if (top + height > window.innerHeight - 8 && rect.top - height - 4 >= 8) top = rect.top - height - 4;
    el.style.top = Math.max(8, top) + 'px';
    if (active >= 0) {
      var node = el.querySelector('[data-sd-type-option="' + active + '"]');
      if (node) el.scrollTop = Math.max(0, node.offsetTop - el.clientHeight / 2 + node.offsetHeight / 2);
    }
  }
  function applyTypeValue(input, value) {
    if (!current || !current.edit || current.busy || !input) return;
    var d = current.draft[Number(input.getAttribute('data-sd-index'))];
    if (!d) return;
    if (current.snapshotBefore !== null && current.snapshotBefore !== undefined
      && current.snapshotBefore !== snapshot()) pushUndo(current.snapshotBefore);
    current.snapshotBefore = null;
    d.type = value;
    input.value = value;
    hideTypeSuggest();
    refreshEditUi();
    input.focus();
    try { input.setSelectionRange(value.length, value.length); } catch (e) {}
  }
  function pickTypeSuggest(idx) {
    var opt = typeSuggest.items[idx];
    var input = typeSuggest.input;
    if (!opt || !input) return;
    applyTypeValue(input, opt.t);
  }
  function handleTypeSuggestKey(e) {
    if (!typeSuggest.open || !typeSuggest.items.length) return false;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setTypeSuggestActive((typeSuggest.active + 1) % typeSuggest.items.length, true);
      return true;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      var n = typeSuggest.items.length;
      setTypeSuggestActive(typeSuggest.active <= 0 ? n - 1 : typeSuggest.active - 1, true);
      return true;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      if (typeSuggest.active >= 0 && typeSuggest.active < typeSuggest.items.length) {
        e.preventDefault();
        pickTypeSuggest(typeSuggest.active);
        return true;
      }
      hideTypeSuggest();
      return false;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      hideTypeSuggest();
      return true;
    }
    return false;
  }
  function colChanged(d, o) {
    if (!o) return true;
    return EDIT_FIELDS.some(function (f) {
      return f === 'nullable' ? (!!d.nullable !== !!o.nullable) : (str(d[f]) !== str(o[f]));
    });
  }
  function lit(v, pg) {
    var s = str(v);
    return "'" + (pg ? s.replace(/'/g, "''") : s.replace(/\\/g, '\\\\').replace(/'/g, "''")) + "'";
  }
  function defaultLiteral(v) {
    var s = str(v).trim();
    if (!s) return '';
    if (/^(NULL|CURRENT_TIMESTAMP(\(\))?|NOW\(\)|TRUE|FALSE|CURRENT_DATE|CURRENT_TIME|LOCALTIME|LOCALTIMESTAMP)$/i.test(s)) return s;
    if (/^-?\d+(\.\d+)?$/.test(s) || /^0x[0-9a-f]+$/i.test(s)) return s;
    // PostgreSQL 常见序列默认值 nextval('...'::regclass) 等函数表达式，原样保留（拒绝语句分隔/注释）
    if (isPg() && /^[A-Za-z_][A-Za-z0-9_.]*\s*\([\s\S]*\)$/.test(s) && !/;|--|\/\*|\*\//.test(s)) return s;
    return lit(s, isPg());
  }

  function validateDraft() {
    var seen = {};
    for (var i = 0; i < current.draft.length; i++) {
      var d = current.draft[i];
      var name = str(d.name).trim();
      if (!name) return '第 ' + (i + 1) + ' 行字段名为空';
      if (seen[name.toLowerCase()]) return '字段名重复：' + name;
      seen[name.toLowerCase()] = true;
      var type = str(d.type).trim();
      if (!type) return '字段 ' + name + ' 缺少类型';
      if (/;|--|\/\*|\*\/|`|"/.test(type)) return '字段 ' + name + ' 的类型含非法字符';
    }
    return '';
  }

  function columnDef(d, o) {
    var pg = isPg();
    var s = q(str(d.name).trim()) + ' ' + str(d.type).trim();
    s += d.nullable ? (pg ? '' : ' NULL') : ' NOT NULL';
    var def = defaultLiteral(d.default);
    if (def) s += ' DEFAULT ' + def;
    else if (o && str(o.default)) s += ' DEFAULT NULL'; // 显式清空原默认值
    if (pg) return s;
    if (/auto_increment/i.test(d.extra || '')) s += ' AUTO_INCREMENT';
    if (str(d.comment)) s += ' COMMENT ' + lit(d.comment, false);
    return s;
  }

  // 返回依序执行的 ALTER 语句数组；只在编辑模式下调用
  function buildAlterSql() {
    var t = current.table, draft = current.draft, pg = isPg();
    var orig = origMap(), present = {}, sql = [];
    var prefix = 'ALTER TABLE ' + q(t.name) + ' ';
    draft.forEach(function (d) { if (d.orig) present[d.orig] = true; });

    draft.forEach(function (d) {
      if (!d.orig) return;
      var o = orig[d.orig];
      if (!o || !colChanged(d, o)) return;
      var name = str(d.name).trim();
      if (!pg) {
        sql.push(prefix + 'CHANGE COLUMN ' + q(o.name) + ' ' + columnDef(d, o) + ';');
        return;
      }
      if (name !== o.name) sql.push(prefix + 'RENAME COLUMN ' + q(o.name) + ' TO ' + q(name) + ';');
      if (str(d.type).trim() !== str(o.type)) sql.push(prefix + 'ALTER COLUMN ' + q(name) + ' TYPE ' + str(d.type).trim() + ';');
      if (!!d.nullable !== !!o.nullable) sql.push(prefix + 'ALTER COLUMN ' + q(name) + (d.nullable ? ' DROP NOT NULL' : ' SET NOT NULL') + ';');
      if (str(d.default) !== str(o.default)) {
        var def = defaultLiteral(d.default);
        sql.push(prefix + 'ALTER COLUMN ' + q(name) + (def ? ' SET DEFAULT ' + def : ' DROP DEFAULT') + ';');
      }
      if (str(d.comment) !== str(o.comment)) {
        sql.push('COMMENT ON COLUMN ' + q(t.name) + '.' + q(name) + ' IS ' + (str(d.comment) ? lit(d.comment, true) : 'NULL') + ';');
      }
    });

    draft.forEach(function (d) {
      if (d.orig) return;
      sql.push(prefix + 'ADD COLUMN ' + columnDef(d, null) + ';');
      if (pg && str(d.comment)) sql.push('COMMENT ON COLUMN ' + q(t.name) + '.' + q(str(d.name).trim()) + ' IS ' + lit(d.comment, true) + ';');
    });

    (t.columns || []).forEach(function (c) {
      if (!present[c.name]) sql.push(prefix + 'DROP COLUMN ' + q(c.name) + ';');
    });
    return sql;
  }

  function columnsEditPane() {
    var orig = origMap();
    var rows = current.draft.map(function (d, i) {
      var o = d.orig ? orig[d.orig] : null;
      var changed = colChanged(d, o);
      var cls = !d.orig ? 'sd-row-new' : (changed ? 'sd-row-changed' : '');
      function input(field, value, extra) {
        return '<input class="sd-input' + (field === 'nullable' ? '' : (o && str(d[field]) !== str(o[field]) ? ' changed' : '')) + '"'
          + ' type="text" data-sd-field="' + field + '" data-sd-index="' + i + '"'
          + ' value="' + esc(value) + '"' + (extra || '') + '>';
      }
      return '<tr class="' + cls + '" data-sd-row="' + i + '">'
        + '<td class="sd-num">' + (i + 1) + '</td>'
        + '<td>' + input('name', d.name, ' placeholder="字段名"')
        + (d.orig ? '<span class="sd-badges">' + badges(d) + '</span>' : '<span class="sd-new-tag">NEW</span>') + '</td>'
        + '<td>' + input('type', d.type, ' placeholder="输入或选择类型" autocomplete="off" spellcheck="false" aria-autocomplete="list"') + '</td>'
        + '<td><select class="sd-input" data-sd-field="nullable" data-sd-index="' + i + '">'
        + '<option value="1"' + (d.nullable ? ' selected' : '') + '>是</option>'
        + '<option value="0"' + (!d.nullable ? ' selected' : '') + '>否</option></select></td>'
        + '<td>' + input('default', d.default, ' placeholder="无"') + '</td>'
        + '<td>' + input('comment', d.comment, ' placeholder="注释"') + '</td>'
        + '<td><button class="sd-del-btn" type="button" data-sd-action="delcol" data-sd-index="' + i + '" title="删除该列">×</button></td>'
        + '</tr>';
    });
    rows.push('<tr class="sd-add-row"><td></td><td colspan="6">'
      + '<button class="sd-add-btn" type="button" data-sd-action="addcol">+ 新增列</button>'
      + '</td></tr>');
    return '<table class="sd-table edit-columns"><thead><tr>'
      + '<th class="sd-col-idx">#</th><th>字段名</th><th>类型</th><th>可空</th><th>默认值</th><th>注释</th><th></th>'
      + '</tr></thead><tbody>' + rows.join('') + '</tbody></table>';
  }

  function refreshDirtyMarks() {
    var body = $('schemaDialogBody');
    if (!body || !current || !current.edit || current.tab !== 'columns') return;
    var orig = origMap();
    Array.prototype.forEach.call(body.querySelectorAll('tr[data-sd-row]'), function (tr) {
      var d = current.draft[Number(tr.getAttribute('data-sd-row'))];
      if (!d) return;
      var o = d.orig ? orig[d.orig] : null;
      tr.className = !d.orig ? 'sd-row-new' : (colChanged(d, o) ? 'sd-row-changed' : '');
      Array.prototype.forEach.call(tr.querySelectorAll('[data-sd-field]'), function (el) {
        var f = el.getAttribute('data-sd-field');
        el.classList.toggle('changed', f !== 'nullable' && !!o && str(d[f]) !== str(o[f]));
      });
    });
  }

  function refreshEditUi() {
    if (!current || !current.edit) return;
    refreshDirtyMarks();
    var statements = buildAlterSql();
    var panel = $('schemaDialogSqlPanel');
    if (panel) panel.style.display = '';
    if ($('schemaDialogSqlCount')) $('schemaDialogSqlCount').textContent = String(statements.length);
    if ($('schemaDialogSql')) $('schemaDialogSql').textContent = statements.length
      ? statements.join('\n\n') : '（暂无修改）修改字段名、类型、可空、默认值或注释后自动在这里生成 ALTER 语句';
    var undo = $('btnSchemaUndo'), save = $('btnSchemaSave'), copy = $('btnSchemaCopySql');
    var err = validateDraft();
    if (undo) undo.disabled = current.busy || !current.undo.length;
    if (copy) copy.disabled = current.busy || !statements.length || !!err;
    if (save) save.disabled = current.busy || !statements.length || !!err;
    var hint = $('schemaDialogHint');
    if (hint) {
      hint.className = 'sd-hint' + (err ? ' warn' : '');
      hint.textContent = err ? err : (statements.length
        ? statements.length + ' 条待执行修改 · 撤销回退上一步（Ctrl+Z）· 保存才会写入数据库'
        : '直接修改上方字段属性；退出编辑丢弃未保存的修改');
    }
  }

  function setBusy(busy) {
    current.busy = !!busy;
    var box = $('schemaDialogEditActions');
    if (!box) return;
    var invalid = !!validateDraft();
    Array.prototype.forEach.call(box.querySelectorAll('button'), function (btn) {
      var action = btn.getAttribute('data-sd-action');
      btn.disabled = busy || (action === 'undo' && !current.undo.length)
        || ((action === 'save' || action === 'copysql') && (!buildAlterSql().length || invalid));
      if (action === 'save') btn.textContent = busy ? '保存中…' : '保存';
    });
  }

  function enterEdit() {
    if (!current || current.edit) return;
    var info = current.ctx || {};
    if (!info.editable) { toast(info.editReason || '当前表结构不支持编辑', 'err'); return; }
    if (!info.onSaveDdl) { toast('当前环境不支持保存表结构', 'err'); return; }
    current.edit = true;
    current.draft = cloneDraft(current.table);
    current.undo = [];
    current.busy = false;
    current.tab = 'columns';
    current.snapshotBefore = null;
    render();
    var first = $('schemaDialogBody').querySelector('input[data-sd-field="name"]');
    if (first) first.focus();
  }
  function exitEdit(silent) {
    if (!current) return;
    current.edit = false;
    current.draft = null;
    current.undo = [];
    current.busy = false;
    current.snapshotBefore = null;
    render();
    if (!silent) toast('已退出编辑，未保存的修改已丢弃');
  }
  function undoEdit() {
    if (!current || !current.edit || current.busy) return;
    if (!current.undo.length) { toast('没有可撤销的修改'); return; }
    restore(current.undo.pop());
    current.snapshotBefore = null;
    render();
  }
  function addColumn() {
    if (!current || current.busy) return;
    pushUndo();
    current.draft.push({
      orig: null, name: '', type: isPg() ? 'text' : 'VARCHAR(255)',
      nullable: true, default: '', comment: '', extra: '', key: ''
    });
    render();
    var rows = $('schemaDialogBody').querySelectorAll('tr[data-sd-row]');
    var last = rows[rows.length - 1];
    if (last) {
      var el = last.querySelector('input[data-sd-field="name"]');
      if (el) el.focus();
    }
  }
  function deleteColumn(index) {
    if (!current || current.busy) return;
    if (!current.draft[index]) return;
    pushUndo();
    current.draft.splice(index, 1);
    render();
  }
  function preparedSql() {
    var err = validateDraft();
    if (err) { toast(err, 'err'); return null; }
    var statements = buildAlterSql();
    if (!statements.length) { toast('没有待保存的修改', 'info'); return null; }
    return statements;
  }
  function copyAlterSql() {
    if (!current || current.busy) return;
    var sql = preparedSql();
    if (!sql) return;
    var ctx = current.ctx || {};
    var text = sql.join('\n\n');
    if (typeof ctx.onCopyAlter === 'function') ctx.onCopyAlter(text);
    else if (typeof ctx.onCopy === 'function') ctx.onCopy(text, '修改 SQL 已复制');
  }
  function saveEdits() {
    if (!current || current.busy) return;
    var sql = preparedSql();
    if (!sql) return;
    var ctx = current.ctx || {};
    if (typeof ctx.onSaveDdl !== 'function') { toast('当前环境不支持保存表结构', 'err'); return; }
    var token = current;
    setBusy(true);
    Promise.resolve()
      .then(function () { return ctx.onSaveDdl(sql, token.table.name); })
      .then(function () { /* app.js 会刷新结构并重新打开弹窗 */ })
      .catch(function (e) {
        if (current === token) setBusy(false);
        toast('保存失败：' + (e && e.message ? e.message : String(e)), 'err');
      });
  }

  function indexesPane(t) {
    var rows = (t.indexes || []).map(function (ix) {
      var kind = ix.name === 'PRIMARY' ? '<span class="dbt-badge pk">PRIMARY</span>'
        : (ix.unique ? '<span class="dbt-badge uq">UNIQUE</span>' : '<span class="dbt-badge idx">INDEX</span>');
      return '<tr><td class="sd-name">' + esc(ix.name) + '</td><td>' + kind + '</td>'
        + '<td class="sd-mono">' + ((ix.columns || []).map(esc).join(', ') || '<span class="sd-empty">—</span>') + '</td></tr>';
    });
    return table([{ label: '索引名' }, { label: '类型' }, { label: '包含列' }], rows, '没有索引');
  }

  function foreignKeysPane(t) {
    var rows = (t.foreignKeys || []).map(function (fk) {
      return '<tr><td class="sd-name">' + esc(fk.name) + '</td>'
        + '<td class="sd-mono">' + dash(fk.column) + '</td>'
        + '<td class="sd-mono">' + (fk.refTable ? esc(fk.refTable) + (fk.refColumn ? '.' + esc(fk.refColumn) : '') : '<span class="sd-empty">—</span>') + '</td></tr>';
    });
    return table([{ label: '约束名' }, { label: '本表列' }, { label: '引用表.列' }], rows, '没有外键');
  }

  function triggersPane(t) {
    var rows = (t.triggers || []).map(function (tg) {
      return '<tr><td class="sd-name">' + esc(tg.name) + '</td>'
        + '<td>' + dash(tg.timing) + '</td><td>' + dash(tg.event) + '</td></tr>';
    });
    return table([{ label: '触发器' }, { label: '时机' }, { label: '事件' }], rows, '没有触发器');
  }

  var PANES = {
    columns: { label: '列', render: columnsPane },
    indexes: { label: '索引', render: indexesPane },
    foreignKeys: { label: '外键', render: foreignKeysPane },
    triggers: { label: '触发器', render: triggersPane }
  };
  function count(t, key) {
    if (key === 'columns') return current && current.edit && key === 'columns' ? current.draft.length : (t.columns || []).length;
    if (key === 'indexes') return (t.indexes || []).length;
    if (key === 'foreignKeys') return (t.foreignKeys || []).length;
    return (t.triggers || []).length;
  }

  function render() {
    if (!current) return;
    hideTypeSuggest();
    var t = current.table, ctx = current.ctx || {};
    $('schemaDialogTitle').textContent = (current.edit ? '编辑表结构 · ' : (t.type === 'view' ? '视图结构 · ' : '表结构 · ')) + t.name;
    $('schemaDialogSubtitle').textContent = [ctx.connectionName, ctx.database || '当前数据库']
      .filter(Boolean).join(' / ') + (t.comment ? '  ·  ' + t.comment : '');

    var facts = [
      { label: '对象类型', value: t.type === 'view' ? '视图' : '表' },
      { label: '列数', value: String(count(t, 'columns')) },
      { label: '索引', value: String((t.indexes || []).length) },
      { label: '外键', value: String((t.foreignKeys || []).length) },
      { label: '存储引擎', value: t.engine || '—' },
      { label: '估计行数', value: t.rows === null || t.rows === undefined ? '—' : Number(t.rows).toLocaleString('en-US') }
    ];
    $('schemaDialogSummary').innerHTML = facts.map(function (f) {
      return '<div class="sd-fact"><span class="sd-fact-label">' + esc(f.label) + '</span>'
        + '<span class="sd-fact-value">' + esc(f.value) + '</span></div>';
    }).join('');

    $('schemaDialogTabs').innerHTML = Object.keys(PANES).map(function (k) {
      return '<button type="button" class="sd-tab' + (current.tab === k ? ' active' : '') + '" data-sd-tab="' + k + '">'
        + esc(PANES[k].label) + '<span class="sd-tab-count">' + count(t, k) + '</span></button>';
    }).join('');
    $('schemaDialogBody').innerHTML = (current.edit && current.tab === 'columns')
      ? columnsEditPane() : PANES[current.tab].render(t);

    var editBtn = $('btnSchemaEdit');
    if (editBtn) {
      editBtn.style.display = (!current.edit && ctx.editable) ? '' : 'none';
      editBtn.title = ctx.editReason || '编辑字段属性并生成 ALTER TABLE 语句';
    }
    if ($('schemaDialogActions')) $('schemaDialogActions').style.display = current.edit ? 'none' : '';
    if ($('schemaDialogEditActions')) $('schemaDialogEditActions').style.display = current.edit ? '' : 'none';
    if ($('schemaDialogSqlPanel')) $('schemaDialogSqlPanel').style.display = current.edit ? '' : 'none';
    var hint = $('schemaDialogHint');
    if (hint && !current.edit) {
      hint.className = 'sd-hint';
      hint.textContent = ctx.editable ? '数据来自 information_schema，点击「刷新结构」可重新加载；「编辑结构」可修改字段'
        : (ctx.editReason || '数据来自 information_schema，点击「刷新结构」可重新加载');
    }
    if (current.edit) {
      setBusy(!!current.busy);
      refreshEditUi();
    }
  }

  function open(table, ctx) {
    if (!table || !table.name) return;
    current = { table: table, ctx: ctx || {}, tab: 'columns', edit: false, draft: null, undo: [], busy: false, snapshotBefore: null };
    render();
    var overlay = $('schemaDialogModal');
    if (overlay) {
      overlay.classList.add('show');
      overlay.setAttribute('aria-hidden', 'false');
    }
  }

  function close() {
    hideTypeSuggest();
    current = null;
    var overlay = $('schemaDialogModal');
    if (overlay) {
      overlay.classList.remove('show');
      overlay.setAttribute('aria-hidden', 'true');
    }
  }

  function bind() {
    var overlay = $('schemaDialogModal');
    if (!overlay || overlay.getAttribute('data-sd-bound')) return;
    overlay.setAttribute('data-sd-bound', '1');
    overlay.addEventListener('click', function (e) {
      // 编辑表结构时误点弹窗外空白不关闭，避免丢失未保存的修改；查看态仍可点击空白关闭。
      if (e.target === overlay) {
        if (!(current && current.edit)) close();
        return;
      }
      var tab = e.target.closest('[data-sd-tab]');
      if (tab && current) { current.tab = tab.getAttribute('data-sd-tab'); render(); return; }
      var btn = e.target.closest('[data-sd-action]');
      if (!btn || !current) return;
      var action = btn.getAttribute('data-sd-action');
      var t = current.table, ctx = current.ctx;
      if (action === 'edit') enterEdit();
      else if (action === 'canceledit') exitEdit();
      else if (action === 'undo') undoEdit();
      else if (action === 'addcol') addColumn();
      else if (action === 'delcol') deleteColumn(Number(btn.getAttribute('data-sd-index')));
      else if (action === 'copysql') copyAlterSql();
      else if (action === 'save') saveEdits();
      else if (action === 'close') close();
      else if (action === 'select' && ctx.onSetSql) {
        ctx.onSetSql('SELECT * FROM ' + q(t.name) + ' LIMIT 100;');
        close();
      } else if (action === 'ddl' && ctx.onRunSql) {
        if (ctx.type === 'sqlite') {
          var lit = String(t.name || '').replace(/'/g, "''");
          ctx.onRunSql("SELECT sql FROM sqlite_master WHERE type = '" + (t.type === 'view' ? 'view' : 'table')
            + "' AND name = '" + lit + "';");
        } else if (t.type !== 'view') ctx.onRunSql('SHOW CREATE TABLE ' + q(t.name) + ';');
        else ctx.onRunSql('SHOW CREATE VIEW ' + q(t.name) + ';');
        close();
      } else if (action === 'refresh' && ctx.onRefresh) {
        ctx.onRefresh();
      } else if (action === 'copy' && ctx.onCopy) {
        var names = (t.columns || []).map(function (c) { return c.name; }).join(', ');
        ctx.onCopy(names);
      }
    });
    overlay.addEventListener('focusin', function (e) {
      if (!current || !current.edit || current.busy) return;
      var el = e.target.closest('[data-sd-field]');
      if (el) current.snapshotBefore = snapshot();
      if (el && el.getAttribute('data-sd-field') === 'type') showTypeSuggest(el, true);
      else hideTypeSuggest();
    });
    overlay.addEventListener('focusout', function (e) {
      var el = e.target.closest && e.target.closest('[data-sd-field="type"]');
      if (!el) return;
      setTimeout(function () {
        if (!typeSuggest.open) return;
        var active = document.activeElement;
        if (active !== typeSuggest.input) hideTypeSuggest();
      }, 0);
    });
    overlay.addEventListener('input', function (e) {
      if (!current || !current.edit || current.busy) return;
      var el = e.target.closest('[data-sd-field]');
      if (!el) return;
      var d = current.draft[Number(el.getAttribute('data-sd-index'))];
      if (!d) return;
      var f = el.getAttribute('data-sd-field');
      d[f] = f === 'nullable' ? el.value === '1' : el.value;
      refreshEditUi();
      if (f === 'type') showTypeSuggest(el, false);
    });
    var body = $('schemaDialogBody');
    if (body) body.addEventListener('scroll', function () { if (typeSuggest.open) hideTypeSuggest(); }, true);
    window.addEventListener('resize', function () { if (typeSuggest.open) hideTypeSuggest(); });
    overlay.addEventListener('change', function (e) {
      if (!current || !current.edit || current.busy) return;
      var el = e.target.closest('[data-sd-field]');
      if (!el) return;
      if (current.snapshotBefore !== null && current.snapshotBefore !== undefined
        && current.snapshotBefore !== snapshot()) pushUndo(current.snapshotBefore);
      current.snapshotBefore = null;
      refreshEditUi();
    });
    document.addEventListener('keydown', function (e) {
      if (handleTypeSuggestKey(e)) return;
      if (current && current.edit && (e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'z') {
        e.preventDefault(); undoEdit(); return;
      }
      if (e.key === 'Escape' && current) {
        e.preventDefault();
        if (current.edit && !current.busy) exitEdit(true);
        else close();
      }
    });
  }

  window.DBSchemaDialog = {
    open: open, close: close, bind: bind,
    // 供自动化测试/调试用的纯逻辑入口
    _test: {
      buildAlterSql: buildAlterSql, validateDraft: validateDraft, cloneDraft: cloneDraft,
      filterTypes: filterTypes, typeOptions: typeOptions,
      enterEdit: enterEdit, draft: function () { return current && current.draft; }
    }
  };
})();
