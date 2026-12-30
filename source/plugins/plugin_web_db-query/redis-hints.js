/* redis-cli style inline command hints for the DB Query editor.
 *
 * Shows the next argument template in a dimmed color right after the caret,
 * e.g. typing "get" renders "get key" with " key" in a faint color. The hint
 * is display-only: it never enters the textarea value, so typing simply
 * replaces it. Tab accepts the whole remaining template.
 */
(function () {
  'use strict';

  // n = command name, u = redis-cli syntax, d = short description, g = group.
  var COMMANDS = [
    // strings
    { n: 'GET', u: 'GET key', d: '获取字符串值', g: 'string' },
    { n: 'SET', u: 'SET key value [EX seconds] [PX ms] [NX|XX] [GET]', d: '设置字符串值', g: 'string' },
    { n: 'MGET', u: 'MGET key [key ...]', d: '批量获取', g: 'string' },
    { n: 'MSET', u: 'MSET key value [key value ...]', d: '批量设置', g: 'string' },
    { n: 'SETNX', u: 'SETNX key value', d: '仅当 key 不存在时设置', g: 'string' },
    { n: 'SETEX', u: 'SETEX key seconds value', d: '带过期时间设置', g: 'string' },
    { n: 'PSETEX', u: 'PSETEX key milliseconds value', d: '毫秒过期时间设置', g: 'string' },
    { n: 'GETSET', u: 'GETSET key value', d: '取值并写新值', g: 'string' },
    { n: 'INCR', u: 'INCR key', d: '整数加一', g: 'string' },
    { n: 'DECR', u: 'DECR key', d: '整数减一', g: 'string' },
    { n: 'INCRBY', u: 'INCRBY key increment', d: '整数增加指定值', g: 'string' },
    { n: 'DECRBY', u: 'DECRBY key decrement', d: '整数减少指定值', g: 'string' },
    { n: 'INCRBYFLOAT', u: 'INCRBYFLOAT key increment', d: '浮点数增加', g: 'string' },
    { n: 'APPEND', u: 'APPEND key value', d: '追加字符串', g: 'string' },
    { n: 'STRLEN', u: 'STRLEN key', d: '字符串长度', g: 'string' },
    { n: 'GETRANGE', u: 'GETRANGE key start end', d: '取子串', g: 'string' },
    { n: 'SETRANGE', u: 'SETRANGE key offset value', d: '从偏移量覆盖', g: 'string' },
    { n: 'GETBIT', u: 'GETBIT key offset', d: '读取位', g: 'bitmap' },
    { n: 'SETBIT', u: 'SETBIT key offset value', d: '设置位', g: 'bitmap' },
    { n: 'BITCOUNT', u: 'BITCOUNT key [start end]', d: '统计置位数', g: 'bitmap' },
    { n: 'BITOP', u: 'BITOP AND|OR|XOR|NOT destkey key [key ...]', d: '位运算', g: 'bitmap' },

    // keys
    { n: 'DEL', u: 'DEL key [key ...]', d: '删除键', g: 'key' },
    { n: 'UNLINK', u: 'UNLINK key [key ...]', d: '异步删除键', g: 'key' },
    { n: 'EXISTS', u: 'EXISTS key [key ...]', d: '判断键是否存在', g: 'key' },
    { n: 'TYPE', u: 'TYPE key', d: '键的类型', g: 'key' },
    { n: 'KEYS', u: 'KEYS pattern', d: '按模式查找键', g: 'key' },
    { n: 'SCAN', u: 'SCAN cursor [MATCH pattern] [COUNT count] [TYPE type]', d: '增量遍历键', g: 'key' },
    { n: 'EXPIRE', u: 'EXPIRE key seconds [NX|XX|GT|LT]', d: '设置秒级过期', g: 'key' },
    { n: 'PEXPIRE', u: 'PEXPIRE key milliseconds [NX|XX|GT|LT]', d: '设置毫秒级过期', g: 'key' },
    { n: 'EXPIREAT', u: 'EXPIREAT key timestamp', d: '设置过期时间戳', g: 'key' },
    { n: 'TTL', u: 'TTL key', d: '剩余秒数', g: 'key' },
    { n: 'PTTL', u: 'PTTL key', d: '剩余毫秒数', g: 'key' },
    { n: 'PERSIST', u: 'PERSIST key', d: '移除过期时间', g: 'key' },
    { n: 'RENAME', u: 'RENAME key newkey', d: '重命名键', g: 'key' },
    { n: 'RENAMENX', u: 'RENAMENX key newkey', d: '新键不存在时重命名', g: 'key' },
    { n: 'MOVE', u: 'MOVE key db', d: '移动到指定库', g: 'key' },
    { n: 'RANDOMKEY', u: 'RANDOMKEY', d: '随机返回一个键', g: 'key' },
    { n: 'DBSIZE', u: 'DBSIZE', d: '当前库键数量', g: 'server' },
    { n: 'FLUSHDB', u: 'FLUSHDB [ASYNC|SYNC]', d: '清空当前库', g: 'server' },
    { n: 'FLUSHALL', u: 'FLUSHALL [ASYNC|SYNC]', d: '清空所有库', g: 'server' },
    { n: 'DUMP', u: 'DUMP key', d: '序列化键', g: 'key' },
    { n: 'RESTORE', u: 'RESTORE key ttl serialized-value [REPLACE]', d: '反序列化恢复键', g: 'key' },
    { n: 'OBJECT', u: 'OBJECT ENCODING key', d: '查看对象内部编码', g: 'key' },
    { n: 'MEMORY', u: 'MEMORY USAGE key', d: '查看键内存占用', g: 'key' },

    // hashes
    { n: 'HSET', u: 'HSET key field value [field value ...]', d: '设置哈希字段', g: 'hash' },
    { n: 'HGET', u: 'HGET key field', d: '获取哈希字段', g: 'hash' },
    { n: 'HMGET', u: 'HMGET key field [field ...]', d: '批量获取哈希字段', g: 'hash' },
    { n: 'HGETALL', u: 'HGETALL key', d: '获取全部哈希字段', g: 'hash' },
    { n: 'HDEL', u: 'HDEL key field [field ...]', d: '删除哈希字段', g: 'hash' },
    { n: 'HEXISTS', u: 'HEXISTS key field', d: '字段是否存在', g: 'hash' },
    { n: 'HINCRBY', u: 'HINCRBY key field increment', d: '字段整数增加', g: 'hash' },
    { n: 'HINCRBYFLOAT', u: 'HINCRBYFLOAT key field increment', d: '字段浮点增加', g: 'hash' },
    { n: 'HKEYS', u: 'HKEYS key', d: '全部字段名', g: 'hash' },
    { n: 'HVALS', u: 'HVALS key', d: '全部字段值', g: 'hash' },
    { n: 'HLEN', u: 'HLEN key', d: '字段数量', g: 'hash' },
    { n: 'HSETNX', u: 'HSETNX key field value', d: '字段不存在时设置', g: 'hash' },
    { n: 'HSCAN', u: 'HSCAN key cursor [MATCH pattern] [COUNT count]', d: '遍历哈希字段', g: 'hash' },

    // lists
    { n: 'LPUSH', u: 'LPUSH key element [element ...]', d: '左端插入', g: 'list' },
    { n: 'RPUSH', u: 'RPUSH key element [element ...]', d: '右端插入', g: 'list' },
    { n: 'LPOP', u: 'LPOP key [count]', d: '左端弹出', g: 'list' },
    { n: 'RPOP', u: 'RPOP key [count]', d: '右端弹出', g: 'list' },
    { n: 'LLEN', u: 'LLEN key', d: '列表长度', g: 'list' },
    { n: 'LRANGE', u: 'LRANGE key start stop', d: '按区间取值', g: 'list' },
    { n: 'LINDEX', u: 'LINDEX key index', d: '按下标取值', g: 'list' },
    { n: 'LSET', u: 'LSET key index element', d: '按下标设值', g: 'list' },
    { n: 'LREM', u: 'LREM key count element', d: '移除匹配元素', g: 'list' },
    { n: 'LTRIM', u: 'LTRIM key start stop', d: '保留区间', g: 'list' },
    { n: 'LPUSHX', u: 'LPUSHX key element', d: '键存在时左插', g: 'list' },
    { n: 'RPUSHX', u: 'RPUSHX key element', d: '键存在时右插', g: 'list' },
    { n: 'BLPOP', u: 'BLPOP key [key ...] timeout', d: '阻塞左弹', g: 'list' },
    { n: 'BRPOP', u: 'BRPOP key [key ...] timeout', d: '阻塞右弹', g: 'list' },

    // sets
    { n: 'SADD', u: 'SADD key member [member ...]', d: '添加集合成员', g: 'set' },
    { n: 'SREM', u: 'SREM key member [member ...]', d: '移除集合成员', g: 'set' },
    { n: 'SMEMBERS', u: 'SMEMBERS key', d: '全部成员', g: 'set' },
    { n: 'SISMEMBER', u: 'SISMEMBER key member', d: '是否成员', g: 'set' },
    { n: 'SCARD', u: 'SCARD key', d: '成员数量', g: 'set' },
    { n: 'SPOP', u: 'SPOP key [count]', d: '随机弹出', g: 'set' },
    { n: 'SRANDMEMBER', u: 'SRANDMEMBER key [count]', d: '随机成员', g: 'set' },
    { n: 'SUNION', u: 'SUNION key [key ...]', d: '并集', g: 'set' },
    { n: 'SINTER', u: 'SINTER key [key ...]', d: '交集', g: 'set' },
    { n: 'SDIFF', u: 'SDIFF key [key ...]', d: '差集', g: 'set' },
    { n: 'SMOVE', u: 'SMOVE source destination member', d: '移动成员', g: 'set' },
    { n: 'SSCAN', u: 'SSCAN key cursor [MATCH pattern] [COUNT count]', d: '遍历集合', g: 'set' },

    // sorted sets
    { n: 'ZADD', u: 'ZADD key [NX|XX] [GT|LT] [CH] [INCR] score member [score member ...]', d: '添加有序成员', g: 'zset' },
    { n: 'ZRANGE', u: 'ZRANGE key start stop [WITHSCORES]', d: '按排名取值', g: 'zset' },
    { n: 'ZREVRANGE', u: 'ZREVRANGE key start stop [WITHSCORES]', d: '逆序按排名取值', g: 'zset' },
    { n: 'ZRANGEBYSCORE', u: 'ZRANGEBYSCORE key min max [WITHSCORES] [LIMIT offset count]', d: '按分值取值', g: 'zset' },
    { n: 'ZREVRANGEBYSCORE', u: 'ZREVRANGEBYSCORE key max min [WITHSCORES]', d: '逆序按分值取值', g: 'zset' },
    { n: 'ZSCORE', u: 'ZSCORE key member', d: '成员分值', g: 'zset' },
    { n: 'ZCARD', u: 'ZCARD key', d: '成员数量', g: 'zset' },
    { n: 'ZCOUNT', u: 'ZCOUNT key min max', d: '区间内成员数', g: 'zset' },
    { n: 'ZINCRBY', u: 'ZINCRBY key increment member', d: '增加成员分值', g: 'zset' },
    { n: 'ZREM', u: 'ZREM key member [member ...]', d: '移除成员', g: 'zset' },
    { n: 'ZRANK', u: 'ZRANK key member', d: '成员排名', g: 'zset' },
    { n: 'ZREVRANK', u: 'ZREVRANK key member', d: '成员逆序排名', g: 'zset' },
    { n: 'ZLEXCOUNT', u: 'ZLEXCOUNT key min max', d: '字典序区间成员数', g: 'zset' },
    { n: 'ZSCAN', u: 'ZSCAN key cursor [MATCH pattern] [COUNT count]', d: '遍历有序集合', g: 'zset' },

    // streams
    { n: 'XADD', u: 'XADD key * field value [field value ...]', d: '追加流消息', g: 'stream' },
    { n: 'XLEN', u: 'XLEN key', d: '流消息数', g: 'stream' },
    { n: 'XRANGE', u: 'XRANGE key start end [COUNT count]', d: '按 ID 区间读', g: 'stream' },
    { n: 'XREVRANGE', u: 'XREVRANGE key end start [COUNT count]', d: '逆序按 ID 区间读', g: 'stream' },
    { n: 'XREAD', u: 'XREAD [COUNT count] [BLOCK ms] STREAMS key [key ...] ID [ID ...]', d: '阻塞读取流', g: 'stream' },
    { n: 'XDEL', u: 'XDEL key ID [ID ...]', d: '删除流消息', g: 'stream' },
    { n: 'XINFO', u: 'XINFO STREAM key', d: '查看流信息', g: 'stream' },

    // pub/sub + transactions
    { n: 'PUBLISH', u: 'PUBLISH channel message', d: '发布消息', g: 'pubsub' },
    { n: 'SUBSCRIBE', u: 'SUBSCRIBE channel [channel ...]', d: '订阅频道', g: 'pubsub' },
    { n: 'PSUBSCRIBE', u: 'PSUBSCRIBE pattern [pattern ...]', d: '模式订阅', g: 'pubsub' },
    { n: 'UNSUBSCRIBE', u: 'UNSUBSCRIBE [channel ...]', d: '取消订阅', g: 'pubsub' },
    { n: 'PUNSUBSCRIBE', u: 'PUNSUBSCRIBE [pattern ...]', d: '取消模式订阅', g: 'pubsub' },
    { n: 'MULTI', u: 'MULTI', d: '开启事务', g: 'transaction' },
    { n: 'EXEC', u: 'EXEC', d: '执行事务', g: 'transaction' },
    { n: 'DISCARD', u: 'DISCARD', d: '取消事务', g: 'transaction' },
    { n: 'WATCH', u: 'WATCH key [key ...]', d: '监视键', g: 'transaction' },
    { n: 'UNWATCH', u: 'UNWATCH', d: '取消监视', g: 'transaction' },

    // connection / server
    { n: 'PING', u: 'PING [message]', d: '连通性测试', g: 'server' },
    { n: 'ECHO', u: 'ECHO message', d: '回显消息', g: 'server' },
    { n: 'AUTH', u: 'AUTH [username] password', d: '认证', g: 'server' },
    { n: 'SELECT', u: 'SELECT index', d: '切换 DB', g: 'server' },
    { n: 'QUIT', u: 'QUIT', d: '关闭连接', g: 'server' },
    { n: 'INFO', u: 'INFO [section]', d: '服务器信息', g: 'server' },
    { n: 'CONFIG', u: 'CONFIG GET parameter', d: '读取配置', g: 'server' },
    { n: 'COMMAND', u: 'COMMAND [name]', d: '命令列表 / 详情', g: 'server' },
    { n: 'HELP', u: 'HELP [command]', d: '命令帮助', g: 'server' },
    { n: 'TIME', u: 'TIME', d: '服务器时间', g: 'server' },
    { n: 'ROLE', u: 'ROLE', d: '实例角色', g: 'server' },
    { n: 'CLIENT', u: 'CLIENT SETINFO name value', d: '客户端信息', g: 'server' },
    { n: 'SAVE', u: 'SAVE', d: '同步 RDB 持久化', g: 'server' },
    { n: 'BGSAVE', u: 'BGSAVE', d: '后台 RDB 持久化', g: 'server' },
    { n: 'SHUTDOWN', u: 'SHUTDOWN [NOSAVE|SAVE]', d: '关闭服务器', g: 'server' },
    { n: 'WAIT', u: 'WAIT numkeys timeout', d: '等待副本确认', g: 'server' },

    // hyperloglog / geo
    { n: 'PFADD', u: 'PFADD key element [element ...]', d: '添加 HyperLogLog 元素', g: 'hll' },
    { n: 'PFCOUNT', u: 'PFCOUNT key [key ...]', d: '估算基数', g: 'hll' },
    { n: 'PFMERGE', u: 'PFMERGE destkey sourcekey [sourcekey ...]', d: '合并基数', g: 'hll' },
    { n: 'GEOADD', u: 'GEOADD key longitude latitude member [longitude latitude member ...]', d: '添加地理位置', g: 'geo' },
    { n: 'GEOPOS', u: 'GEOPOS key member [member ...]', d: '位置坐标', g: 'geo' },
    { n: 'GEODIST', u: 'GEODIST key member1 member2 [unit]', d: '两点距离', g: 'geo' },
    { n: 'GEORADIUS', u: 'GEORADIUS key longitude latitude radius m|km|ft|mi [WITHCOORD] [COUNT count]', d: '半径搜索', g: 'geo' }
  ];

  var BY_NAME = {};
  COMMANDS.forEach(function (cmd) { BY_NAME[cmd.n] = cmd; });

  function command(name) {
    return BY_NAME[String(name || '').toUpperCase()] || null;
  }

  // Split a redis-cli syntax string into display arguments, keeping each
  // bracketed optional group as one token: "key value [EX seconds]" ->
  // ["key", "value", "[EX seconds]"].
  function usageArgs(usage) {
    var text = String(usage || '').trim();
    var first = text.match(/^[^\s]+/);
    if (!first) return [];
    text = text.slice(first[0].length).trim();
    return text.match(/\[[^\]]*\]|[^\s]+/g) || [];
  }

  // Current line before the caret: strip comments and identify command + args.
  function lineContext(before) {
    var text = String(before || '');
    var line = text.slice(text.lastIndexOf('\n') + 1);
    var hash = line.indexOf('#');
    if (hash >= 0) line = line.slice(0, hash);
    var leading = line.match(/^\s*/)[0];
    var body = line.slice(leading.length);
    if (!body) return { line: line, name: '', args: [], argStart: leading.length, hasTrailingSpace: true };
    var tokens = body.split(/\s+/);
    var name = tokens[0].toUpperCase();
    var hasTrailingSpace = /\s$/.test(body);
    return {
      line: line,
      name: name,
      args: tokens.slice(1),
      argStart: leading.length + tokens[0].length,
      hasTrailingSpace: hasTrailingSpace
    };
  }

  // Scan the line before the caret: whether it ends inside a quoted literal
  // and whether an unquoted ';' already terminated the command.
  function scanLine(line) {
    var text = String(line || '');
    var quote = '';
    var semicolon = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (quote) {
        if (ch === '\\' && quote === '"') { i++; continue; }
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ';') {
        semicolon = true;
      }
    }
    return { insideQuote: !!quote, semicolon: semicolon };
  }

  // Return the dimmed text to paint after the caret, e.g. " key".
  function hintAt(before, cursor) {
    var text = String(before || '');
    var at = (typeof cursor === 'number' && isFinite(cursor))
      ? Math.max(0, Math.min(cursor, text.length)) : text.length;
    var upto = text.slice(0, at);
    var restOfLine = text.slice(at);
    var newline = restOfLine.indexOf('\n');
    if (newline >= 0) restOfLine = restOfLine.slice(0, newline);
    // The hint is injected into the highlight layer; if there is still text
    // after the caret on this line (e.g. a closing quote), inserting it would
    // push that text to the right and misalign the layer with the textarea.
    // A trailing ';' is allowed: the caret is still before the terminator, so
    // the command is not finished yet and the hint belongs before it.
    var trailing = restOfLine.trim();
    if (trailing && !/^;+$/.test(trailing)) return null;
    // Don't offer argument templates while the caret is inside a quoted value
    // or after a ';' has already terminated the command on this line.
    var scan = scanLine(upto.slice(upto.lastIndexOf('\n') + 1));
    if (scan.insideQuote || scan.semicolon) return null;
    var ctx = lineContext(upto);
    if (!ctx.name || !command(ctx.name)) return null;
    var cmd = command(ctx.name);
    var args = usageArgs(cmd.u);
    if (!args.length) return null;
    var rest = args.slice(ctx.args.length);
    if (!rest.length) return null;
    return {
      text: (ctx.hasTrailingSpace ? '' : ' ') + rest.join(' '),
      command: cmd.n,
      usage: cmd.u,
      description: cmd.d
    };
  }

  // Command list for Ctrl+Space completion.
  function suggest(prefix) {
    var lower = String(prefix || '').toUpperCase();
    return COMMANDS.filter(function (cmd) {
      return !lower || cmd.n.indexOf(lower) === 0;
    }).map(function (cmd) {
      return {
        name: cmd.n,
        type: 'command',
        detail: cmd.u,
        insert: cmd.n + ' ',
        format: cmd.u + '  —  ' + cmd.d
      };
    });
  }

  window.RedisHints = {
    commands: COMMANDS,
    command: command,
    usageArgs: usageArgs,
    lineContext: lineContext,
    hintAt: hintAt,
    suggest: suggest
  };
})();
