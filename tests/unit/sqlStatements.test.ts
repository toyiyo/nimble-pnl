import { describe, it, expect } from 'vitest';
import { splitStatements } from '../../dev-tools/lib/sql-statements.mjs';

// The factory gate reads each statement of a new migration. This parser must
// read a comment, a string and a dollar body the same way as Postgres. When it
// cannot, it must throw, because hidden SQL must not pass the gate.

describe('splitStatements', () => {
  it('ignores a semicolon in a string', () => {
    expect(splitStatements("SELECT 'a;b'; SELECT 1;")).toEqual(["SELECT 'a;b'", 'SELECT 1']);
  });

  it('ignores a semicolon in a quoted identifier', () => {
    expect(splitStatements('SELECT 1 AS "a;""b"; SELECT 2')).toEqual(['SELECT 1 AS "a;""b"', 'SELECT 2']);
  });

  it('ignores a semicolon in a dollar body', () => {
    const sql = "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $fn$ BEGIN PERFORM 1; PERFORM $$;$$; END; $fn$;";
    expect(splitStatements(sql)).toEqual([sql.slice(0, -1)]);
  });

  it('deletes comments', () => {
    expect(splitStatements('/* a /* b */ c */ DROP TABLE x;')).toEqual(['DROP TABLE x']);
    expect(splitStatements('-- note; more\nDROP TABLE x; -- end')).toEqual(['DROP TABLE x']);
  });

  it('puts a space in the place of a comment', () => {
    expect(splitStatements('DROP/* a */TABLE x')).toEqual(['DROP TABLE x']);
  });

  it('ends a line comment at a carriage return', () => {
    expect(splitStatements('-- note\rDROP TABLE x;')).toEqual(['DROP TABLE x']);
  });

  it('keeps comment marks that are in a string', () => {
    expect(splitStatements("SELECT '--'; DROP TABLE x; SELECT '/*'")).toEqual([
      "SELECT '--'",
      'DROP TABLE x',
      "SELECT '/*'",
    ]);
  });

  it('handles an escape string', () => {
    expect(splitStatements("SELECT E'it\\'s; ok';")).toEqual(["SELECT E'it\\'s; ok'"]);
  });

  it('reads a backslash as text in a standard string', () => {
    expect(splitStatements("SELECT 'a\\'; DROP TABLE x; SELECT 'b'")).toEqual([
      "SELECT 'a\\'",
      'DROP TABLE x',
      "SELECT 'b'",
    ]);
  });

  it('does not start an escape string in the middle of a word', () => {
    expect(splitStatements("SELECT typE'a\\'; DROP TABLE x; SELECT 'b'")).toHaveLength(3);
  });

  it('does not start a dollar body in the middle of a word', () => {
    expect(splitStatements('SELECT a$x$; DROP TABLE x; SELECT b$x$')).toHaveLength(3);
  });

  it('returns no statement for text with comments only', () => {
    expect(splitStatements('-- a\n/* b */;;\n')).toEqual([]);
  });

  it('throws when a quote has no end', () => {
    expect(() => splitStatements("SELECT 'abc")).toThrow(/no end/);
  });

  it.each([
    ['a quoted identifier', 'SELECT "abc'],
    ['a dollar body', 'SELECT $a$ abc $b$'],
    ['a block comment', '/* a /* b */ DROP TABLE x;'],
    ['an escape string', "SELECT E'abc\\'"],
  ])('throws when %s has no end', (_name, sql) => {
    expect(() => splitStatements(sql)).toThrow(/no end/);
  });

  // Postgres continues an escape string on the next line. The second part also
  // has escapes. Thus a simple parser reads the DROP as string text.
  it('throws when an escape string continues on the next line', () => {
    const sql = "COMMENT ON TABLE a IS E'x'\n'\\''; DROP TABLE x; COMMENT ON TABLE a IS 'y'";
    expect(() => splitStatements(sql)).toThrow(/escape string/);
  });

  it.each([
    ['a Unicode escape', 'SELECT * FROM U&"\\0066oo"'],
    ['a number that touches a quote', "SELECT 1E'a'"],
    ['a parameter', 'SELECT $1'],
  ])('throws on %s', (_name, sql) => {
    expect(() => splitStatements(sql)).toThrow(/cannot read/);
  });
});
