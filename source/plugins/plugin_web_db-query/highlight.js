/* SQL syntax highlighting for the editor.
 *
 * The visible text lives in #sqlHighlight, and the transparent textarea sits
 * above it carrying the caret and selection. The local tokenizer paints
 * immediately; when the formatter plugin is available its span colors replace
 * the local colors (same behavior as the previous DB Query plugin).
 */
(function () {
  'use strict';

  var SQL_KEYWORDS = ('SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE JOIN LEFT RIGHT INNER OUTER FULL ON GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL AS DISTINCT CREATE TABLE ALTER DROP INDEX VIEW AND OR NOT IN LIKE BETWEEN IS NULL EXISTS CASE WHEN THEN ELSE END WITH RECURSIVE BEGIN COMMIT ROLLBACK GRANT REVOKE DESC ASC EXPLAIN SHOW DESCRIBE DATABASE DATABASES SCHEMA TABLES TRUNCATE MERGE EXCEPT INTERSECT OVER PARTITION USE').split(' ');
  SQL_KEYWORDS.sort(function (a, b) { return b.length - a.length; });
  var KEYWORD_ALT = SQL_KEYWORDS.join('|');
  var KEYWORD_RE = new RegExp('(^|[^A-Za-z0-9_])(' + KEYWORD_ALT + ')(?![A-Za-z0-9_])', 'g');
  var cache = new Map();
  var token = 0;
  var timer = 0;
  var raf = null;
  var blockedUntil = 0;
  var inlineHint = null;

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function escapeHtmlChunk(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function wsMarkRangesIn(slice) {
    var ranges = [];
    var re = /[ \t\u00A0\u3000]+(?=\n)|[ \t\u00A0\u3000]+$/g;
    var m;
    while ((m = re.exec(slice))) ranges.push([m.index, m.index + m[0].length]);
    re = /[ \t\u00A0\u3000]{2,}/g;
    while ((m = re.exec(slice))) ranges.push([m.index, m.index + m[0].length]);
    re = /[\t\u00A0\u3000]/g;
    while ((m = re.exec(slice))) ranges.push([m.index, m.index + 1]);
    ranges.sort(function (a, b) { return a[0] - b[0]; });
    var out = [];
    ranges.forEach(function (range) {
      if (out.length && range[0] <= out[out.length - 1][1]) {
        out[out.length - 1][1] = Math.max(out[out.length - 1][1], range[1]);
      } else {
        out.push(range);
      }
    });
    return out;
  }

  function wsMarkHtml(chunk) {
    return '<span class="ws-mark">' + chunk + '</span>';
  }

  function buildHighlightHtmlFromSpans(text, spans) {
    if (!spans || !spans.length) return buildLocalSqlHighlightHtml(text);
    var arr = spans.map(function (span) {
      return {
        start: span.start | 0,
        length: span.length | 0,
        color: span.color,
        bold: !!span.bold,
        italic: !!span.italic
      };
    });
    arr.sort(function (a, b) { return (a.start - b.start) || (b.length - a.length); });
    var wsRanges = wsMarkRangesIn(text);
    function gapHtml(from, to) {
      var out = '';
      var pos = from;
      wsRanges.forEach(function (range) {
        if (range[1] <= pos) return;
        if (range[0] >= to) return;
        var a = Math.max(range[0], pos);
        var b = Math.min(range[1], to);
        if (a > pos) out += escapeHtmlChunk(text.slice(pos, a));
        out += wsMarkHtml(escapeHtmlChunk(text.slice(a, b)));
        pos = b;
      });
      if (pos < to) out += escapeHtmlChunk(text.slice(pos, to));
      return out;
    }
    var out = '';
    var pos = 0;
    for (var i = 0; i < arr.length; i++) {
      var span = arr[i];
      if (span.length <= 0 || span.start < 0) continue;
      if (span.start < pos) {
        var overlap = pos - span.start;
        if (span.length <= overlap) continue;
        span.start = pos;
        span.length -= overlap;
      }
      if (span.start > pos) out += gapHtml(pos, span.start);
      var piece = escapeHtmlChunk(text.slice(span.start, span.start + span.length));
      var styles = [];
      if (span.color) styles.push('color:' + span.color);
      if (span.bold) styles.push('font-weight:700');
      if (span.italic) styles.push('font-style:italic');
      out += styles.length
        ? '<span style="' + styles.join(';') + '">' + piece + '</span>'
        : piece;
      pos = span.start + span.length;
    }
    if (pos < text.length) out += gapHtml(pos, text.length);
    return out;
  }

  function buildLocalSqlHighlightHtml(text) {
    if (!text) return '';
    var placeholders = [];
    function placehold(html) {
      placeholders.push(html);
      return String.fromCharCode(0xE000 + placeholders.length - 1);
    }
    var work = text;
    work = work.replace(/\/\*[\s\S]*?\*\//g, function (m) {
      return placehold('<span class="sql-cmt">' + escapeHtmlChunk(m) + '</span>');
    });
    work = work.replace(/--[^\n]*/g, function (m) {
      return placehold('<span class="sql-cmt">' + escapeHtmlChunk(m) + '</span>');
    });
    work = work.replace(/#[^\n]*/g, function (m) {
      return placehold('<span class="sql-cmt">' + escapeHtmlChunk(m) + '</span>');
    });
    work = work.replace(/'(?:[^'\\]|\\.|'')*'/g, function (m) {
      return placehold('<span class="sql-str">' + escapeHtmlChunk(m) + '</span>');
    });
    work = work.replace(/"(?:[^"\\]|\\.|"")*"/g, function (m) {
      return placehold('<span class="sql-str">' + escapeHtmlChunk(m) + '</span>');
    });
    work = work.replace(/\b\d+(?:\.\d+)?\b/g, function (m) {
      return placehold('<span class="sql-num">' + escapeHtmlChunk(m) + '</span>');
    });
    work = work.replace(new RegExp(KEYWORD_RE.source, 'gi'), function (m, p1, p2) {
      var prefix = p1 ? escapeHtmlChunk(p1) : '';
      return placehold(prefix + '<span class="sql-kw">' + escapeHtmlChunk(p2) + '</span>');
    });
    work = work.replace(/[ \t\u00A0\u3000]+(?=\n)|[ \t\u00A0\u3000]+$|[ \t\u00A0\u3000]{2,}|[\t\u00A0\u3000]/g, function (m) {
      return placehold(wsMarkHtml(escapeHtmlChunk(m)));
    });
    var out = escapeHtmlChunk(work);
    out = out.replace(/[\uE000-\uF8FF]/g, function (ch) {
      var index = ch.charCodeAt(0) - 0xE000;
      return index < placeholders.length ? placeholders[index] : '';
    });
    return out;
  }

  function syncSqlHighlightScroll() {
    var input = document.getElementById('sqlInput');
    var highlight = document.getElementById('sqlHighlight');
    if (!input || !highlight) return;
    highlight.scrollTop = input.scrollTop;
    highlight.scrollLeft = input.scrollLeft;
  }

  // redis-cli style ghost text: paint the next argument template in the
  // highlight layer only, so it never becomes part of the textarea value.
  function removeInlineHint() {
    var highlight = document.getElementById('sqlHighlight');
    if (!highlight) return;
    var old = highlight.querySelectorAll('.cmd-hint');
    for (var i = 0; i < old.length; i++) old[i].remove();
  }

  function injectInlineHint() {
    removeInlineHint();
    var input = document.getElementById('sqlInput');
    var highlight = document.getElementById('sqlHighlight');
    if (!inlineHint || !inlineHint.text || !input || !highlight) return;
    var at = Number(inlineHint.at);
    if (!isFinite(at) || at < 0 || at > (input.value || '').length) return;
    var walker = document.createTreeWalker(highlight, NodeFilter.SHOW_TEXT, null, false);
    var node;
    var offset = 0;
    while ((node = walker.nextNode())) {
      var len = node.nodeValue.length;
      if (offset + len >= at) {
        var range = document.createRange();
        range.setStart(node, at - offset);
        range.collapse(true);
        var span = document.createElement('span');
        span.className = 'cmd-hint';
        span.textContent = inlineHint.text;
        range.insertNode(span);
        return;
      }
      offset += len;
    }
  }

  function setInlineHint(hint) {
    inlineHint = hint;
    injectInlineHint();
  }

  function applySqlHighlight() {
    var input = document.getElementById('sqlInput');
    var highlight = document.getElementById('sqlHighlight');
    if (!input || !highlight) return;
    var text = input.value || '';
    if (!text) {
      highlight.innerHTML = '';
      token++;
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
      syncSqlHighlightScroll();
      return;
    }
    var theme = currentTheme();
    var key = theme + '\u0000' + text;
    var cached = cache.get(key);
    if (cached !== undefined) {
      if (cache.size > 1) {
        cache.delete(key);
        cache.set(key, cached);
      }
      highlight.innerHTML = cached;
      syncSqlHighlightScroll();
      injectInlineHint();
      return;
    }
    highlight.innerHTML = buildLocalSqlHighlightHtml(text);
    syncSqlHighlightScroll();
    injectInlineHint();
    scheduleFormatterHighlight(text, theme);
  }

  function scheduleFormatterHighlight(text, theme) {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    var requestToken = ++token;
    if (!window.xtool || typeof window.xtool.invoke !== 'function') return;
    if (Date.now() < blockedUntil) return;
    timer = setTimeout(function () {
      timer = 0;
      if (requestToken !== token) return;
      window.xtool.invoke('formatter.highlight', {
        text: text,
        language: 3,
        dark: theme === 'dark'
      }).then(function (result) {
        if (requestToken !== token) return;
        if (!result || !Array.isArray(result.spans) || !result.spans.length) return;
        var html = buildHighlightHtmlFromSpans(text, result.spans);
        var key = theme + '\u0000' + text;
        if (cache.size > 60) {
          cache.delete(cache.keys().next().value);
        }
        cache.set(key, html);
        var inputNow = document.getElementById('sqlInput');
        var themeNow = currentTheme();
        if (inputNow && themeNow === theme && (inputNow.value || '') === text) {
          var highlight = document.getElementById('sqlHighlight');
          if (highlight) {
            highlight.innerHTML = html;
            syncSqlHighlightScroll();
            injectInlineHint();
          }
        }
      }).catch(function (error) {
        var code = error && (error.code || (error.payload && error.payload.code));
        if (code === 'FORMATTER_UNAVAILABLE' || code === 'METHOD_NOT_FOUND') {
          blockedUntil = Date.now() + 30000;
        } else {
          console.warn('[dbq] formatter.highlight', error);
        }
      });
    }, 160);
  }

  function scheduleSqlHighlight() {
    if (raf !== null) return;
    raf = window.requestAnimationFrame(function () {
      raf = null;
      applySqlHighlight();
    });
  }

  function invalidateSqlHighlight() {
    cache.clear();
    token++;
    blockedUntil = 0;
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    scheduleSqlHighlight();
  }

  document.addEventListener('DOMContentLoaded', function () {
    var input = document.getElementById('sqlInput');
    if (input) {
      input.addEventListener('scroll', syncSqlHighlightScroll, { passive: true });
    }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(scheduleSqlHighlight).catch(function () {});
    }
    scheduleSqlHighlight();
  });

  window.DBSqlHighlight = {
    schedule: scheduleSqlHighlight,
    apply: applySqlHighlight,
    sync: syncSqlHighlightScroll,
    invalidate: invalidateSqlHighlight,
    setInlineHint: setInlineHint
  };
})();
