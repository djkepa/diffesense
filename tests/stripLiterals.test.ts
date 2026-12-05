/**
 * String-literal and comment stripping
 *
 * Security patterns are matched against this stripped view so a dangerous
 * construct that only appears inside a string or a comment is not treated as
 * a call. Column alignment matters: line numbers and snippets are taken from
 * the original text, so stripped regions must be replaced with spaces of equal
 * length rather than removed.
 */

import { describe, it, expect } from 'vitest';
import { stripLiteralsAndComments } from '../src/signals/detectors/base';

describe('stripLiteralsAndComments', () => {
  it('preserves line length so offsets stay valid', () => {
    const cases = [
      `const a = 'eval(x)';`,
      `// eval(x)`,
      `/* eval(x) */ const b = 1;`,
      'const c = `template ${x}`;',
      `const d = "he said \\"eval(y)\\"";`,
      `plain(code);`,
    ];
    for (const line of cases) {
      expect(stripLiteralsAndComments(line)).toHaveLength(line.length);
    }
  });

  it('blanks single-quoted string contents', () => {
    const out = stripLiteralsAndComments(`const msg = 'eval() is dangerous';`);
    expect(out).not.toContain('eval(');
    expect(out).toContain('const msg =');
  });

  it('blanks double-quoted string contents', () => {
    const out = stripLiteralsAndComments(`const msg = "new Function() executes code";`);
    expect(out).not.toContain('new Function(');
  });

  it('blanks template literal contents', () => {
    const out = stripLiteralsAndComments('const msg = `eval() here`;');
    expect(out).not.toContain('eval(');
  });

  it('blanks line comments to end of line', () => {
    const out = stripLiteralsAndComments('const x = 1; // eval(userInput)');
    expect(out).not.toContain('eval(');
    expect(out).toContain('const x = 1;');
  });

  it('blanks a block comment closed on the same line', () => {
    const out = stripLiteralsAndComments('const x = /* eval(y) */ 1;');
    expect(out).not.toContain('eval(');
    expect(out).toContain('const x =');
    expect(out).toContain('1;');
  });

  it('blanks the rest of the line for an unterminated block comment', () => {
    const out = stripLiteralsAndComments('const x = 1; /* eval(y)');
    expect(out).not.toContain('eval(');
  });

  it('keeps real code intact', () => {
    const line = 'return eval(req.query.expr);';
    expect(stripLiteralsAndComments(line)).toBe(line);
  });

  it('keeps code that follows a string literal', () => {
    const out = stripLiteralsAndComments(`log('note'); eval(payload);`);
    expect(out).toContain('eval(payload);');
  });

  it('does not treat an escaped quote as the end of a string', () => {
    // A naive implementation ends the string at the escaped quote and then
    // reads the remaining string body as code.
    const out = stripLiteralsAndComments(`const s = 'it\\'s eval(x) here'; done();`);
    expect(out).not.toContain('eval(');
    expect(out).toContain('done();');
  });

  it('does not confuse a division operator with a comment', () => {
    const line = 'const ratio = total / count;';
    expect(stripLiteralsAndComments(line)).toBe(line);
  });

  it('handles an empty line', () => {
    expect(stripLiteralsAndComments('')).toBe('');
  });

  it('handles a line that is only a string', () => {
    const out = stripLiteralsAndComments(`'eval(x)'`);
    expect(out).not.toContain('eval(');
    expect(out).toHaveLength(9);
  });
});
