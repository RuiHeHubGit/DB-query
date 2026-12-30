(function (global) {
  'use strict';

  /*
   * Context-aware SQL completion.
   *
   * The editor knows the schema and the current token, but a flat list of
   * keywords is not enough: after SELECT * the useful next step is usually a
   * FROM table, a WHERE clause should offer columns/operators, and so on.
   * This module tokenizes the statement, tracks parenthesis scopes and picks
   * the clause that actually surrounds the caret.  The app layer only has to
   * pass the schema and the current token prefix.
   */

  var SINGLE_CLAUSE = {
    SELECT: 'SELECT',
    FROM: 'FROM',
    WHERE: 'WHERE',
    HAVING: 'HAVING',
    LIMIT: 'LIMIT',
    OFFSET: 'OFFSET',
    SET: 'SET',
    VALUES: 'VALUES',
    INTO: 'INTO',
    UPDATE: 'UPDATE',
    INSERT: 'INSERT',
    REPLACE: 'REPLACE',
    DELETE: 'DELETE',
    TABLE: 'TABLE',
    TABLES: 'TABLES',
    DESCRIBE: 'DESCRIBE',
    EXPLAIN: 'EXPLAIN',
    SHOW: 'SHOW',
    JOIN: 'JOIN',
    STRAIGHT_JOIN: 'JOIN',
    UNION: 'UNION',
    ON: 'ON',
    USING: 'USING',
    RETURNING: 'RETURNING'
  };

  var QUERY_STARTS = {
    SELECT: true,
    UPDATE: true,
    INSERT: true,
    REPLACE: true,
    DELETE: true
  };

  var TABLE_CLAUSES = {
    FROM: true,
    JOIN: true,
    UPDATE: true,
    INTO: true,
    TABLE: true,
    TABLES: true,
    DESCRIBE: true
  };

  var CONDITION_CLAUSES = {
    WHERE: true,
    HAVING: true,
    ON: true,
    USING: true
  };

  var OPERAND_KEYWORDS = {
    AND: true,
    OR: true,
    NOT: true,
    LIKE: true,
    IN: true,
    IS: true,
    BETWEEN: true,
    EXISTS: true,
    CASE: true,
    WHEN: true,
    THEN: true,
    ELSE: true,
    DIV: true,
    MOD: true,
    REGEXP: true,
    RLIKE: true,
    XOR: true
  };

  var CONDITION_OPERAND_SUGGESTIONS = [
    'NOT', 'CASE', 'WHEN', 'THEN', 'ELSE', 'EXISTS', 'NULL', 'TRUE', 'FALSE',
    'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP'
  ];

  var CONDITION_OPERATOR_SUGGESTIONS = [
    'AND', 'OR', 'NOT', 'IN', 'LIKE', 'BETWEEN', 'IS', 'REGEXP', 'RLIKE', 'XOR',
    'DIV', 'MOD'
  ];

  var SELECT_CLAUSE_KEYWORDS = [
    'DISTINCT', 'ALL', 'FROM', 'AS', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
    'EXISTS'
  ];

  var GROUP_BY_KEYWORDS = ['HAVING', 'ORDER BY', 'LIMIT', 'OFFSET'];
  var ORDER_BY_KEYWORDS = ['ASC', 'DESC', 'NULLS', 'LIMIT', 'OFFSET'];
  var VALUE_KEYWORDS = ['NULL', 'TRUE', 'FALSE', 'DEFAULT'];

  var PUNCTUATION = '(),.;=<>+-*/%!|&^~[]{}:?\\';

  function isPunctuation(ch) {
    return PUNCTUATION.indexOf(ch) >= 0;
  }

  function tokenize(sql) {
    var tokens = [];
    var i = 0;
    var n = sql.length;
    var depth = 0;

    function push(type, value, start, end) {
      tokens.push({
        type: type,
        value: value,
        upper: type === 'word' ? value.toUpperCase() : '',
        depth: depth,
        start: start,
        end: end
      });
    }

    while (i < n) {
      var ch = sql[i];
      var next = sql[i + 1];

      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      if (ch === '-' && next === '-') {
        i += 2;
        while (i < n && sql[i] !== '\n') i++;
        continue;
      }
      if (ch === '#') {
        i++;
        while (i < n && sql[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        i = Math.min(n, i + 2);
        continue;
      }

      if (ch === '\'' || ch === '"' || ch === '`') {
        var quote = ch;
        var start = i;
        var value = '';
        i++;
        while (i < n) {
          var qc = sql[i];
          if (qc === '\\' && quote !== '`') {
            value += sql[i + 1] || '';
            i += 2;
            continue;
          }
          if (qc === quote) {
            if (sql[i + 1] === quote) {
              value += quote;
              i += 2;
              continue;
            }
            i++;
            break;
          }
          value += qc;
          i++;
        }
        push(quote === '\'' ? 'string' : 'ident', value, start, i);
        continue;
      }

      if (ch === '(') {
        push('punct', '(', i, i + 1);
        depth++;
        i++;
        continue;
      }
      if (ch === ')') {
        if (depth > 0) depth--;
        push('punct', ')', i, i + 1);
        i++;
        continue;
      }
      if (isPunctuation(ch)) {
        push('punct', ch, i, i + 1);
        i++;
        continue;
      }

      var wordStart = i;
      var word = '';
      while (i < n) {
        var wc = sql[i];
        if (/\s/.test(wc) || wc === '\'' || wc === '"' || wc === '`' || wc === '(' || wc === ')') break;
        if (isPunctuation(wc)) break;
        word += wc;
        i++;
      }
      if (i === wordStart) {
        /* Safety valve: never let malformed input hang the editor. */
        i++;
        continue;
      }
      push(/^[0-9]+(?:\.[0-9]+)?$/.test(word) ? 'number' : 'word', word, wordStart, i);
    }

    return { tokens: tokens, depth: depth };
  }

  function scan(sql) {
    var tokenized = tokenize(sql);
    var tokens = tokenized.tokens;
    var clauses = [];
    var parents = { 0: -1 };
    var scopes = [{
      id: 0,
      depth: 0,
      seenQuery: false,
      queryType: ''
    }];
    var stack = [scopes[0]];
    var nextScopeId = 1;

    for (var i = 0; i < tokens.length; i++) {
      var token = tokens[i];

      if (token.type === 'punct') {
        if (token.value === '(') {
          var parent = stack[stack.length - 1];
          var child = {
            id: nextScopeId++,
            depth: parent.depth + 1,
            seenQuery: false,
            queryType: ''
          };
          parents[child.id] = parent.id;
          scopes.push(child);
          stack.push(child);
        } else if (token.value === ')') {
          if (stack.length > 1) stack.pop();
        }
        continue;
      }

      if (token.type !== 'word') continue;

      var scope = stack[stack.length - 1];
      var word = token.upper;
      var clauseName = '';
      var endIndex = i;

      if (i === 0 && word === 'DESC' && token.depth === 0) {
        clauseName = 'DESCRIBE';
      } else if (word === 'GROUP' || word === 'ORDER') {
        var by = tokens[i + 1];
        if (by && by.type === 'word' && by.upper === 'BY' && by.depth === token.depth) {
          clauseName = word === 'GROUP' ? 'GROUP BY' : 'ORDER BY';
          endIndex = i + 1;
        }
      } else if (SINGLE_CLAUSE[word]) {
        clauseName = SINGLE_CLAUSE[word];
      }

      if (!clauseName) continue;

      var isQueryStart = !!QUERY_STARTS[clauseName];
      if (isQueryStart) {
        scope.queryType = clauseName;
        scope.seenQuery = true;
      }

      if (token.depth === 0 || isQueryStart || scope.seenQuery) {
        clauses.push({
          name: clauseName,
          depth: token.depth,
          scopeId: scope.id,
          start: i,
          end: endIndex,
          queryType: scope.queryType
        });
      }

      if (endIndex !== i) i = endIndex;
    }

    var currentScope = stack[stack.length - 1];
    return {
      tokens: tokens,
      depth: currentScope.depth,
      currentScopeId: currentScope.id,
      parents: parents,
      clauses: clauses
    };
  }

  function ancestors(scanResult) {
    var output = [];
    var current = scanResult.currentScopeId;
    while (current !== undefined && current !== null) {
      output.push(current);
      if (current === 0) break;
      current = scanResult.parents[current];
    }
    return output;
  }

  function pickClause(scanResult) {
    var chain = ancestors(scanResult);
    for (var c = 0; c < chain.length; c++) {
      var scopeId = chain[c];
      var found = null;
      for (var i = 0; i < scanResult.clauses.length; i++) {
        var clause = scanResult.clauses[i];
        if (clause.scopeId === scopeId && (!found || clause.start > found.start)) {
          found = clause;
        }
      }
      if (found) return found;
    }
    return null;
  }

  function pendingWords(prefixScan, clause, queryType) {
    var tokens = prefixScan.tokens;
    if (!tokens.length) return [];
    var last = tokens[tokens.length - 1];
    if (last.type !== 'word') return [];
    var word = last.upper;
    var clauseName = clause ? clause.name : '';
    var kind = String(queryType || '').toUpperCase();
    if (word === 'GROUP' || word === 'ORDER') {
      if (clauseName === 'WHERE' || clauseName === 'HAVING'
        || clauseName === 'ON' || clauseName === 'USING' || clauseName === 'SET') {
        return [];
      }
      return ['BY'];
    }
    if (word === 'LEFT' || word === 'RIGHT' || word === 'FULL') {
      if (clauseName !== 'FROM' && clauseName !== 'JOIN') return [];
      return ['OUTER JOIN', 'JOIN'];
    }
    if (word === 'INNER' || word === 'OUTER' || word === 'CROSS' || word === 'NATURAL') {
      if (clauseName !== 'FROM' && clauseName !== 'JOIN') return [];
      return ['JOIN'];
    }
    if (word === 'UNION') {
      if (clauseName === 'WHERE' || clauseName === 'HAVING'
        || clauseName === 'ON' || clauseName === 'USING') {
        return [];
      }
      return ['ALL', 'SELECT'];
    }
    if (word === 'DUPLICATE') {
      return clauseName === 'ON' && kind === 'INSERT' ? ['KEY'] : [];
    }
    return [];
  }

  function analyze(prefixSql, fullSql) {
    var prefix = String(prefixSql || '');
    var full = String(fullSql || '');
    var prefixScan = scan(prefix);
    var fullScan = full ? scan(full) : prefixScan;
    var clause = pickClause(prefixScan);
    var result = {
      clause: clause ? clause.name : '',
      queryType: clause ? (clause.queryType || '') : '',
      clauseDepth: clause ? clause.depth : 0,
      depth: prefixScan.depth,
      sameScope: true,
      expectTable: false,
      expectOperand: false,
      tablePresent: false,
      insertColumns: false,
      hasFrom: false,
      pending: []
    };

    if (!clause) return result;

    result.pending = pendingWords(prefixScan, clause, clause.queryType);
    result.sameScope = prefixScan.currentScopeId === clause.scopeId;

    var content = [];
    for (var i = clause.end + 1; i < prefixScan.tokens.length; i++) {
      var token = prefixScan.tokens[i];
      if (token.depth === clause.depth) content.push(token);
    }

    if (clause.name === 'SELECT' && clause.queryType === 'SELECT') {
      result.hasFrom = fullScan.clauses.some(function (item) {
        return item.name === 'FROM' && item.scopeId === clause.scopeId && item.start > clause.start;
      });
    }

    if (TABLE_CLAUSES[clause.name]) {
      var identifiers = 0;
      var last = null;
      for (var t = 0; t < content.length; t++) {
        var item = content[t];
        if (item.type === 'word' || item.type === 'ident') identifiers++;
        if (item.type !== 'punct' || item.value !== '(') last = item;
      }
      result.tablePresent = identifiers > 0;
      result.expectTable = result.tablePresent
        ? !!(last && last.type === 'punct' && last.value === ',')
        : true;
      if (clause.name === 'INTO'
        && (clause.queryType === 'INSERT' || clause.queryType === 'REPLACE')
        && prefixScan.currentScopeId !== clause.scopeId) {
        result.insertColumns = true;
      }
    }

    if (CONDITION_CLAUSES[clause.name]) {
      if (!content.length) {
        result.expectOperand = true;
      } else {
        var operandLast = content[content.length - 1];
        if (operandLast.type === 'word') {
          result.expectOperand = !!OPERAND_KEYWORDS[operandLast.upper];
        } else if (operandLast.type === 'punct') {
          result.expectOperand = operandLast.value !== ')' && operandLast.value !== ']';
        } else {
          result.expectOperand = false;
        }
      }
      if (clause.name === 'USING') result.expectOperand = true;
    }

    return result;
  }

  function addCandidate(items, seen, prefix, name, type, detail, insert, cursorBack, ignorePrefix) {
    if (!name) return;
    var lower = String(name).toLowerCase();
    if (!ignorePrefix && prefix && lower.indexOf(prefix) !== 0) return;
    var key = type + ':' + lower;
    if (seen[key]) return;
    seen[key] = true;
    items.push({
      name: String(name),
      type: type,
      detail: detail || '',
      insert: insert !== undefined ? String(insert) : String(name),
      cursorBack: Number(cursorBack) || 0
    });
  }

  function defaultQuote(name) {
    var value = String(name || '');
    if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(value)) return value;
    return '`' + value.replace(/`/g, '``') + '`';
  }

  function findTable(tables, name) {
    var target = String(name || '').replace(/`/g, '').trim().toLowerCase();
    if (!target) return null;
    var dot = target.lastIndexOf('.');
    if (dot >= 0) target = target.slice(dot + 1).trim();
    for (var i = 0; i < tables.length; i++) {
      if (String(tables[i].name || '').toLowerCase() === target) return tables[i];
    }
    return null;
  }

  function afterTableKeywords(analysis) {
    var clause = analysis.clause;
    var kind = (analysis.queryType || '').toUpperCase();

    if (clause === 'JOIN') {
      return ['ON', 'USING', 'WHERE', 'JOIN', 'LEFT JOIN', 'RIGHT JOIN',
        'INNER JOIN', 'OUTER JOIN', 'FULL JOIN', 'CROSS JOIN', 'GROUP BY',
        'ORDER BY', 'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'UNION ALL'];
    }
    if (kind === 'UPDATE') {
      return ['SET', 'WHERE', 'ORDER BY', 'LIMIT'];
    }
    if (kind === 'DELETE') {
      return ['WHERE', 'JOIN', 'LEFT JOIN', 'INNER JOIN', 'ORDER BY', 'LIMIT',
        'USING', 'UNION', 'UNION ALL'];
    }
    if (kind === 'INSERT' || kind === 'REPLACE') {
      return ['VALUES', 'SELECT', 'DEFAULT', 'SET', 'ON DUPLICATE KEY UPDATE'];
    }
    if (clause === 'FROM') {
      return ['AS', 'WHERE', 'JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN',
        'OUTER JOIN', 'FULL JOIN', 'CROSS JOIN', 'GROUP BY', 'ORDER BY',
        'HAVING', 'LIMIT', 'OFFSET', 'UNION', 'UNION ALL'];
    }
    return ['WHERE', 'JOIN', 'GROUP BY', 'ORDER BY', 'HAVING', 'LIMIT', 'UNION'];
  }

  function suggest(options) {
    options = options || {};
    var items = [];
    var seen = {};
    var prefix = String(options.prefix || '').toLowerCase();
    var tables = options.tables || [];
    var refs = options.refs || { tables: [], aliases: {} };
    var functions = options.functions || [];
    var keywords = options.keywords || [];
    var quote = typeof options.quote === 'function' ? options.quote : defaultQuote;
    var analysis = options.analysis || analyze(options.prefixSql || '', options.fullSql || '');
    var clause = analysis.clause || '';

    function add(name, type, detail, insert, cursorBack, ignorePrefix) {
      addCandidate(items, seen, prefix, name, type, detail, insert, cursorBack, ignorePrefix);
    }
    function addKeyword(name) {
      add(name, 'keyword', '', name);
    }
    function addKeywords(list) {
      (list || []).forEach(addKeyword);
    }
    function addFunction(name) {
      add(name, 'function', '', name + '()', 1);
    }
    function addFunctions() {
      functions.forEach(addFunction);
    }
    function findTableByName(name) {
      return findTable(tables, name);
    }
    function addColumnsOf(table) {
      (table.columns || []).forEach(function (column) {
        add(column.name, 'column', table.name + (column.type ? ' · ' + column.type : ''),
          quote(column.name));
      });
    }
    function addReferencedColumns() {
      var used = {};
      refs.tables.forEach(function (name) {
        var table = findTableByName(name);
        var key = table ? String(table.name).toLowerCase() : '';
        if (!table || used[key]) return;
        used[key] = true;
        addColumnsOf(table);
      });
      if (!Object.keys(used).length) {
        tables.forEach(addColumnsOf);
      }
    }
    function addTable(name, detail, insert, ignorePrefix) {
      add(name, 'table', detail, insert, 0, ignorePrefix);
    }
    function addPlainTables() {
      tables.forEach(function (table) {
        addTable(table.name, table.comment || '', quote(table.name), false);
      });
    }
    function prefixMatches(word) {
      return word.indexOf(prefix) === 0;
    }
    function addConditionKeywords(operand) {
      addKeywords(operand ? CONDITION_OPERAND_SUGGESTIONS : CONDITION_OPERATOR_SUGGESTIONS);
    }

    if (options.mode === 'qualified') {
      var qualifierName = (refs.aliases && refs.aliases[String(options.qualifier || '').toLowerCase()])
        || options.qualifier || '';
      var target = findTableByName(qualifierName);
      if (target) addColumnsOf(target);
      return items;
    }

    if (analysis.pending && analysis.pending.length) {
      addKeywords(analysis.pending);
      return items;
    }

    if (clause === 'SELECT') {
      var hasFrom = !!analysis.hasFrom;
      var tableSnippetAllowed = !hasFrom && analysis.sameScope;
      if (tableSnippetAllowed && prefixMatches('from')) {
        addKeyword('FROM');
        tables.forEach(function (table) {
          addTable(table.name, '补全 FROM', 'FROM ' + quote(table.name), true);
        });
      }
      addReferencedColumns();
      addFunctions();
      addKeywords(SELECT_CLAUSE_KEYWORDS.filter(function (word) {
        return (hasFrom || !tableSnippetAllowed) ? word !== 'FROM' : true;
      }));
      if (tableSnippetAllowed && !prefixMatches('from')) {
        tables.forEach(function (table) {
          addTable(table.name, '补全 FROM', 'FROM ' + quote(table.name), false);
        });
      }
      return items;
    }

    if (analysis.insertColumns) {
      addReferencedColumns();
      return items;
    }

    if (clause === 'INTO' && (analysis.queryType === 'INSERT' || analysis.queryType === 'REPLACE')) {
      addKeywords(['VALUES', 'SELECT', 'DEFAULT', 'SET', 'ON DUPLICATE KEY UPDATE']);
      return items;
    }

    if (clause === 'INSERT' || clause === 'REPLACE') {
      if (prefixMatches('into')) {
        addKeyword('INTO');
        tables.forEach(function (table) {
          addTable(table.name, '补全 INTO', 'INTO ' + quote(table.name), true);
        });
      } else {
        tables.forEach(function (table) {
          addTable(table.name, '补全 INTO', 'INTO ' + quote(table.name), false);
        });
      }
      return items;
    }

    if (clause === 'DELETE') {
      if (prefixMatches('from')) {
        addKeyword('FROM');
        tables.forEach(function (table) {
          addTable(table.name, '补全 FROM', 'FROM ' + quote(table.name), true);
        });
      } else {
        tables.forEach(function (table) {
          addTable(table.name, '补全 FROM', 'FROM ' + quote(table.name), false);
        });
      }
      return items;
    }

    if (analysis.expectTable) {
      addPlainTables();
      return items;
    }

    if (CONDITION_CLAUSES[clause]) {
      if (analysis.expectOperand || clause === 'USING') {
        addReferencedColumns();
        addFunctions();
        addConditionKeywords(true);
      } else {
        addConditionKeywords(false);
      }
      return items;
    }

    if (clause === 'GROUP BY') {
      addReferencedColumns();
      addFunctions();
      addKeywords(GROUP_BY_KEYWORDS);
      return items;
    }

    if (clause === 'ORDER BY') {
      addReferencedColumns();
      addFunctions();
      addKeywords(ORDER_BY_KEYWORDS);
      return items;
    }

    if (clause === 'SET') {
      addReferencedColumns();
      addFunctions();
      addKeywords(['WHERE', 'ORDER BY', 'LIMIT']);
      return items;
    }

    if (clause === 'VALUES') {
      addFunctions();
      addKeywords(VALUE_KEYWORDS);
      return items;
    }

    if (TABLE_CLAUSES[clause] || clause === 'RETURNING') {
      addKeywords(afterTableKeywords(analysis));
      return items;
    }

    /* Unknown/plain statement: keep the schema-aware fallback. */
    addReferencedColumns();
    addPlainTables();
    addFunctions();
    addKeywords(keywords);
    return items;
  }

  var api = {
    analyze: analyze,
    suggest: suggest,
    tokenize: tokenize
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.DBSqlHints = api;
})(typeof window !== 'undefined' ? window : this);
