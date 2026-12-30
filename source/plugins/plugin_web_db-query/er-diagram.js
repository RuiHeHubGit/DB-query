/* er-diagram.js — 关系型数据库 ER 图（外键关系图） */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var HEADER_H = 38;
  var ROW_H = 22;
  var NODE_R = 8;
  var MIN_W = 208;
  var MAX_W = 360;
  var GAP_X = 56;
  var GAP_Y = 46;
  var COMP_GAP = 72;
  var MARGIN = 40;
  var CLEAR = 12;
  var STUB = 18;
  var CORNER_R = 9;

  var st = {
    inited: false,
    open: false,
    loading: false,
    error: '',
    tables: [],
    allRels: [],
    model: [],
    rels: [],
    routes: [],
    bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    fonts: null,
    colors: null,
    selected: '',
    focus: '',
    onlyRelated: false,
    showViews: true,
    view: { x: 0, y: 0, k: 1 },
    options: { database: '', connectionName: '', connectionType: '' },
    cb: { onRefresh: null, onClose: null, onShowStructure: null, onToast: null },
    drag: null,
    pan: null,
    initedBound: false,
    rafToken: 0
  };

  function $(id) { return document.getElementById(id); }
  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function r2(v) { return Math.round(v * 100) / 100; }
  function r3(v) { return Math.round(v * 1000) / 1000; }

  function escXml(value) {
    return str(value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(message, level) {
    if (st.cb.onToast) st.cb.onToast(message, level || 'info');
  }

  /* ---------- 文本测量与截断 ---------- */
  var measureCanvas = null;
  var measureCtx = null;

  function textW(text, font) {
    if (!measureCtx) {
      measureCanvas = document.createElement('canvas');
      measureCtx = measureCanvas.getContext('2d');
    }
    measureCtx.font = font;
    return measureCtx.measureText(str(text)).width;
  }

  function fitText(text, maxW, font) {
    var s = str(text);
    if (maxW <= 8) return '';
    if (textW(s, font) <= maxW) return s;
    var out = s;
    while (out.length > 1 && textW(out + '…', font) > maxW) out = out.slice(0, -1);
    return out + '…';
  }

  function measureFonts() {
    var all = getComputedStyle(document.documentElement);
    var body = getComputedStyle(document.body);
    var sans = (body && body.fontFamily) || '"Segoe UI", "Microsoft YaHei UI", sans-serif';
    var mono = all.getPropertyValue('--mono');
    mono = mono ? String(mono).trim() : '';
    if (!mono) mono = '"JetBrains Mono", Consolas, monospace';
    return {
      sans: sans,
      mono: mono,
      table: '600 12.5px ' + sans,
      comment: '10.5px ' + sans,
      col: '11.5px ' + mono,
      type: '10.5px ' + mono,
      badge: '700 8px ' + sans
    };
  }

  /* ---------- 主题颜色 ---------- */
  function readColors() {
    var cs = getComputedStyle(document.documentElement);
    function cv(name, fallback) {
      var v = cs.getPropertyValue(name);
      v = v ? String(v).trim() : '';
      return v || fallback;
    }
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var accent = cv('--accent', '#3b6df6');
    var accentSoft = cv('--accent-soft', '#eaf1ff');
    return {
      dark: dark,
      bg: cv('--bg', '#f4f6fb'),
      panel: cv('--panel', '#ffffff'),
      panel2: cv('--panel-2', '#f8faff'),
      panel3: cv('--panel-3', '#eef3fb'),
      border: cv('--border', '#e2e8f2'),
      borderStrong: cv('--border-strong', '#cfd8e8'),
      text: cv('--text', '#182033'),
      text2: cv('--text-2', '#65708a'),
      text3: cv('--text-3', '#6f7b93'),
      accent: accent,
      accentSoft: accentSoft,
      headerBg: accentSoft,
      viewHeaderBg: cv('--panel-3', '#eef3fb'),
      edge: dark ? '#7f90ab' : '#8a97ae',
      rowLine: cv('--border', '#e2e8f2'),
      shadow: dark ? 'rgba(0,0,0,.4)' : 'rgba(24,44,84,.10)',
      pkBg: dark ? '#3d3019' : '#fff1d4',
      pkFg: dark ? '#f0c36a' : '#976214',
      fkBg: accentSoft,
      fkFg: accent
    };
  }

  /* ---------- 数据规范化 ---------- */
  function normalizeTable(raw) {
    raw = raw || {};
    var cols = (Array.isArray(raw.columns) ? raw.columns : []).map(function (c) {
      c = c || {};
      return {
        name: str(c.name || c.column_name),
        type: str(c.type || c.column_type),
        comment: str(c.comment || c.column_comment),
        key: str(c.key || c.column_key).toUpperCase(),
        nullable: c.nullable === undefined ? true : !!c.nullable
      };
    }).filter(function (c) { return !!c.name; });

    var fks = (Array.isArray(raw.foreignKeys) ? raw.foreignKeys : []).map(function (f) {
      f = f || {};
      var col = str(f.column || f.fromColumn || f.column_name || (Array.isArray(f.columns) ? f.columns[0] : ''));
      var refTable = str(f.refTable || f.ref_table || f.referencedTable || f.referenced_table_name || f.refTableName || f.references);
      var refCol = str(f.refColumn || f.ref_column || f.referencedColumn || f.referenced_column_name || f.refColumnName);
      return {
        name: str(f.name || f.constraint_name || f.constraintName || ''),
        column: col,
        refTable: refTable,
        refColumn: refCol
      };
    }).filter(function (f) { return !!f.column && !!f.refTable; });

    return {
      name: str(raw.name || raw.table_name),
      comment: str(raw.comment || raw.table_comment),
      type: String(raw.type || '').toLowerCase() === 'view' ? 'view' : 'table',
      columns: cols,
      foreignKeys: fks
    };
  }

  function buildRels(tables, byName) {
    var seen = {};
    var rels = [];
    tables.forEach(function (t) {
      t.foreignKeys.forEach(function (fk) {
        var target = byName[fk.refTable];
        if (!target) return; // 被引用的表不在当前范围内（视图隐藏 / 被过滤）
        var toCol = fk.refColumn;
        if (!toCol) {
          var pk = null;
          (target.columns || []).forEach(function (c) { if (!pk && c.key === 'PRI') pk = c; });
          toCol = pk ? pk.name : (target.columns[0] ? target.columns[0].name : '');
        }
        var key = t.name + '|' + fk.column + '|' + target.name + '|' + toCol;
        if (seen[key]) return;
        seen[key] = 1;
        rels.push({ from: t.name, fromCol: fk.column, to: target.name, toCol: toCol, name: fk.name });
      });
    });
    return rels;
  }

  /* ---------- 节点尺寸计算 ---------- */
  function geomFor(t, fonts) {
    var cols = t.columns || [];
    var fkCols = {};
    (t.foreignKeys || []).forEach(function (f) { if (f.column) fkCols[f.column] = 1; });
    var anyPk = cols.some(function (c) { return c.key === 'PRI'; });
    var anyFk = cols.some(function (c) { return !!fkCols[c.name]; });
    var pkZone = anyPk ? 23 : 0;
    var fkZone = anyFk ? 23 : 0;
    var nameX = 11 + pkZone + fkZone;

    var maxNameW = 0;
    var maxTypeW = 0;
    cols.forEach(function (c) {
      maxNameW = Math.max(maxNameW, textW(c.name, fonts.col));
      maxTypeW = Math.max(maxTypeW, textW(c.type || '', fonts.type));
    });
    maxTypeW = Math.min(maxTypeW, 124);

    var viewPad = t.type === 'view' ? 38 : 0;
    var headNameW = textW(t.name, fonts.table) + 24 + viewPad;
    var headCommentW = t.comment ? textW(t.comment, fonts.comment) + 24 + viewPad : 0;
    var need = Math.max(MIN_W, nameX + Math.max(maxNameW, 64) + 12 + (maxTypeW ? maxTypeW + 12 : 0), headNameW, headCommentW);
    var w = Math.max(MIN_W, Math.min(MAX_W, Math.ceil(need)));

    var colIndex = {};
    cols.forEach(function (c, i) { if (colIndex[c.name] === undefined) colIndex[c.name] = i; });
    var h = HEADER_H + Math.max(cols.length, 1) * ROW_H + 6;
    return { w: w, h: h, nameX: nameX, anyPk: anyPk, anyFk: anyFk, fkCols: fkCols, colIndex: colIndex };
  }

  /* ---------- 自动布局（网格拓扑优化：紧凑、防重叠、优先不交叉） ---------- */
  var W_LEN = 1.0;
  var W_BEND = 220;
  var W_CROSS = 4200;
  var W_THROUGH = 2400;
  var W_ASPECT = 520;
  var TARGET_ASPECT = 1.5;
  var SHELF_W = 1500;
  var BEND_COST = 26;
  var CROSS_COST = 560;
  var OVERLAP_COST = 1600;

  function makeRng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function segIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
    var d1 = (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
    var d2 = (x2 - x1) * (y4 - y1) - (y2 - y1) * (x4 - x1);
    var d3 = (x4 - x3) * (y1 - y3) - (y4 - y3) * (x1 - x3);
    var d4 = (x4 - x3) * (y2 - y3) - (y4 - y3) * (x2 - x3);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }

  function segHitsRect(x1, y1, x2, y2, rx1, ry1, rx2, ry2) {
    var t0 = 0, t1 = 1, dx = x2 - x1, dy = y2 - y1;
    function clip(p, q) {
      if (Math.abs(p) < 1e-9) return q > 0;
      var r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
      return true;
    }
    if (!clip(-dx, x1 - rx1)) return false;
    if (!clip(dx, rx2 - x1)) return false;
    if (!clip(-dy, y1 - ry1)) return false;
    if (!clip(dy, ry2 - y1)) return false;
    return t1 - t0 > 1e-4;
  }

  /* 布局评估：网格单元 -> 实际节点坐标 -> 交叉/穿表/长度/长宽比代价 */
  function evalGrid(pos, cols, rows, list, edges) {
    var n = list.length, i, e;
    var colW = [], rowH = [];
    for (i = 0; i < cols; i++) colW.push(0);
    for (i = 0; i < rows; i++) rowH.push(0);
    for (i = 0; i < n; i++) {
      var ci = pos[i] % cols, ri = (pos[i] - ci) / cols;
      if (list[i].w > colW[ci]) colW[ci] = list[i].w;
      if (list[i].h > rowH[ri]) rowH[ri] = list[i].h;
    }
    var colX = [], rowY = [], acc = 0, accY = 0, totalW = 0, totalH = 0;
    for (i = 0; i < cols; i++) {
      colX.push(acc);
      if (colW[i] > 0) { totalW = acc + colW[i]; acc += colW[i] + GAP_X; }
    }
    for (i = 0; i < rows; i++) {
      rowY.push(accY);
      if (rowH[i] > 0) { totalH = accY + rowH[i]; accY += rowH[i] + GAP_Y; }
    }
    var nx = [], ny = [], cx = [], cy = [];
    for (i = 0; i < n; i++) {
      var ci2 = pos[i] % cols, ri2 = (pos[i] - ci2) / cols;
      var x = colX[ci2] + (colW[ci2] - list[i].w) / 2;
      var y = rowY[ri2] + (rowH[ri2] - list[i].h) / 2;
      nx.push(x); ny.push(y); cx.push(x + list[i].w / 2); cy.push(y + list[i].h / 2);
    }
    var cost = 0;
    for (e = 0; e < edges.length; e++) {
      var ea = edges[e].a, eb = edges[e].b;
      var dx = Math.abs(cx[ea] - cx[eb]), dy = Math.abs(cy[ea] - cy[eb]);
      cost += (dx + dy) * W_LEN;
      if (dx > (list[ea].w + list[eb].w) / 2 + 4 && dy > (list[ea].h + list[eb].h) / 2 + 4) cost += W_BEND;
    }
    for (e = 0; e < edges.length; e++) {
      var a = edges[e].a, b = edges[e].b;
      for (var f = e + 1; f < edges.length; f++) {
        var c = edges[f].a, d = edges[f].b;
        if (a === c || a === d || b === c || b === d) continue;
        if (segIntersect(cx[a], cy[a], cx[b], cy[b], cx[c], cy[c], cx[d], cy[d])) cost += W_CROSS;
      }
    }
    for (e = 0; e < edges.length; e++) {
      var a2 = edges[e].a, b2 = edges[e].b;
      for (i = 0; i < n; i++) {
        if (i === a2 || i === b2) continue;
        if (segHitsRect(cx[a2], cy[a2], cx[b2], cy[b2],
          nx[i] - 8, ny[i] - 8, nx[i] + list[i].w + 8, ny[i] + list[i].h + 8)) cost += W_THROUGH;
      }
    }
    if (totalW > 0 && totalH > 0) cost += Math.abs(totalW / totalH - TARGET_ASPECT) * W_ASPECT;
    return cost;
  }

  function annealGrid(list, edges, cols, rows, initPos, seed) {
    var n = list.length, cells = cols * rows;
    var rng = makeRng(seed);
    var pos = initPos.slice();
    var owner = [];
    var i;
    for (i = 0; i < cells; i++) owner.push(-1);
    for (i = 0; i < n; i++) owner[pos[i]] = i;
    var cur = evalGrid(pos, cols, rows, list, edges);
    var best = cur, bestPos = pos.slice();
    var iters = Math.max(6000, Math.min(20000, Math.round(640000 / Math.max(1, edges.length + n))));
    var T0 = 2200, T1 = 3;
    for (var it = 0; it < iters; it++) {
      var T = T0 * Math.pow(T1 / T0, it / iters);
      var a = Math.floor(rng() * n);
      var cell = Math.floor(rng() * cells);
      var from = pos[a];
      if (from === cell) continue;
      var b = owner[cell];
      pos[a] = cell; owner[cell] = a;
      if (b >= 0) { pos[b] = from; owner[from] = b; } else { owner[from] = -1; }
      var nc = evalGrid(pos, cols, rows, list, edges);
      var delta = nc - cur;
      if (delta <= 0 || rng() < Math.exp(-delta / T)) {
        cur = nc;
        if (nc < best) { best = nc; bestPos = pos.slice(); }
      } else {
        pos[a] = from; owner[from] = a;
        if (b >= 0) { pos[b] = cell; owner[cell] = b; } else { owner[cell] = -1; }
      }
    }
    return { cost: best, pos: bestPos };
  }

  function bfsNodeOrder(list, edges) {
    var n = list.length, adj = [], i;
    for (i = 0; i < n; i++) adj.push([]);
    edges.forEach(function (e) {
      if (adj[e.a].indexOf(e.b) < 0) adj[e.a].push(e.b);
      if (adj[e.b].indexOf(e.a) < 0) adj[e.b].push(e.a);
    });
    var visited = [];
    for (i = 0; i < n; i++) visited.push(false);
    var order = [];
    var deg = adj.map(function (a) { return a.length; });
    while (order.length < n) {
      var start = -1;
      for (i = 0; i < n; i++) {
        if (visited[i]) continue;
        if (start < 0 || deg[i] > deg[start] || (deg[i] === deg[start] && list[i].name.localeCompare(list[start].name) < 0)) start = i;
      }
      visited[start] = true;
      var queue = [start];
      while (queue.length) {
        var u = queue.shift();
        order.push(u);
        adj[u].slice().sort(function (x, y) { return deg[y] - deg[x] || list[x].name.localeCompare(list[y].name); })
          .forEach(function (v) { if (!visited[v]) { visited[v] = true; queue.push(v); } });
      }
    }
    return order;
  }

  function placeGridResult(list, pos, cols, rows) {
    var n = list.length;
    var colW = [], rowH = [], i;
    for (i = 0; i < cols; i++) colW.push(0);
    for (i = 0; i < rows; i++) rowH.push(0);
    for (i = 0; i < n; i++) {
      var ci = pos[i] % cols, ri = (pos[i] - ci) / cols;
      if (list[i].w > colW[ci]) colW[ci] = list[i].w;
      if (list[i].h > rowH[ri]) rowH[ri] = list[i].h;
    }
    var colX = [], rowY = [], acc = 0, accY = 0, W = 0, H = 0;
    for (i = 0; i < cols; i++) {
      colX.push(acc);
      if (colW[i] > 0) { W = acc + colW[i]; acc += colW[i] + GAP_X; }
    }
    for (i = 0; i < rows; i++) {
      rowY.push(accY);
      if (rowH[i] > 0) { H = accY + rowH[i]; accY += rowH[i] + GAP_Y; }
    }
    var out = [];
    for (i = 0; i < n; i++) {
      var ci2 = pos[i] % cols, ri2 = (pos[i] - ci2) / cols;
      out.push({
        x: colX[ci2] + (colW[ci2] - list[i].w) / 2,
        y: rowY[ri2] + (rowH[ri2] - list[i].h) / 2
      });
    }
    return { w: W, h: H, pos: out, list: list };
  }

  function layoutComponent(comp, byName, rels) {
    var list = comp.map(function (name) { return byName[name]; });
    var n = list.length;
    if (n === 1) return { w: list[0].w, h: list[0].h, pos: [{ x: 0, y: 0 }], list: list };
    var idxByName = {};
    list.forEach(function (nd, i) { idxByName[nd.name] = i; });
    var edges = [];
    var seen = {};
    rels.forEach(function (r) {
      if (r.from === r.to) return;
      var ia = idxByName[r.from], ib = idxByName[r.to];
      if (ia === undefined || ib === undefined) return;
      var key = ia < ib ? ia + ':' + ib : ib + ':' + ia;
      if (seen[key]) return;
      seen[key] = 1;
      edges.push({ a: ia, b: ib });
    });

    var order = bfsNodeOrder(list, edges);
    var base = Math.sqrt(n * 1.3);
    var colOpts = [];
    [Math.floor(base), Math.round(base), Math.ceil(base) + 1].forEach(function (c) {
      c = Math.max(1, Math.min(n, c));
      if (colOpts.indexOf(c) < 0) colOpts.push(c);
    });

    var best = null;
    colOpts.forEach(function (cols, gi) {
      var rows = Math.ceil(n / cols);
      var cells = cols * rows;
      var init = new Array(n);
      for (var k = 0; k < n; k++) {
        var r = Math.floor(k / cols), c = k % cols;
        if (r % 2 === 1) c = cols - 1 - c;
        init[order[k]] = r * cols + c;
      }
      var rng = makeRng((0x9e3779b1 ^ (cols * 7919 + n * 104729)) >>> 0);
      for (var run = 0; run < 2; run++) {
        var startPos;
        if (run === 0) startPos = init.slice();
        else {
          startPos = [];
          var all = [];
          for (var ci = 0; ci < cells; ci++) all.push(ci);
          for (var si = all.length - 1; si > 0; si--) {
            var sj = Math.floor(rng() * (si + 1));
            var tmp = all[si]; all[si] = all[sj]; all[sj] = tmp;
          }
          for (var ii = 0; ii < n; ii++) startPos[order[ii]] = all[ii];
        }
        var res = annealGrid(list, edges, cols, rows, startPos, (0x51ed2701 + gi * 977 + run * 131) >>> 0);
        if (!best || res.cost < best.cost) best = { cost: res.cost, pos: res.pos, cols: cols, rows: rows };
      }
    });
    return placeGridResult(list, best.pos, best.cols, best.rows);
  }

  function computeLayout(tables, rels, fonts) {
    var nodes = tables.map(function (t) {
      var g = geomFor(t, fonts);
      return { name: t.name, table: t, w: g.w, h: g.h, x: 0, y: 0, geom: g, loop: false };
    });
    var byName = {};
    nodes.forEach(function (n) { byName[n.name] = n; });
    var validRels = rels.filter(function (r) { return byName[r.from] && byName[r.to]; });
    validRels.forEach(function (r) { if (r.from === r.to) byName[r.from].loop = true; });

    var adj = {};
    nodes.forEach(function (n) { adj[n.name] = []; });
    validRels.forEach(function (r) {
      if (r.from === r.to) return;
      if (adj[r.from].indexOf(r.to) < 0) adj[r.from].push(r.to);
      if (adj[r.to].indexOf(r.from) < 0) adj[r.to].push(r.from);
    });

    var visited = {};
    var comps = [];
    nodes.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (n) {
      if (visited[n.name]) return;
      var comp = [];
      var stack = [n.name];
      visited[n.name] = 1;
      while (stack.length) {
        var u = stack.pop();
        comp.push(u);
        (adj[u] || []).forEach(function (v) {
          if (!visited[v]) { visited[v] = 1; stack.push(v); }
        });
      }
      comps.push(comp);
    });

    var connected = [];
    var isolated = [];
    comps.forEach(function (c) { (c.length > 1 ? connected : isolated).push(c); });

    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function include(n) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w + (n.loop ? 68 : 0));
      maxY = Math.max(maxY, n.y + n.h);
    }

    var blocks = connected.map(function (comp) {
      return layoutComponent(comp, byName, validRels);
    });
    blocks.sort(function (a, b) { return (b.w * b.h) - (a.w * a.h) || a.list[0].name.localeCompare(b.list[0].name); });

    var cursorX = MARGIN, cursorY = MARGIN, rowH = 0;
    blocks.forEach(function (blk) {
      if (cursorX > MARGIN && cursorX + blk.w > MARGIN + SHELF_W) {
        cursorX = MARGIN;
        cursorY += rowH + COMP_GAP;
        rowH = 0;
      }
      blk.list.forEach(function (nd, i) {
        nd.x = Math.round(cursorX + blk.pos[i].x);
        nd.y = Math.round(cursorY + blk.pos[i].y);
        include(nd);
      });
      cursorX += blk.w + COMP_GAP;
      rowH = Math.max(rowH, blk.h);
    });
    if (blocks.length) cursorY += rowH + COMP_GAP;

    // 无外键关联的表按网格排布
    if (isolated.length) {
      var isoNames = [];
      isolated.forEach(function (c) { isoNames = isoNames.concat(c); });
      isoNames.sort(function (a, b) { return a.localeCompare(b); });
      var count = isoNames.length;
      var gridCols = Math.max(1, Math.min(5, Math.ceil(Math.sqrt(count * 1.4))));
      var gridRows = Math.ceil(count / gridCols);
      var cw = [], rh = [], ci, ri;
      for (ci = 0; ci < gridCols; ci++) cw.push(0);
      for (ri = 0; ri < gridRows; ri++) rh.push(0);
      isoNames.forEach(function (name, idx) {
        ci = idx % gridCols; ri = Math.floor(idx / gridCols);
        cw[ci] = Math.max(cw[ci], byName[name].w);
        rh[ri] = Math.max(rh[ri], byName[name].h);
      });
      var colX = [], rowY = [], ax = 0, ay = 0;
      for (ci = 0; ci < gridCols; ci++) { colX.push(ax); ax += cw[ci] + GAP_X; }
      for (ri = 0; ri < gridRows; ri++) { rowY.push(ay); ay += rh[ri] + GAP_Y; }
      isoNames.forEach(function (name, idx) {
        ci = idx % gridCols; ri = Math.floor(idx / gridCols);
        var nd = byName[name];
        nd.x = Math.round(MARGIN + colX[ci] + (cw[ci] - nd.w) / 2);
        nd.y = Math.round(cursorY + rowY[ri] + (rh[ri] - nd.h) / 2);
        include(nd);
      });
    }

    if (!isFinite(minX)) { minX = 0; minY = 0; maxX = 1; maxY = 1; }
    return { nodes: nodes, rels: validRels, bounds: { minX: minX, minY: minY, maxX: maxX, maxY: maxY } };
  }

  /* ---------- 连线几何（正交路由：直线优先、绕开节点、尽量不交叉） ---------- */
  function clampNum(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function colAnchorY(node, colName) {
    var idx = node.geom.colIndex[colName];
    if (idx === undefined) return node.y + HEADER_H / 2 + 2;
    return node.y + HEADER_H + idx * ROW_H + ROW_H / 2;
  }

  function edgePorts(rel, a, b) {
    var acx = a.x + a.w / 2, bcx = b.x + b.w / 2;
    var acy = a.y + a.h / 2, bcy = b.y + b.h / 2;
    var aSide, bSide, axis;
    if (b.x >= a.x + a.w + 2) { aSide = 'R'; bSide = 'L'; axis = 'h'; }
    else if (a.x >= b.x + b.w + 2) { aSide = 'L'; bSide = 'R'; axis = 'h'; }
    else if (b.y >= a.y + a.h + 2) { aSide = 'B'; bSide = 'T'; axis = 'v'; }
    else if (a.y >= b.y + b.h + 2) { aSide = 'T'; bSide = 'B'; axis = 'v'; }
    else if (Math.abs(bcx - acx) >= Math.abs(bcy - acy)) {
      if (bcx >= acx) { aSide = 'R'; bSide = 'L'; } else { aSide = 'L'; bSide = 'R'; }
      axis = 'h';
    } else {
      if (bcy >= acy) { aSide = 'B'; bSide = 'T'; } else { aSide = 'T'; bSide = 'B'; }
      axis = 'v';
    }
    var start, end;
    if (axis === 'h') {
      var ya = colAnchorY(a, rel.fromCol), yb = colAnchorY(b, rel.toCol);
      var lo = Math.max(a.y, b.y) + 11, hi = Math.min(a.y + a.h, b.y + b.h) - 11;
      var yA, yB;
      if (lo <= hi) { yA = yB = Math.round(clampNum((ya + yb) / 2, lo, hi)); }
      else {
        yA = Math.round(clampNum(ya, a.y + 11, a.y + a.h - 11));
        yB = Math.round(clampNum(yb, b.y + 11, b.y + b.h - 11));
      }
      start = { x: aSide === 'R' ? a.x + a.w : a.x, y: yA, dx: aSide === 'R' ? 1 : -1, dy: 0 };
      end = { x: bSide === 'L' ? b.x : b.x + b.w, y: yB, dx: bSide === 'L' ? -1 : 1, dy: 0 };
    } else {
      var lo2 = Math.max(a.x, b.x) + 12, hi2 = Math.min(a.x + a.w, b.x + b.w) - 12;
      var xA, xB;
      if (lo2 <= hi2) { xA = xB = Math.round(clampNum((acx + bcx) / 2, lo2, hi2)); }
      else { xA = Math.round(acx); xB = Math.round(bcx); }
      start = { x: xA, y: aSide === 'B' ? a.y + a.h : a.y, dx: 0, dy: aSide === 'B' ? 1 : -1 };
      end = { x: xB, y: bSide === 'T' ? b.y : b.y + b.h, dx: 0, dy: bSide === 'T' ? -1 : 1 };
    }
    return { start: start, end: end };
  }

  function segBlocked(x1, y1, x2, y2, nodes, pad, skipA, skipB) {
    var minx = Math.min(x1, x2), maxx = Math.max(x1, x2);
    var miny = Math.min(y1, y2), maxy = Math.max(y1, y2);
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n === skipA || n === skipB) continue;
      var rx1 = n.x - pad, rx2 = n.x + n.w + pad, ry1 = n.y - pad, ry2 = n.y + n.h + pad;
      if (miny === maxy) {
        if (miny > ry1 && miny < ry2 && maxx > rx1 && minx < rx2) return true;
      } else {
        if (minx > rx1 && minx < rx2 && maxy > ry1 && miny < ry2) return true;
      }
    }
    return false;
  }

  function crossingInfo(x1, y1, x2, y2, segs) {
    var cross = 0, overlap = 0;
    var horiz = Math.abs(y1 - y2) < 0.05;
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      var sHoriz = Math.abs(s.y1 - s.y2) < 0.05;
      if (horiz === sHoriz) {
        if (horiz) {
          if (Math.abs(y1 - s.y1) < 1.5) {
            var ov = Math.min(Math.max(x1, x2), Math.max(s.x1, s.x2)) - Math.max(Math.min(x1, x2), Math.min(s.x1, s.x2));
            if (ov > 1.5) overlap += ov;
          }
        } else if (Math.abs(x1 - s.x1) < 1.5) {
          var ov2 = Math.min(Math.max(y1, y2), Math.max(s.y1, s.y2)) - Math.max(Math.min(y1, y2), Math.min(s.y1, s.y2));
          if (ov2 > 1.5) overlap += ov2;
        }
      } else if (horiz) {
        var hx1 = Math.min(x1, x2), hx2 = Math.max(x1, x2);
        var vy1 = Math.min(s.y1, s.y2), vy2 = Math.max(s.y1, s.y2);
        if (s.x1 > hx1 + 0.5 && s.x1 < hx2 - 0.5 && y1 > vy1 + 0.5 && y1 < vy2 - 0.5) cross++;
      } else {
        var hx1b = Math.min(s.x1, s.x2), hx2b = Math.max(s.x1, s.x2);
        var vy1b = Math.min(y1, y2), vy2b = Math.max(y1, y2);
        if (x1 > hx1b + 0.5 && x1 < hx2b - 0.5 && s.y1 > vy1b + 0.5 && s.y1 < vy2b - 0.5) cross++;
      }
    }
    return { cross: cross, overlap: overlap };
  }

  function simplifyPoints(pts) {
    var out = [];
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      if (out.length) {
        var q = out[out.length - 1];
        if (Math.abs(p.x - q.x) < 0.01 && Math.abs(p.y - q.y) < 0.01) continue;
      }
      out.push({ x: p.x, y: p.y });
    }
    var res = [];
    for (var j = 0; j < out.length; j++) {
      var c = out[j];
      while (res.length >= 2) {
        var a = res[res.length - 2], b = res[res.length - 1];
        var colX = Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01;
        var colY = Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01;
        if (colX || colY) res.pop(); else break;
      }
      res.push(c);
    }
    return res;
  }

  function roundedPathD(pts, r) {
    if (!pts.length) return '';
    if (pts.length === 1) return 'M ' + r2(pts[0].x) + ' ' + r2(pts[0].y);
    var d = 'M ' + r2(pts[0].x) + ' ' + r2(pts[0].y);
    for (var i = 1; i < pts.length - 1; i++) {
      var p = pts[i - 1], c = pts[i], n = pts[i + 1];
      var ax = c.x - p.x, ay = c.y - p.y, bx = n.x - c.x, by = n.y - c.y;
      var la = Math.sqrt(ax * ax + ay * ay), lb = Math.sqrt(bx * bx + by * by);
      if (la < 0.5 || lb < 0.5) continue;
      var rr = Math.min(r, la / 2, lb / 2);
      var sx = c.x - (ax / la) * rr, sy = c.y - (ay / la) * rr;
      var ex = c.x + (bx / lb) * rr, ey = c.y + (by / lb) * rr;
      d += ' L ' + r2(sx) + ' ' + r2(sy) + ' Q ' + r2(c.x) + ' ' + r2(c.y) + ' ' + r2(ex) + ' ' + r2(ey);
    }
    var last = pts[pts.length - 1];
    d += ' L ' + r2(last.x) + ' ' + r2(last.y);
    return d;
  }

  function makeGeo(start, end, pts) {
    var simp = simplifyPoints(pts);
    return {
      d: roundedPathD(simp, CORNER_R),
      start: { x: start.x, y: start.y, dx: start.dx, dy: start.dy },
      end: { x: end.x, y: end.y, dx: end.dx, dy: end.dy },
      points: simp
    };
  }

  function pushSegs(pts, segs) {
    for (var i = 0; i + 1 < pts.length; i++) {
      segs.push({ x1: pts[i].x, y1: pts[i].y, x2: pts[i + 1].x, y2: pts[i + 1].y });
    }
  }

  function loopGeo(node, rel) {
    var y1 = Math.round(colAnchorY(node, rel.fromCol));
    var y2 = Math.round(colAnchorY(node, rel.toCol));
    if (Math.abs(y2 - y1) < 10) y2 = Math.min(node.y + node.h - 10, y1 + ROW_H);
    if (Math.abs(y2 - y1) < 10) y2 = y1 - ROW_H;
    var x = node.x + node.w;
    var outX = x + 30;
    var pts = [{ x: x, y: y1 }, { x: outX, y: y1 }, { x: outX, y: y2 }, { x: x, y: y2 }];
    return makeGeo({ x: x, y: y1, dx: 1, dy: 0 }, { x: x, y: y2, dx: 1, dy: 0 }, pts);
  }

  /* 正交 A*：在节点边界通道网格上搜索，避开节点并惩罚与已有连线交叉/重叠 */
  function astarRoute(start, end, sStub, eStub, nodes, segs) {
    var xs = [], ys = [];
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    var i, n;
    for (i = 0; i < nodes.length; i++) {
      n = nodes[i];
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w);
      maxY = Math.max(maxY, n.y + n.h);
      xs.push(n.x - CLEAR, n.x + n.w + CLEAR, n.x + n.w / 2);
      ys.push(n.y - CLEAR, n.y + n.h + CLEAR, n.y + n.h / 2);
    }
    xs.push(minX - CLEAR - 26, maxX + CLEAR + 26, start.x, start.y, sStub.x, sStub.y, end.x, end.y, eStub.x, eStub.y);
    ys.push(minY - CLEAR - 26, maxY + CLEAR + 26, start.x, start.y, sStub.x, sStub.y, end.x, end.y, eStub.x, eStub.y);
    function uniqueSorted(arr) {
      arr.sort(function (a, b) { return a - b; });
      var out = [];
      for (var k = 0; k < arr.length; k++) {
        var v = Math.round(arr[k] * 100) / 100;
        if (!out.length || Math.abs(v - out[out.length - 1]) > 0.1) out.push(v);
      }
      return out;
    }
    xs = uniqueSorted(xs); ys = uniqueSorted(ys);
    var nx = xs.length, ny = ys.length;
    if (nx * ny > 42000) return null;
    function nearest(arr, v) {
      var lo = 0, hi = arr.length - 1;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (arr[mid] < v) lo = mid + 1; else hi = mid;
      }
      var bestI = lo;
      if (lo > 0 && Math.abs(arr[lo - 1] - v) < Math.abs(arr[lo] - v)) bestI = lo - 1;
      return bestI;
    }
    var si = nearest(xs, sStub.x), sj = nearest(ys, sStub.y);
    var gi = nearest(xs, eStub.x), gj = nearest(ys, eStub.y);
    var DX = [1, -1, 0, 0], DY = [0, 0, 1, -1];
    var OPP = [1, 0, 3, 2];
    function dirOf(dx, dy) { return dx > 0 ? 0 : dx < 0 ? 1 : dy > 0 ? 2 : 3; }
    var startDir = dirOf(start.dx, start.dy);
    var goalDir = dirOf(-end.dx, -end.dy);
    var total = nx * ny * 4;
    var gScore = new Float64Array(total);
    for (i = 0; i < total; i++) gScore[i] = Infinity;
    var came = new Int32Array(total);
    for (i = 0; i < total; i++) came[i] = -1;
    var heapF = [], heapS = [];
    function heapPush(f, s) {
      var k = heapF.length;
      heapF.push(f); heapS.push(s);
      while (k > 0) {
        var p = (k - 1) >> 1;
        if (heapF[p] <= heapF[k]) break;
        var tf = heapF[p], ts = heapS[p];
        heapF[p] = heapF[k]; heapS[p] = heapS[k];
        heapF[k] = tf; heapS[k] = ts;
        k = p;
      }
    }
    function heapPop() {
      var topF = heapF[0], topS = heapS[0];
      var lf = heapF.pop(), ls = heapS.pop();
      if (heapF.length) {
        heapF[0] = lf; heapS[0] = ls;
        var k = 0, len = heapF.length;
        while (true) {
          var l = k * 2 + 1, r = l + 1, m = k;
          if (l < len && heapF[l] < heapF[m]) m = l;
          if (r < len && heapF[r] < heapF[m]) m = r;
          if (m === k) break;
          var tf = heapF[k], ts = heapS[k];
          heapF[k] = heapF[m]; heapS[k] = heapS[m];
          heapF[m] = tf; heapS[m] = ts;
          k = m;
        }
      }
      return { f: topF, s: topS };
    }
    var startState = ((sj * nx + si) << 2) | startDir;
    var goalState = ((gj * nx + gi) << 2) | goalDir;
    gScore[startState] = 0;
    heapPush(Math.abs(xs[si] - xs[gi]) + Math.abs(ys[sj] - ys[gj]), startState);
    var found = false;
    var guard = 0;
    while (heapF.length && guard++ < 200000) {
      var cur = heapPop();
      var st = cur.s;
      if (st === goalState) { found = true; break; }
      var dir = st & 3;
      var posIdx = st >> 2;
      var ci = posIdx % nx, cj = (posIdx - ci) / nx;
      var cg = gScore[st];
      var cx = xs[ci], cy = ys[cj];
      for (var nd = 0; nd < 4; nd++) {
        if (nd === OPP[dir]) continue;
        var ni = ci + DX[nd], nj = cj + DY[nd];
        if (ni < 0 || ni >= nx || nj < 0 || nj >= ny) continue;
        var tx = xs[ni], ty = ys[nj];
        if (segBlocked(cx, cy, tx, ty, nodes, CLEAR, null, null)) continue;
        var step = Math.abs(tx - cx) + Math.abs(ty - cy);
        if (nd !== dir) step += BEND_COST;
        var info = crossingInfo(cx, cy, tx, ty, segs);
        if (info.cross) step += info.cross * CROSS_COST;
        if (info.overlap) step += info.overlap * OVERLAP_COST;
        var nstate = ((nj * nx + ni) << 2) | nd;
        var ng = cg + step;
        if (ng < gScore[nstate]) {
          gScore[nstate] = ng;
          came[nstate] = st;
          heapPush(ng + Math.abs(tx - eStub.x) + Math.abs(ty - eStub.y), nstate);
        }
      }
    }
    if (!found) return null;
    var rev = [];
    var s2 = goalState;
    while (s2 !== -1) {
      var p2 = s2 >> 2;
      rev.push({ x: xs[p2 % nx], y: ys[(p2 - (p2 % nx)) / nx] });
      if (s2 === startState) break;
      s2 = came[s2];
    }
    rev.reverse();
    var pts = [{ x: start.x, y: start.y }];
    for (i = 0; i < rev.length; i++) pts.push(rev[i]);
    pts.push({ x: end.x, y: end.y });
    return makeGeo(start, end, pts);
  }

  function finishRoute(start, end, pts, segs) {
    var geo = makeGeo(start, end, pts);
    pushSegs(geo.points, segs);
    return geo;
  }
  function finishGeo(geo, segs) {
    pushSegs(geo.points, segs);
    return geo;
  }

  function routeOne(rel, a, b, plan, nodes, segs) {
    if (a === b) {
      var lg = loopGeo(a, rel);
      if (lg) pushSegs(lg.points, segs);
      return lg;
    }
    var start = { x: plan.start.x, y: plan.start.y, dx: plan.start.dx, dy: plan.start.dy };
    var end = { x: plan.end.x, y: plan.end.y, dx: plan.end.dx, dy: plan.end.dy };
    var axis = plan.axis;
    // 两端口只差几像素时直接拉直，避免出现细碎的小折弯
    if (axis === 'h' && Math.abs(start.y - end.y) <= 6) end.y = start.y;
    if (axis === 'v' && Math.abs(start.x - end.x) <= 6) end.x = start.x;
    var sStub = { x: start.x + start.dx * STUB, y: start.y + start.dy * STUB };
    var eStub = { x: end.x + end.dx * STUB, y: end.y + end.dy * STUB };

    var bestQuick = null;
    function consider(pts) {
      var cost = 0;
      for (var k = 0; k + 1 < pts.length; k++) {
        var info = crossingInfo(pts[k].x, pts[k].y, pts[k + 1].x, pts[k + 1].y, segs);
        cost += info.cross * 600 + info.overlap * 1800;
      }
      if (!bestQuick || cost < bestQuick.cost) bestQuick = { cost: cost, pts: pts };
      return cost;
    }
    function clearSeg(x1, y1, x2, y2) {
      return !segBlocked(x1, y1, x2, y2, nodes, CLEAR, a, b);
    }

    if (axis === 'h') {
      if (Math.abs(start.y - end.y) < 0.5 && clearSeg(start.x, start.y, end.x, start.y)) {
        if (consider([{ x: start.x, y: start.y }, { x: end.x, y: start.y }]) === 0) {
          return finishRoute(start, end, bestQuick.pts, segs);
        }
      }
      var xLo = Math.min(sStub.x, eStub.x), xHi = Math.max(sStub.x, eStub.x);
      if (xHi - xLo >= 4) {
        var midX = (xLo + xHi) / 2;
        var cands = [midX];
        for (var ni = 0; ni < nodes.length; ni++) {
          cands.push(nodes[ni].x - CLEAR, nodes[ni].x + nodes[ni].w + CLEAR);
        }
        cands = cands.map(function (v) { return Math.round(v * 10) / 10; })
          .filter(function (v, idx, arr) { return v > xLo + 1 && v < xHi - 1 && arr.indexOf(v) === idx; })
          .sort(function (p, q) { return Math.abs(p - midX) - Math.abs(q - midX); })
          .slice(0, 14);
        for (var k = 0; k < cands.length; k++) {
          var xc = cands[k];
          if (!clearSeg(start.x, start.y, xc, start.y)) continue;
          if (Math.abs(start.y - end.y) > 0.5 && !clearSeg(xc, start.y, xc, end.y)) continue;
          if (!clearSeg(xc, end.y, end.x, end.y)) continue;
          var pts = [{ x: start.x, y: start.y }, { x: xc, y: start.y }, { x: xc, y: end.y }, { x: end.x, y: end.y }];
          if (consider(pts) === 0) return finishRoute(start, end, pts, segs);
        }
      }
    } else {
      if (Math.abs(start.x - end.x) < 0.5 && clearSeg(start.x, start.y, start.x, end.y)) {
        if (consider([{ x: start.x, y: start.y }, { x: start.x, y: end.y }]) === 0) {
          return finishRoute(start, end, bestQuick.pts, segs);
        }
      }
      var yLo = Math.min(sStub.y, eStub.y), yHi = Math.max(sStub.y, eStub.y);
      if (yHi - yLo >= 4) {
        var midY = (yLo + yHi) / 2;
        var cands2 = [midY];
        for (var nj = 0; nj < nodes.length; nj++) {
          cands2.push(nodes[nj].y - CLEAR, nodes[nj].y + nodes[nj].h + CLEAR);
        }
        cands2 = cands2.map(function (v) { return Math.round(v * 10) / 10; })
          .filter(function (v, idx, arr) { return v > yLo + 1 && v < yHi - 1 && arr.indexOf(v) === idx; })
          .sort(function (p, q) { return Math.abs(p - midY) - Math.abs(q - midY); })
          .slice(0, 14);
        for (var k2 = 0; k2 < cands2.length; k2++) {
          var yc = cands2[k2];
          if (!clearSeg(start.x, start.y, start.x, yc)) continue;
          if (Math.abs(start.x - end.x) > 0.5 && !clearSeg(start.x, yc, end.x, yc)) continue;
          if (!clearSeg(end.x, yc, end.x, end.y)) continue;
          var pts2 = [{ x: start.x, y: start.y }, { x: start.x, y: yc }, { x: end.x, y: yc }, { x: end.x, y: end.y }];
          if (consider(pts2) === 0) return finishRoute(start, end, pts2, segs);
        }
      }
    }

    var geo = null;
    try { geo = astarRoute(start, end, sStub, eStub, nodes, segs); } catch (err) { geo = null; }
    if (geo) return finishGeo(geo, segs);
    if (bestQuick) return finishRoute(start, end, bestQuick.pts, segs);
    var fb = [{ x: start.x, y: start.y }, sStub, { x: eStub.x, y: sStub.y }, eStub, { x: end.x, y: end.y }];
    return finishRoute(start, end, fb, segs);
  }

  /* 同一张表同一条边上的多个连线端口均匀错开，并按对端位置排序，避免连线重叠/交叉 */
  function buildPortPlans(rels, byName) {
    var plans = rels.map(function (r) {
      if (r.from === r.to) return { self: true };
      var a = byName[r.from], b = byName[r.to];
      var p = edgePorts(r, a, b);
      return {
        self: false, axis: p.start.dx !== 0 ? 'h' : 'v',
        start: p.start, end: p.end, a: a, b: b
      };
    });
    var groups = {};
    function sideOf(pt) {
      if (pt.dx === 1) return 'R';
      if (pt.dx === -1) return 'L';
      if (pt.dy === 1) return 'B';
      return 'T';
    }
    function add(node, pt, other, idx) {
      var key = node.name + '|' + sideOf(pt);
      (groups[key] = groups[key] || []).push({ node: node, pt: pt, other: other, idx: idx });
    }
    plans.forEach(function (pl, i) {
      if (pl.self) return;
      add(pl.a, pl.start, pl.b, i);
      add(pl.b, pl.end, pl.a, i);
    });
    Object.keys(groups).forEach(function (key) {
      var list = groups[key];
      if (list.length < 2) return;
      var node = list[0].node;
      var horizSide = list[0].pt.dx !== 0;
      var along = function (pt) { return horizSide ? pt.y : pt.x; };
      var setAlong = function (pt, v) { if (horizSide) pt.y = v; else pt.x = v; };
      var otherCoord = function (e) {
        var o = e.other;
        return horizSide ? (o.y + o.h / 2) : (o.x + o.w / 2);
      };
      var lo = (horizSide ? node.y : node.x) + 11;
      var hi = (horizSide ? node.y + node.h : node.x + node.w) - 11;
      if (hi < lo) { lo = hi = (lo + hi) / 2; }
      var k = list.length;
      var vals = list.map(function (e) { return along(e.pt); });
      var minV = Math.min.apply(null, vals), maxV = Math.max.apply(null, vals);
      var spacing = 16;
      var sortedByOther = list.slice().sort(function (u, v) {
        return otherCoord(u) - otherCoord(v) || u.idx - v.idx;
      });
      if (maxV - minV < (k - 1) * spacing) {
        var mean = (minV + maxV) / 2;
        var fit = Math.min(spacing, (hi - lo) / Math.max(1, k - 1));
        var pos = sortedByOther.map(function (e, i) {
          return Math.round(clampNum(mean + (i - (k - 1) / 2) * fit, lo, hi));
        });
        for (var i = 1; i < pos.length; i++) {
          if (pos[i] < pos[i - 1] + 8) pos[i] = pos[i - 1] + 8;
        }
        if (pos[pos.length - 1] > hi) {
          var over = pos[pos.length - 1] - hi;
          for (var j = 0; j < pos.length; j++) pos[j] -= over;
          for (var j2 = 1; j2 < pos.length; j2++) {
            if (pos[j2] < pos[j2 - 1] + 8) pos[j2] = pos[j2 - 1] + 8;
          }
          if (pos[pos.length - 1] > hi) {
            for (var j3 = pos.length - 2; j3 >= 0; j3--) {
              if (pos[j3] > pos[j3 + 1] - 8) pos[j3] = pos[j3 + 1] - 8;
            }
          }
        }
        sortedByOther.forEach(function (e, i) { setAlong(e.pt, pos[i]); });
      } else {
        var byVal = list.slice().sort(function (u, v) { return along(u.pt) - along(v.pt) || u.idx - v.idx; });
        var sameOrder = byVal.every(function (e, i) { return e === sortedByOther[i]; });
        if (!sameOrder) {
          var sortedVals = vals.slice().sort(function (p, q) { return p - q; });
          sortedByOther.forEach(function (e, i) { setAlong(e.pt, sortedVals[i]); });
        }
      }
    });
    return plans;
  }

  function buildRoutes(rels, byName) {
    var nodes = [];
    for (var name in byName) {
      if (Object.prototype.hasOwnProperty.call(byName, name)) nodes.push(byName[name]);
    }
    var plans = buildPortPlans(rels, byName);
    var order = rels.map(function (r, i) {
      var a = byName[r.from], b = byName[r.to];
      var d = Math.abs((a.x + a.w / 2) - (b.x + b.w / 2)) + Math.abs((a.y + a.h / 2) - (b.y + b.h / 2));
      return { r: r, i: i, d: d };
    });
    order.sort(function (p, q) { return p.d - q.d || p.i - q.i; });
    var geos = new Array(rels.length);
    var segs = [];
    for (var k = 0; k < order.length; k++) {
      var item = order[k];
      var a = byName[item.r.from], b = byName[item.r.to];
      var geo = null;
      try { geo = routeOne(item.r, a, b, plans[item.i], nodes, segs); } catch (e) { geo = null; }
      geos[item.i] = geo || null;
    }
    return geos;
  }

  function crowPath(e, depth, half) {
    var s = e.start;
    if (s.dx) {
      var tx = s.x + s.dx * depth;
      return 'M ' + r2(s.x) + ' ' + r2(s.y - half) + ' L ' + r2(tx) + ' ' + r2(s.y)
        + ' L ' + r2(s.x) + ' ' + r2(s.y + half)
        + ' M ' + r2(s.x) + ' ' + r2(s.y) + ' L ' + r2(tx) + ' ' + r2(s.y);
    }
    var ty = s.y + s.dy * depth;
    return 'M ' + r2(s.x - half) + ' ' + r2(s.y) + ' L ' + r2(s.x) + ' ' + r2(ty)
      + ' L ' + r2(s.x + half) + ' ' + r2(s.y)
      + ' M ' + r2(s.x) + ' ' + r2(s.y) + ' L ' + r2(s.x) + ' ' + r2(ty);
  }

  function barPath(e, depth, half) {
    var t = e.end;
    if (t.dx) {
      var x = t.x + t.dx * depth;
      return 'M ' + r2(x) + ' ' + r2(t.y - half) + ' L ' + r2(x) + ' ' + r2(t.y + half);
    }
    var y = t.y + t.dy * depth;
    return 'M ' + r2(t.x - half) + ' ' + r2(y) + ' L ' + r2(t.x + half) + ' ' + r2(y);
  }

  function edgeSvg(rel, geo, c) {
    if (!geo) return '';
    var tip = rel.from + '.' + rel.fromCol + ' → ' + rel.to + '.' + rel.toCol
      + (rel.name ? '（' + rel.name + '）' : '');
    var marks = crowPath(geo, 10, 5.5) + ' ' + barPath(geo, 9, 5.5);
    return '<g class="er-edge" data-er-from="' + escXml(rel.from) + '" data-er-to="' + escXml(rel.to) + '"'
      + ' fill="none" stroke="' + c.edge + '" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">'
      + '<title>' + escXml(tip) + '</title>'
      + '<path class="er-edge-line" d="' + geo.d + '"/>'
      + '<path class="er-edge-mark" d="' + marks + '"/>'
      + '<path class="er-edge-hit" d="' + geo.d + '" stroke="transparent" stroke-width="12"/>'
      + '</g>';
  }

  /* ---------- 节点绘制 ---------- */
  function badgeSvg(x, cy, label, bg, fg, fonts) {
    return '<rect x="' + r2(x) + '" y="' + r2(cy - 6.5) + '" width="19" height="13" rx="3.5" fill="' + bg + '"/>'
      + '<text x="' + r2(x + 9.5) + '" y="' + r2(cy + 2.9) + '" text-anchor="middle" fill="' + fg + '"'
      + ' font-family="' + escXml(fonts.sans) + '" font-size="8" font-weight="700">' + label + '</text>';
  }

  function nodeSvg(n, c, fonts) {
    var t = n.table;
    var g = n.geom;
    var out = [];
    var headFill = t.type === 'view' ? c.viewHeaderBg : c.headerBg;
    var titleColor = t.type === 'view' ? c.text2 : c.text;

    out.push('<g class="er-node" data-er-table="' + escXml(t.name) + '" transform="translate(' + r2(n.x) + ' ' + r2(n.y) + ')">');
    out.push('<title>' + escXml(t.name + (t.comment ? ' — ' + t.comment : '') + ' · 双击查看表结构') + '</title>');
    out.push('<rect class="er-node-shadow" x="1.5" y="2.5" width="' + g.w + '" height="' + g.h + '" rx="' + NODE_R + '" fill="' + c.shadow + '"/>');
    out.push('<rect class="er-node-box" x="0" y="0" width="' + g.w + '" height="' + g.h + '" rx="' + NODE_R + '"'
      + ' fill="' + c.panel + '" stroke="' + c.borderStrong + '" stroke-width="1.1"/>');
    out.push('<path class="er-node-head" d="M 0 ' + HEADER_H + ' L 0 ' + NODE_R
      + ' Q 0 0 ' + NODE_R + ' 0 L ' + (g.w - NODE_R) + ' 0 Q ' + g.w + ' 0 ' + g.w + ' ' + NODE_R
      + ' L ' + g.w + ' ' + HEADER_H + ' Z" fill="' + headFill + '"/>');
    out.push('<line x1="0" y1="' + (HEADER_H + 0.5) + '" x2="' + g.w + '" y2="' + (HEADER_H + 0.5) + '"'
      + ' stroke="' + c.border + '" stroke-width="1"/>');

    var viewPad = t.type === 'view' ? 38 : 0;
    var nameText = fitText(t.name, g.w - 22 - viewPad, fonts.table);
    if (t.comment) {
      out.push('<text x="11" y="15.8" fill="' + titleColor + '" font-family="' + escXml(fonts.sans) + '"'
        + ' font-size="12.5" font-weight="600">' + escXml(nameText) + '</text>');
      var commentText = fitText(t.comment, g.w - 22 - viewPad, fonts.comment);
      out.push('<text x="11" y="29.2" fill="' + c.text2 + '" font-family="' + escXml(fonts.sans) + '"'
        + ' font-size="10.5">' + escXml(commentText) + '</text>');
    } else {
      out.push('<text x="11" y="23.2" fill="' + titleColor + '" font-family="' + escXml(fonts.sans) + '"'
        + ' font-size="12.5" font-weight="600">' + escXml(nameText) + '</text>');
    }
    if (t.type === 'view') {
      out.push('<rect x="' + (g.w - 38) + '" y="11" width="29" height="15" rx="4" fill="' + c.panel + '"'
        + ' stroke="' + c.border + '" stroke-width="1"/>');
      out.push('<text x="' + r2(g.w - 23.5) + '" y="21.8" text-anchor="middle" fill="' + c.text2 + '"'
        + ' font-family="' + escXml(fonts.sans) + '" font-size="8.5" font-weight="700">VIEW</text>');
    }

    var cols = t.columns || [];
    if (!cols.length) {
      out.push('<text x="' + r2(g.w / 2) + '" y="' + (HEADER_H + 17) + '" text-anchor="middle" fill="' + c.text3 + '"'
        + ' font-family="' + escXml(fonts.sans) + '" font-size="11" font-style="italic">（无字段）</text>');
    }
    cols.forEach(function (col, i) {
      var top = HEADER_H + i * ROW_H;
      var cy = top + ROW_H / 2;
      var isPk = col.key === 'PRI';
      var isFk = !!g.fkCols[col.name];
      var tip = col.name + (col.type ? ' ' + col.type : '')
        + (isPk ? ' · 主键' : '') + (isFk ? ' · 外键' : '')
        + (col.nullable === false ? ' · NOT NULL' : '')
        + (col.comment ? ' — ' + col.comment : '');
      out.push('<g class="er-col"><title>' + escXml(tip) + '</title>');
      if (i > 0) {
        out.push('<line x1="0" y1="' + top + '" x2="' + g.w + '" y2="' + top + '" stroke="' + c.rowLine + '" stroke-width="1"/>');
      }
      var bx = 9;
      if (g.anyPk) {
        if (isPk) out.push(badgeSvg(bx, cy, 'PK', c.pkBg, c.pkFg, fonts));
        bx += 23;
      }
      if (g.anyFk && isFk) out.push(badgeSvg(bx, cy, 'FK', c.fkBg, c.fkFg, fonts));

      var maxTypeW = Math.min(140, Math.max(48, g.w - g.nameX - 88));
      var typeText = fitText(col.type || '', maxTypeW, fonts.type);
      var typeW = typeText ? textW(typeText, fonts.type) : 0;
      var nameMax = Math.max(30, g.w - g.nameX - 10 - (typeW ? typeW + 10 : 0));
      var nameText2 = fitText(col.name, nameMax, fonts.col);
      out.push('<text x="' + g.nameX + '" y="' + r2(cy + 3.9) + '" fill="' + c.text + '" font-family="' + escXml(fonts.mono) + '"'
        + ' font-size="11.5"' + (isPk ? ' font-weight="600"' : '') + '>' + escXml(nameText2) + '</text>');
      if (typeText) {
        out.push('<text x="' + r2(g.w - 10) + '" y="' + r2(cy + 3.5) + '" text-anchor="end" fill="' + c.text3 + '"'
          + ' font-family="' + escXml(fonts.mono) + '" font-size="10.5">' + escXml(typeText) + '</text>');
      }
      out.push('</g>');
    });
    out.push('</g>');
    return out.join('');
  }

  /* ---------- 视图辅助 ---------- */
  function nodeByName(name) {
    for (var i = 0; i < st.model.length; i++) {
      if (st.model[i].name === name) return st.model[i];
    }
    return null;
  }

  function computeBounds() {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    st.model.forEach(function (n) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.w + (n.loop ? 68 : 0));
      maxY = Math.max(maxY, n.y + n.h);
    });
    if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  function showEmpty(title, hint, isError) {
    var stage = $('erStage');
    var canvas = $('erCanvas');
    var empty = $('erEmpty');
    if (canvas) canvas.innerHTML = '';
    if (stage) stage.classList.add('is-empty');
    if (empty) {
      empty.hidden = false;
      empty.classList.toggle('er-error', !!isError);
      empty.innerHTML = '<div class="er-empty-icon">'
        + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">'
        + '<rect x="3" y="3" width="7" height="5" rx="1.2"></rect><rect x="14" y="16" width="7" height="5" rx="1.2"></rect>'
        + '<path d="M6.5 8v5.5a2 2 0 0 0 2 2H14"></path><path d="M14 10h3.5"></path></svg></div>'
        + '<div class="er-empty-title">' + escXml(title) + '</div>'
        + (hint ? '<div class="er-empty-hint">' + escXml(hint) + '</div>' : '');
    }
    updateToolbar();
  }

  function hideEmpty() {
    var stage = $('erStage');
    var empty = $('erEmpty');
    if (stage) stage.classList.remove('is-empty');
    if (empty) { empty.hidden = true; empty.innerHTML = ''; }
  }

  function applyViewTransform() {
    var vp = document.querySelector('#erCanvas .er-vp');
    if (vp) {
      vp.setAttribute('transform', 'translate(' + r2(st.view.x) + ' ' + r2(st.view.y) + ') scale(' + r3(st.view.k) + ')');
    }
    var zl = $('erZoomLabel');
    if (zl) zl.textContent = Math.round(st.view.k * 100) + '%';
    var stage = $('erStage');
    if (stage) {
      var gs = Math.max(9, 18 * st.view.k);
      stage.style.backgroundSize = gs + 'px ' + gs + 'px';
      stage.style.backgroundPosition = r2(st.view.x) + 'px ' + r2(st.view.y) + 'px';
    }
  }

  function applyClasses() {
    var canvas = $('erCanvas');
    if (!canvas) return;
    var sel = st.selected;
    var related = {};
    if (sel) {
      st.rels.forEach(function (r) {
        if (r.from === sel) related[r.to] = 1;
        if (r.to === sel) related[r.from] = 1;
      });
    }
    var nodeEls = canvas.querySelectorAll('.er-node');
    for (var i = 0; i < nodeEls.length; i++) {
      var el = nodeEls[i];
      var name = el.getAttribute('data-er-table');
      var isSel = !!sel && name === sel;
      var isRel = !!sel && !isSel && !!related[name];
      el.classList.toggle('sel', isSel);
      el.classList.toggle('rel', isRel);
      el.classList.toggle('dim', !!sel && !isSel && !isRel);
    }
    var edgeEls = canvas.querySelectorAll('.er-edge');
    for (var j = 0; j < edgeEls.length; j++) {
      var edge = edgeEls[j];
      var f = edge.getAttribute('data-er-from');
      var t = edge.getAttribute('data-er-to');
      var on = !!sel && (f === sel || t === sel);
      edge.classList.toggle('sel', on);
      edge.classList.toggle('dim', !!sel && !on);
    }
    updateToolbar();
  }

  function updateToolbar() {
    var title = $('erTitle');
    if (title) title.textContent = 'ER 图' + (st.options.database ? ' · ' + st.options.database : '');
    var sub = $('erSubTitle');
    if (sub) {
      var parts = [];
      if (st.options.connectionName) parts.push(st.options.connectionName);
      if (st.model.length) {
        parts.push(st.model.length + ' 张表');
        if (st.rels.length) parts.push(st.rels.length + ' 个外键关系');
        else parts.push('未定义外键');
      }
      if (st.selected) parts.push('已选：' + st.selected);
      sub.textContent = parts.length ? parts.join(' · ') : '从结构树右键数据库或表查看 ER 图';
    }
    var onlyWrap = $('erOnlyRelatedWrap');
    var only = $('erOnlyRelated');
    if (only) {
      var anchor = st.selected || st.focus;
      only.disabled = !anchor || !st.model.length;
      only.checked = !!st.onlyRelated;
      only.title = anchor ? '仅显示与「' + anchor + '」有外键关联的表' : '先选中一张表，或从表的右键菜单查看 ER 图';
      if (onlyWrap) onlyWrap.classList.toggle('disabled', only.disabled);
    }
    var showViews = $('erShowViews');
    if (showViews) showViews.checked = !!st.showViews;
    var refreshBtn = $('erRefresh');
    if (refreshBtn) refreshBtn.disabled = !!st.loading;
  }

  function renderSvg() {
    var fonts = measureFonts();
    var c = readColors();
    st.fonts = fonts;
    st.colors = c;

    if (st.loading && !st.tables.length) {
      showEmpty('正在读取数据库结构…', '稍等片刻，正在加载表与字段信息', false);
      return;
    }
    if (st.error && !st.tables.length) {
      showEmpty('无法加载数据库结构', st.error, true);
      return;
    }
    if (!st.tables.length) {
      showEmpty('当前数据库没有可显示的表', st.error || '确认数据库中存在表或视图后点击「刷新」', !!st.error);
      return;
    }
    if (!st.model.length) {
      if (st.onlyRelated) showEmpty('没有与所选表关联的其他表', '取消勾选「仅关联表」可查看全部表', false);
      else showEmpty('没有可显示的对象', '勾选「显示视图」或点击「刷新」重新读取结构', false);
      return;
    }

    hideEmpty();
    var canvas = $('erCanvas');
    if (!canvas) return;
    var nodeMap = {};
    st.model.forEach(function (n) { nodeMap[n.name] = n; });
    var routes = buildRoutes(st.rels, nodeMap);
    st.routes = routes;
    var edges = st.rels.map(function (r, i) { return edgeSvg(r, routes[i], c); }).join('');
    var nodes = st.model.map(function (n) { return nodeSvg(n, c, fonts); }).join('');
    canvas.innerHTML = '<svg class="er-svg" xmlns="' + NS + '" width="100%" height="100%">'
      + '<g class="er-vp" transform="translate(' + r2(st.view.x) + ' ' + r2(st.view.y) + ') scale(' + r3(st.view.k) + ')">'
      + '<g class="er-edges">' + edges + '</g>'
      + '<g class="er-nodes">' + nodes + '</g>'
      + '</g></svg>';
    applyClasses();
    applyViewTransform();
  }

  function rebuildLayout() {
    var visible = st.tables.filter(function (t) { return st.showViews || t.type !== 'view'; });
    var visMap = {};
    visible.forEach(function (t) { visMap[t.name] = t; });
    var rels = st.allRels.filter(function (r) { return visMap[r.from] && visMap[r.to]; });

    if (st.onlyRelated) {
      var anchor = (st.selected && visMap[st.selected]) ? st.selected
        : ((st.focus && visMap[st.focus]) ? st.focus : '');
      if (anchor) {
        var adj = {};
        rels.forEach(function (r) {
          if (r.from === r.to) return;
          (adj[r.from] = adj[r.from] || []).push(r.to);
          (adj[r.to] = adj[r.to] || []).push(r.from);
        });
        var keep = {};
        keep[anchor] = 1;
        var queue = [anchor];
        while (queue.length) {
          var u = queue.shift();
          (adj[u] || []).forEach(function (v) {
            if (!keep[v] && visMap[v]) { keep[v] = 1; queue.push(v); }
          });
        }
        visible = visible.filter(function (t) { return !!keep[t.name]; });
        rels = rels.filter(function (r) { return keep[r.from] && keep[r.to]; });
      }
    }

    var fonts = st.fonts || measureFonts();
    var lay = computeLayout(visible, rels, fonts);
    st.model = lay.nodes;
    st.rels = lay.rels;
    st.bounds = lay.bounds;
  }

  /* ---------- 视图缩放 / 平移 ---------- */
  function fitView() {
    var stage = $('erStage');
    if (!stage || !st.model.length) return;
    var W = stage.clientWidth, H = stage.clientHeight;
    if (W < 10 || H < 10) return;
    var b = st.bounds;
    var bw = Math.max(1, b.maxX - b.minX);
    var bh = Math.max(1, b.maxY - b.minY);
    var pad = 46;
    var availW = Math.max(60, W - pad * 2);
    var availH = Math.max(60, H - pad * 2);
    var k = Math.min(availW / bw, availH / bh, 1.06);
    k = Math.max(0.15, Math.min(2.4, k));
    st.view.k = k;
    st.view.x = (W - bw * k) / 2 - b.minX * k;
    st.view.y = (H - bh * k) / 2 - b.minY * k;
    applyViewTransform();
  }

  function focusOn(name) {
    var n = nodeByName(name);
    var stage = $('erStage');
    if (!n || !stage) return;
    var W = stage.clientWidth, H = stage.clientHeight;
    if (W < 10 || H < 10) return;
    if (st.view.k < 0.8) st.view.k = 0.95;
    st.view.x = W / 2 - (n.x + n.w / 2) * st.view.k;
    st.view.y = H / 2 - (n.y + n.h / 2) * st.view.k;
    applyViewTransform();
  }

  function zoomAt(factor, px, py) {
    var k0 = st.view.k;
    var k1 = Math.max(0.15, Math.min(2.5, k0 * factor));
    if (Math.abs(k1 - k0) < 0.0001) return;
    st.view.x = px - (px - st.view.x) * (k1 / k0);
    st.view.y = py - (py - st.view.y) * (k1 / k0);
    st.view.k = k1;
    applyViewTransform();
  }

  function zoomCenter(factor) {
    var stage = $('erStage');
    if (!stage) return;
    zoomAt(factor, stage.clientWidth / 2, stage.clientHeight / 2);
  }

  function resetZoom() {
    var stage = $('erStage');
    if (!stage || !st.model.length) return;
    var W = stage.clientWidth, H = stage.clientHeight;
    var cx = (st.bounds.minX + st.bounds.maxX) / 2;
    var cy = (st.bounds.minY + st.bounds.maxY) / 2;
    st.view.k = 1;
    st.view.x = W / 2 - cx;
    st.view.y = H / 2 - cy;
    applyViewTransform();
  }

  function scheduleView() {
    var token = ++st.rafToken;
    requestAnimationFrame(function () {
      if (token !== st.rafToken || !st.open) return;
      var stage = $('erStage');
      if (!stage || stage.clientWidth < 10) {
        setTimeout(function () {
          if (token === st.rafToken && st.open) scheduleView();
        }, 80);
        return;
      }
      fitView();
      var target = st.selected || st.focus;
      if (target && st.view.k < 0.72) focusOn(target);
    });
  }

  function focusStage() {
    var stage = $('erStage');
    if (stage && typeof stage.focus === 'function') {
      try { stage.focus({ preventScroll: true }); } catch (e) { stage.focus(); }
    }
  }

  /* ---------- 选择 / 过滤 ---------- */
  function selectTable(name) {
    if (name && !nodeByName(name)) name = '';
    if (st.selected === name) { applyClasses(); return; }
    st.selected = name || '';
    if (st.selected) st.focus = st.selected;
    if (st.onlyRelated) {
      var anchor = st.selected || st.focus;
      if (anchor) {
        rebuildLayout();
        renderSvg();
        scheduleView();
        return;
      }
    }
    applyClasses();
  }

  function onOnlyRelatedChange() {
    var box = $('erOnlyRelated');
    var want = !!(box && box.checked);
    if (want) {
      var anchor = st.selected || st.focus;
      if (!anchor) {
        st.onlyRelated = false;
        if (box) box.checked = false;
        updateToolbar();
        return;
      }
      if (!st.selected) st.selected = anchor;
    }
    st.onlyRelated = want;
    rebuildLayout();
    renderSvg();
    scheduleView();
  }

  function onShowViewsChange() {
    var box = $('erShowViews');
    st.showViews = !!(box && box.checked);
    var map = {};
    st.tables.forEach(function (t) { map[t.name] = t; });
    if (!st.showViews) {
      if (st.selected && map[st.selected] && map[st.selected].type === 'view') st.selected = '';
      if (st.focus && map[st.focus] && map[st.focus].type === 'view') st.focus = '';
    }
    rebuildLayout();
    renderSvg();
    scheduleView();
  }

  /* ---------- 拖拽 / 平移 ---------- */
  function updateEdges() {
    var canvas = $('erCanvas');
    var edgesG = canvas && canvas.querySelector('.er-edges');
    if (!edgesG) return;
    var nodeMap = {};
    st.model.forEach(function (n) { nodeMap[n.name] = n; });
    var c = st.colors || readColors();
    var routes = buildRoutes(st.rels, nodeMap);
    st.routes = routes;
    edgesG.innerHTML = st.rels.map(function (r, i) { return edgeSvg(r, routes[i], c); }).join('');
    applyClasses();
  }

  function onPointerDown(event) {
    if (!st.open || event.button !== 0) return;
    var stage = $('erStage');
    if (!stage || !st.model.length) return;
    var target = event.target;
    var nodeEl = target.closest ? target.closest('.er-node') : null;
    if (nodeEl) {
      var name = nodeEl.getAttribute('data-er-table');
      var node = nodeByName(name);
      if (!node) return;
      st.drag = {
        name: name, el: nodeEl,
        startX: event.clientX, startY: event.clientY,
        nx: node.x, ny: node.y, moved: false
      };
      event.preventDefault();
      stage.classList.add('er-dragging-node');
      return;
    }
    var edgeEl = target.closest ? target.closest('.er-edge') : null;
    if (edgeEl) {
      var fromName = edgeEl.getAttribute('data-er-from');
      if (fromName) selectTable(fromName);
      event.preventDefault();
      return;
    }
    st.pan = {
      startX: event.clientX, startY: event.clientY,
      vx: st.view.x, vy: st.view.y, moved: false
    };
    event.preventDefault();
    stage.classList.add('er-panning');
  }

  function onPointerMove(event) {
    if (!st.open) return;
    if (st.drag) {
      var d = st.drag;
      var dx = event.clientX - d.startX;
      var dy = event.clientY - d.startY;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
      if (!d.moved) return;
      var node = nodeByName(d.name);
      if (!node) return;
      node.x = d.nx + dx / st.view.k;
      node.y = d.ny + dy / st.view.k;
      d.el.setAttribute('transform', 'translate(' + r2(node.x) + ' ' + r2(node.y) + ')');
      st.bounds = computeBounds();
      updateEdges();
      return;
    }
    if (st.pan) {
      var p = st.pan;
      var pdx = event.clientX - p.startX;
      var pdy = event.clientY - p.startY;
      if (!p.moved && Math.abs(pdx) + Math.abs(pdy) > 4) p.moved = true;
      if (!p.moved) return;
      st.view.x = p.vx + pdx;
      st.view.y = p.vy + pdy;
      applyViewTransform();
    }
  }

  function onPointerUp() {
    var stage = $('erStage');
    if (st.drag) {
      var d = st.drag;
      st.drag = null;
      if (stage) stage.classList.remove('er-dragging-node');
      if (!d.moved) selectTable(d.name);
      return;
    }
    if (st.pan) {
      var p = st.pan;
      st.pan = null;
      if (stage) stage.classList.remove('er-panning');
      if (!p.moved) selectTable('');
    }
  }

  function onPointerCancel() {
    var stage = $('erStage');
    st.drag = null;
    st.pan = null;
    if (stage) {
      stage.classList.remove('er-dragging-node');
      stage.classList.remove('er-panning');
    }
  }

  function onWheel(event) {
    if (!st.open || !st.model.length) return;
    var stage = $('erStage');
    if (!stage) return;
    event.preventDefault();
    var rect = stage.getBoundingClientRect();
    var px = event.clientX - rect.left;
    var py = event.clientY - rect.top;
    var unit = event.deltaMode === 1 ? 16 : 1;
    if (event.ctrlKey || event.metaKey) {
      var factor = Math.exp(-event.deltaY * unit * 0.0016);
      zoomAt(factor, px, py);
    } else {
      var dx = event.deltaX * unit;
      var dy = event.deltaY * unit;
      if (event.shiftKey && !dx) { dx = dy; dy = 0; }
      st.view.x -= dx;
      st.view.y -= dy;
      applyViewTransform();
    }
  }

  function onStageKeyDown(event) {
    if (!st.open) return;
    if (event.key === '+' || event.key === '=') { zoomCenter(1.18); event.preventDefault(); }
    else if (event.key === '-' || event.key === '_') { zoomCenter(1 / 1.18); event.preventDefault(); }
    else if (event.key === '0') { fitView(); event.preventDefault(); }
    else if (event.key === 'Escape') {
      if (handleEscape()) event.preventDefault();
    }
  }

  /* ---------- 导出 ---------- */
  function exportBaseName() {
    var db = String(st.options.database || 'database').replace(/[\\/:*?"<>|\s]+/g, '_');
    var ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return 'ER-' + db + '-' + ts;
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function exportSvgText() {
    var c = st.colors || readColors();
    var fonts = st.fonts || measureFonts();
    var b = st.bounds;
    var pad = 30;
    var x0 = b.minX - pad;
    var y0 = b.minY - pad;
    var w = Math.ceil(b.maxX - b.minX + pad * 2);
    var h = Math.ceil(b.maxY - b.minY + pad * 2);
    var nodeMap = {};
    st.model.forEach(function (n) { nodeMap[n.name] = n; });
    var parts = [];
    parts.push('<svg xmlns="' + NS + '" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">');
    parts.push('<title>' + escXml('ER 图 · ' + (st.options.database || '')) + '</title>');
    parts.push('<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="' + c.bg + '"/>');
    parts.push('<g transform="translate(' + r2(-x0) + ' ' + r2(-y0) + ')">');
    parts.push('<g class="er-export-edges">');
    var routes = buildRoutes(st.rels, nodeMap);
    st.rels.forEach(function (r, i) { parts.push(edgeSvg(r, routes[i], c)); });
    parts.push('</g>');
    parts.push('<g class="er-export-nodes">');
    st.model.forEach(function (n) { parts.push(nodeSvg(n, c, fonts)); });
    parts.push('</g></g></svg>');
    // 导出时不带交互用的 hit path（不影响显示，但更干净）
    return { text: parts.join('').replace(/<path class="er-edge-hit"[^>]*\/>/g, ''), width: w, height: h };
  }

  function exportSvg() {
    if (!st.model.length) { toast('当前没有可导出的 ER 图', 'info'); return; }
    try {
      var info = exportSvgText();
      downloadBlob(new Blob([info.text], { type: 'image/svg+xml;charset=utf-8' }), exportBaseName() + '.svg');
      toast('已导出 ER 图 SVG', 'ok');
    } catch (e) {
      toast('导出 SVG 失败：' + (e && e.message ? e.message : e), 'err');
    }
  }

  function exportPng() {
    if (!st.model.length) { toast('当前没有可导出的 ER 图', 'info'); return; }
    try {
      var info = exportSvgText();
      var scale = 2;
      var img = new Image();
      img.onload = function () {
        try {
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(info.width * scale));
          canvas.height = Math.max(1, Math.round(info.height * scale));
          var ctx = canvas.getContext('2d');
          ctx.scale(scale, scale);
          ctx.drawImage(img, 0, 0);
          var filename = exportBaseName() + '.png';
          var done = function (blob) {
            if (!blob) { toast('导出 PNG 失败', 'err'); return; }
            downloadBlob(blob, filename);
            toast('已导出 ER 图 PNG', 'ok');
          };
          if (canvas.toBlob) {
            canvas.toBlob(done, 'image/png');
          } else {
            var a = document.createElement('a');
            a.href = canvas.toDataURL('image/png');
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            toast('已导出 ER 图 PNG', 'ok');
          }
        } catch (e) {
          toast('导出 PNG 失败：' + (e && e.message ? e.message : e), 'err');
        }
      };
      img.onerror = function () { toast('导出 PNG 失败', 'err'); };
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(info.text);
    } catch (e) {
      toast('导出 PNG 失败：' + (e && e.message ? e.message : e), 'err');
    }
  }

  /* ---------- 初始化与事件绑定 ---------- */
  function init() {
    if (st.inited) return;
    st.inited = true;
    var stage = $('erStage');
    if (!stage) return;

    function bind(id, fn) {
      var el = $(id);
      if (el) el.addEventListener('click', fn);
    }
    bind('erZoomOut', function () { zoomCenter(1 / 1.18); });
    bind('erZoomIn', function () { zoomCenter(1.18); });
    bind('erZoomLabel', resetZoom);
    bind('erFit', function () { fitView(); focusStage(); });
    bind('erExportPng', exportPng);
    bind('erExportSvg', exportSvg);
    bind('erRefresh', function () { if (st.cb.onRefresh) st.cb.onRefresh(); });
    bind('erClose', function () { if (st.cb.onClose) st.cb.onClose(); });
    var onlyBox = $('erOnlyRelated');
    if (onlyBox) onlyBox.addEventListener('change', onOnlyRelatedChange);
    var viewsBox = $('erShowViews');
    if (viewsBox) viewsBox.addEventListener('change', onShowViewsChange);

    stage.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    stage.addEventListener('wheel', onWheel, { passive: false });
    stage.addEventListener('keydown', onStageKeyDown);
    stage.addEventListener('dblclick', function (event) {
      if (!st.open) return;
      var nodeEl = event.target.closest ? event.target.closest('.er-node') : null;
      if (!nodeEl) return;
      event.preventDefault();
      var name = nodeEl.getAttribute('data-er-table');
      if (name && st.cb.onShowStructure) st.cb.onShowStructure(name);
    });
    window.addEventListener('resize', function () {
      if (!st.open) return;
      applyViewTransform();
    });
  }

  /* ---------- 数据入口 ---------- */
  function applyData(opts, initial) {
    opts = opts || {};
    var prevDb = st.options.database || '';
    var prevConn = st.options.connectionName || '';
    st.options = {
      database: opts.database || '',
      connectionName: opts.connectionName || '',
      connectionType: opts.connectionType || ''
    };
    st.loading = !!opts.loading;
    st.error = opts.error || '';
    var sameContext = !initial && prevDb === st.options.database
      && prevConn === st.options.connectionName && !!st.options.database;

    var all = (opts.tables || []).map(normalizeTable).filter(function (t) { return !!t.name; });
    var byName = {};
    all.forEach(function (t) { byName[t.name] = t; });
    st.tables = all;
    st.allRels = buildRels(all, byName);

    if (!sameContext) {
      st.selected = '';
      st.focus = '';
      st.onlyRelated = false;
      st.showViews = true;
    }
    if (initial) {
      st.focus = opts.focusTable || '';
      st.selected = st.focus;
      st.view = { x: 0, y: 0, k: 1 };
    } else if (opts.focusTable) {
      st.focus = opts.focusTable;
      st.selected = opts.focusTable;
    }
    if (st.selected && !byName[st.selected]) st.selected = '';
    if (st.focus && !byName[st.focus]) st.focus = '';

    if (st.loading && !st.tables.length) {
      st.model = [];
      st.rels = [];
      st.bounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
      renderSvg();
      return;
    }
    rebuildLayout();
    renderSvg();
    if (initial || !sameContext) scheduleView();
    else applyViewTransform();
  }

  function open(opts) {
    opts = opts || {};
    st.open = true;
    st.loading = false;
    st.error = '';
    st.model = [];
    st.rels = [];
    st.options = { database: '', connectionName: '', connectionType: '' };
    st.cb = {
      onRefresh: opts.onRefresh || null,
      onClose: opts.onClose || null,
      onShowStructure: opts.onShowStructure || null,
      onToast: opts.onToast || null
    };
    init();
    applyData(opts, true);
    focusStage();
  }

  function setData(opts) {
    if (!st.open) return;
    applyData(opts || {}, false);
  }

  function show() {
    st.open = true;
    init();
  }

  function hide() {
    st.open = false;
    st.rafToken++;
    st.drag = null;
    st.pan = null;
    var stage = $('erStage');
    if (stage) {
      stage.classList.remove('er-dragging-node');
      stage.classList.remove('er-panning');
    }
  }

  function refreshTheme() {
    if (!st.open || !st.tables.length && !st.model.length) return;
    renderSvg();
  }

  function handleEscape() {
    if (!st.open) return false;
    if (st.selected) {
      selectTable('');
      return true;
    }
    if (st.cb.onClose) {
      st.cb.onClose();
      return true;
    }
    return false;
  }

  function setLoading(value) {
    st.loading = !!value;
    updateToolbar();
  }

  window.DBErDiagram = {
    open: open,
    setData: setData,
    setLoading: setLoading,
    show: show,
    hide: hide,
    refreshTheme: refreshTheme,
    handleEscape: handleEscape,
    isOpen: function () { return st.open; }
  };
})();
