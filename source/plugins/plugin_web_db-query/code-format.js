/* code-format.js — 编辑器 SQL / JSON / ES Dev Tools 格式化。
   排版方式与 Formatter 插件一致：SQL 关键字分句换行、列表逗号换行并缩进 2 空格，
   注释独立成行，JSON 按 4 空格缩进（Qt QJsonDocument::Indented 风格），重复格式化幂等。 */
(function () {
  'use strict';

  var SQL_WORDS = ('SELECT FROM WHERE AND OR NOT NULL IS IN LIKE BETWEEN JOIN LEFT RIGHT INNER OUTER FULL CROSS ON AS GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL DISTINCT INSERT INTO VALUES UPDATE SET DELETE REPLACE CREATE ALTER DROP TABLE TABLES DATABASE DATABASES SHOW DESCRIBE DESC EXPLAIN INDEX VIEW TRIGGER PROCEDURE FUNCTION IF EXISTS CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES DEFAULT COMMENT TRUE FALSE USE WITH').split(' ');
  var KEYWORDS = {};
  SQL_WORDS.forEach(function (w) { KEYWORDS[w] = true; });

  // 长短语优先，保证 ORDER BY / LEFT JOIN / CREATE TABLE 不被拆开
  var CLAUSE = [
    'SELECT', 'INSERT', 'DELETE',
    'CREATE\\s+TABLE', 'ALTER\\s+TABLE', 'DROP\\s+TABLE',
    'CREATE\\s+INDEX', 'CREATE\\s+VIEW', 'DROP\\s+INDEX', 'DROP\\s+VIEW',
    'CREATE', 'ALTER', 'DROP',
    'FROM', 'WHERE',
    'LEFT\\s+JOIN', 'RIGHT\\s+JOIN', 'INNER\\s+JOIN', 'FULL\\s+JOIN', 'OUTER\\s+JOIN',
    'CROSS\\s+JOIN', 'JOIN',
    'ON(?!\\s+UPDATE\\b)', '(?<!ON\\s)UPDATE',
    'AND', 'OR',
    'ORDER\\s+BY', 'GROUP\\s+BY', 'HAVING', 'LIMIT',
    'SET', 'VALUES', 'INTO'
  ].join('|');
  var CLAUSE_RE = new RegExp('\\b(' + CLAUSE + ')\\b', 'gi');
  var WORD_RE = /[A-Za-z_][A-Za-z0-9_$]*/g;
  var SQL_HINT = /\b(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|SHOW|DESCRIBE|DESC|EXPLAIN|WITH|FROM|WHERE|SET|VALUES|INTO|TRUNCATE|USE|UNION|HAVING|LIMIT|ORDER|GROUP)\b/i;
  var VERB_RE = /^(GET|POST|PUT|DELETE|HEAD|PATCH)\s+\//i;
  var MARK_START = '\u0001', MARK_END = '\u0002';

  function isQuote(ch) { return ch === "'" || ch === '"' || ch === '`'; }

  // 把字面量换成不含空白的占位符，避免折叠空白 / 断句时破坏字符串内容
  function literalize(text) {
    var literals = [], out = '', i = 0, n = text.length;
    while (i < n) {
      var ch = text.charAt(i);
      if (!isQuote(ch)) { out += ch; i++; continue; }
      var q = ch, lit = ch, j = i + 1;
      while (j < n) {
        var c = text.charAt(j);
        if (c === '\\' && q !== '`') { lit += c + (text.charAt(j + 1) || ''); j += 2; continue; }
        if (c === q) {
          lit += c;
          j++;
          if (text.charAt(j) === q) { lit += q; j++; continue; }
          break;
        }
        lit += c;
        j++;
      }
      literals.push(lit);
      out += MARK_START + (literals.length - 1) + MARK_END;
      i = j;
    }
    return { text: out, literals: literals };
  }

  // 顶层 / 一层括号内的逗号换行，缩进 2 空格（与 Formatter 插件 breakSqlListCommas 一致）
  function breakCommas(text) {
    var out = '', depth = 0, i = 0, n = text.length;
    while (i < n) {
      var ch = text.charAt(i);
      if (ch === '(') { depth++; out += ch; i++; continue; }
      if (ch === ')' && depth > 0) { depth--; out += ch; i++; continue; }
      if (ch === ',' && depth < 2) {
        out = out.replace(/[ \t]+$/, '');
        out += ',\n  ';
        i++;
        while (i < n && /[ \t]/.test(text.charAt(i))) i++;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  function formatSqlChunk(chunk) {
    var lit = literalize(String(chunk || ''));
    var text = lit.text.replace(/\s+/g, ' ').trim();
    if (!text) return '';
    // 关键字前断行，并把 SQL 关键字统一大写
    text = text.replace(CLAUSE_RE, function (match, kw) { return '\n' + kw.replace(/\s+/g, ' ').toUpperCase(); });
    text = text.replace(WORD_RE, function (word) {
      return KEYWORDS[word.toUpperCase()] ? word.toUpperCase() : word;
    });
    text = breakCommas(text);
    // 还原字面量
    text = text.replace(new RegExp(MARK_START + '(\\d+)' + MARK_END, 'g'), function (_, idx) {
      return lit.literals[Number(idx)] === undefined ? '' : lit.literals[Number(idx)];
    });
    return text.split('\n').map(function (line) { return line.replace(/[ \t]+$/, ''); })
      .join('\n').replace(/^\s*\n/, '').trim();
  }

  function sqlLineHasCode(buf, text, commentIndex) {
    var i = commentIndex - 1;
    while (i >= 0) {
      var ch = text.charAt(i);
      if (ch === '\n' || ch === '\r') break;
      if (!/\s/.test(ch)) return true;
      i--;
    }
    // buf 里同一行已有代码也算行尾注释
    return buf.replace(/^\s*\n?/, '').replace(/[\s\S]*\n/, '').trim().length > 0;
  }

  function formatSqlText(input) {
    var text = String(input || ''), result = [], buf = '', i = 0, n = text.length;
    function flush() {
      var formatted = formatSqlChunk(buf);
      buf = '';
      if (formatted) result.push(formatted);
    }
    while (i < n) {
      var ch = text.charAt(i), next = text.charAt(i + 1);
      if (isQuote(ch)) {
        var q = ch, j = i + 1;
        while (j < n) {
          var c = text.charAt(j);
          if (c === '\\' && q !== '`') { j += 2; continue; }
          if (c === q) {
            j++;
            if (text.charAt(j) === q) { j++; continue; }
            break;
          }
          j++;
        }
        buf += text.slice(i, j);
        i = j;
        continue;
      }
      var lineComment = ch === '#' || (ch === '-' && next === '-');
      var blockComment = ch === '/' && next === '*';
      if (lineComment || blockComment) {
        var trailing = sqlLineHasCode(buf, text, i);
        var end = i;
        if (lineComment) {
          while (end < n && text.charAt(end) !== '\n') end++;
          if (end < n) end++; // 吃掉行注释的换行
        } else {
          var close = text.indexOf('*/', i + 2);
          end = close < 0 ? n : close + 2;
        }
        var comment = text.slice(i, end).trim();
        flush();
        if (trailing && result.length) {
          result[result.length - 1] += '  ' + comment;
        } else {
          result.push(comment);
        }
        i = end;
        continue;
      }
      buf += ch;
      i++;
    }
    flush();
    return result.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function formatJsonText(input) {
    var text = String(input || '').trim();
    if (!text) return { error: '内容为空' };
    try {
      return { text: JSON.stringify(JSON.parse(text), null, 4) };
    } catch (e) {
      // 兼容一次粘贴多行 JSON（JSON Lines）
      var lines = text.split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
      var allJson = lines.length > 1 && lines.every(function (l) {
        try { JSON.parse(l); return true; } catch (err) { return false; }
      });
      if (allJson) {
        return { text: lines.map(function (l) { return JSON.stringify(JSON.parse(l), null, 4); }).join('\n\n') };
      }
      return { error: 'JSON 无效：' + (e && e.message ? e.message : String(e)) };
    }
  }

  function formatEsText(input) {
    var lines = String(input || '').replace(/\r\n?/g, '\n').split('\n');
    var prefix = [], blocks = [], cur = null;
    lines.forEach(function (line) {
      if (VERB_RE.test(line.trim())) {
        if (cur) blocks.push(cur);
        cur = [line.trim()];
      } else if (cur) {
        cur.push(line);
      } else {
        prefix.push(line);
      }
    });
    if (cur) blocks.push(cur);
    if (!blocks.length) return null;
    var out = blocks.map(function (block) {
      var head = block[0];
      var body = block.slice(1).join('\n').trim();
      if (!body) return head;
      var formatted = formatJsonText(body);
      return head + '\n' + (formatted.text || body);
    }).join('\n\n');
    var headText = prefix.join('\n').trim();
    return headText ? headText + '\n\n' + out : out;
  }

  function detect(text) {
    var t = String(text || '').trim();
    if (/^[\[{]/.test(t)) {
      try { JSON.parse(t); return 'json'; } catch (e) { /* fall through */ }
    }
    var first = '';
    var lines = t.split('\n');
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].trim()) { first = lines[i].trim(); break; }
    }
    if (VERB_RE.test(first)) return 'es';
    return 'sql';
  }

  // 返回 { text, kind } 或 { error }
  function format(text, options) {
    var t = String(text || '').trim();
    if (!t) return { error: '没有可格式化的内容' };
    var kind = (options && options.language) || detect(t);
    if (kind === 'json') {
      var json = formatJsonText(t);
      if (json.error) return { error: json.error };
      return { text: json.text, kind: 'JSON' };
    }
    if (kind === 'es') {
      var es = formatEsText(t);
      return es === null ? { error: '无法识别 ES Dev Tools 请求' } : { text: es, kind: 'ES Dev Tools' };
    }
    if (!SQL_HINT.test(t)) return { error: '当前内容不是可格式化的 SQL / JSON' };
    return { text: formatSqlText(t), kind: 'SQL' };
  }

  window.DBCodeFormat = { format: format, detect: detect, formatSql: formatSqlText, formatJson: formatJsonText, formatEs: formatEsText };
})();
