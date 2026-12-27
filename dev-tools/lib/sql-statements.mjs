/**
 * sql-statements — read SQL text as tokens and as statements.
 *
 * The factory gate (dev-tools/factory-gate.mjs) uses this module to read a
 * migration from a PR. It follows the lexical rules of Postgres for comments,
 * strings, quoted identifiers and dollar bodies. It throws on text that it
 * cannot read, because hidden SQL must not pass the gate.
 */

const SPACE = /[ \t\n\r\f\v]+/y;
const LINE_COMMENT = /--[^\n\r]*/y;
const NUMBER = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
const WORD = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y;
const PUNCTUATION = /[()[\],;:.+\-*/<>=~!@#%^&|?`]/y;
/** The text that cannot touch the end of a number. */
const AFTER_NUMBER = /[\w$'"\u0080-\uffff]/;
const EXCERPT_LENGTH = 40;

/** The text that the sticky pattern matches at `index`, or null. */
function matchAt(pattern, sql, index) {
  pattern.lastIndex = index;
  return pattern.exec(sql)?.[0] ?? null;
}

function excerpt(sql, index) {
  return JSON.stringify(sql.slice(index, index + EXCERPT_LENGTH));
}

function noEnd(name, sql, index) {
  return new Error(`${name} has no end: ${excerpt(sql, index)}`);
}

/** The index after the block comment at `start`. Block comments can nest. */
function blockCommentEnd(sql, start) {
  let depth = 0;
  let i = start;
  while (i < sql.length) {
    const pair = sql.slice(i, i + 2);
    if (pair === '/*') depth += 1;
    if (pair === '*/') depth -= 1;
    i += pair === '/*' || pair === '*/' ? 2 : 1;
    if (depth === 0) return i;
  }
  throw noEnd('A block comment', sql, start);
}

/** The index after the quoted text that opens at `open`. A double quote mark is text. */
function quotedEnd(sql, open, { escapes, name }) {
  const mark = sql[open];
  let i = open + 1;
  while (i < sql.length) {
    if (escapes && sql[i] === '\\') {
      i += 2;
    } else if (sql[i] !== mark) {
      i += 1;
    } else if (sql[i + 1] === mark) {
      i += 2;
    } else {
      return i + 1;
    }
  }
  throw noEnd(name, sql, open);
}

/** Read the token at `i`. Return its type and its end index. */
function readToken(sql, i) {
  const space = matchAt(SPACE, sql, i);
  if (space) return { type: 'space', end: i + space.length };
  const lineComment = matchAt(LINE_COMMENT, sql, i);
  if (lineComment) return { type: 'comment', end: i + lineComment.length };
  if (sql.startsWith('/*', i)) return { type: 'comment', end: blockCommentEnd(sql, i) };

  if (/^[uU]&['"]/.test(sql.slice(i, i + 3))) {
    throw new Error(`The parser cannot read a Unicode escape: ${excerpt(sql, i)}`);
  }
  if (/^[eE]'/.test(sql.slice(i, i + 2))) {
    return { type: 'escape', end: quotedEnd(sql, i + 1, { escapes: true, name: 'An escape string' }) };
  }
  if (sql[i] === "'") return { type: 'string', end: quotedEnd(sql, i, { escapes: false, name: 'A string' }) };
  if (sql[i] === '"') {
    return { type: 'quoted', end: quotedEnd(sql, i, { escapes: false, name: 'A quoted identifier' }) };
  }

  const tag = matchAt(DOLLAR_TAG, sql, i);
  if (tag) {
    const close = sql.indexOf(tag, i + tag.length);
    if (close === -1) throw noEnd('A dollar body', sql, i);
    return { type: 'dollar', end: close + tag.length };
  }

  const number = matchAt(NUMBER, sql, i);
  if (number && !AFTER_NUMBER.test(sql[i + number.length] ?? '')) return { type: 'number', end: i + number.length };
  const word = matchAt(WORD, sql, i);
  if (word) return { type: 'word', end: i + word.length };
  if (!number && matchAt(PUNCTUATION, sql, i)) return { type: 'punctuation', end: i + 1 };
  throw new Error(`The parser cannot read this text: ${excerpt(sql, i)}`);
}

/**
 * Read SQL text as [{ type, text }]. The types are space, comment, word,
 * quoted, string, escape, dollar, number and punctuation.
 */
export function tokenize(sql) {
  const tokens = [];
  let last = null;
  let i = 0;
  while (i < sql.length) {
    const { type, end } = readToken(sql, i);
    // Postgres can continue an escape string on the next line. The next part
    // then also has escapes, and this parser does not read it in that way.
    if (type === 'string' && last === 'escape') {
      throw new Error(`The parser cannot read an escape string with two parts: ${excerpt(sql, i)}`);
    }
    if (type !== 'space' && type !== 'comment') last = type;
    tokens.push({ type, text: sql.slice(i, end) });
    i = end;
  }
  return tokens;
}

/**
 * Split SQL text into statements, without the comments and the end semicolons.
 * One space replaces each comment, as in Postgres.
 */
export function splitStatements(sql) {
  const statements = [''];
  for (const { type, text } of tokenize(sql)) {
    if (type === 'punctuation' && text === ';') {
      statements.push('');
    } else {
      statements[statements.length - 1] += type === 'comment' ? ' ' : text;
    }
  }
  return statements.map((statement) => statement.trim()).filter(Boolean);
}
