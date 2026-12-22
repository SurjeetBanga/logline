// A part of KQL, enough to run what Logline sends on rows in memory: unions of piped tables, `where`, `extend`,
// `project`, `summarize … = count()`, `top`, and the operators and functions Logline writes. Like the service,
// it refuses anything it does not know, and reads null as Kusto does: a comparison with null is not true.

type Row = Record<string, unknown>;
type Expression = (row: Row) => unknown;

export class KqlError extends Error {
  constructor(
    message: string,
    readonly kind: 'SyntaxError' | 'SemanticError' = 'SyntaxError',
  ) {
    super(message);
  }
}

const TOKEN =
  /\s+|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|datetime\([^)"]*\)|\d+[a-z](?![\w])|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|in~|[A-Za-z_]\w*|!(?:startswith|contains)|\.\.|=~|==|!=|>=|<=|[|(),.[\]<>=~-]/y;

function tokens(text: string): string[] {
  const found: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (!match) throw new KqlError(`Query could not be parsed at '${text.slice(at, at + 20)}'`);
    if (!/^(?:\s|\/\/)/.test(match[0])) found.push(match[0]);
  }
  return found;
}

/** A string literal's value: the escapes KQL documents, and no other. */
export function kqlText(literal: string): string {
  return literal.slice(1, -1).replace(/\\(u[0-9a-f]{4}|.)/gis, (_, escape: string) => {
    if (escape.length === 5) return String.fromCharCode(parseInt(escape.slice(1), 16));
    const value = { n: '\n', r: '\r', t: '\t', '"': '"', "'": "'", '\\': '\\' }[escape];
    if (value === undefined) throw new KqlError(`Unknown escape \\${escape}`);
    return value;
  });
}

const EMPTY = (value: unknown) => value === null || value === undefined || value === '';
const string = (value: unknown): string =>
  value === null || value === undefined
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value as string);
const fold = (value: unknown) => string(value).toLowerCase();

/** An expression in the RE2 syntax Kusto takes, with its flags in front. */
function regex(source: string, more = ''): RegExp {
  const flags = /^\(\?([is]+)\)/.exec(source);
  return new RegExp(flags ? source.slice(flags[0].length) : source, `${flags?.[1] ?? ''}${more}u`);
}
const regexes = new Map<string, RegExp>();
const cached = (source: string) => {
  let found = regexes.get(source);
  if (!found) regexes.set(source, (found = regex(source)));
  return found;
};

const time = (value: unknown) => (typeof value === 'number' ? value : Date.parse(string(value)));

export function runKql(query: string, tables: Record<string, Row[]>, now = Date.now()): Row[] {
  const all = tokens(query);
  let at = 0;
  const peek = () => all[at];
  const take = (expected?: string) => {
    const token = all[at++];
    if (token === undefined) throw new KqlError('Query ended unexpectedly');
    if (expected !== undefined && token !== expected) throw new KqlError(`Expected ${expected}, found ${token}`);
    return token;
  };
  const accept = (token: string) => (peek() === token ? (at++, true) : false);

  const functions: Record<string, (args: unknown[], row: Row) => unknown> = {
    tostring: ([value]) => string(value),
    todouble: ([value]) =>
      /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*$/i.test(string(value)) ? Number(value) : null,
    coalesce: (args) => args.find((value) => !EMPTY(value)) ?? args.at(-1) ?? null,
    isnull: ([value]) => value === null || value === undefined,
    isempty: ([value]) => EMPTY(value),
    not: ([value]) => (value === null || value === undefined ? null : !value),
    strcat: (args) => args.map(string).join(''),
    trim: ([pattern, value]) =>
      string(value)
        .replace(new RegExp(`^(?:${string(pattern)})`), '')
        .replace(new RegExp(`(?:${string(pattern)})$`), ''),
    substring: ([value, from, length]) =>
      Array.from(string(value))
        .slice(Number(from), Number(from) + Number(length))
        .join(''),
    replace_regex: ([value, pattern, by]) => string(value).replace(regex(string(pattern), 'g'), string(by)),
    parse_json: ([value]) => {
      try {
        return JSON.parse(string(value)) as unknown;
      } catch {
        return string(value);
      }
    },
    gettype: ([value]) =>
      value === null || value === undefined
        ? 'null'
        : Array.isArray(value)
          ? 'array'
          : typeof value === 'object'
            ? 'dictionary'
            : typeof value === 'string'
              ? 'string'
              : typeof value === 'boolean'
                ? 'bool'
                : 'long',
    ago: ([span]) => now - Number(span),
    iff: ([condition, yes, no]) => (condition === true ? yes : no),
    case: (args) => {
      for (let i = 0; i + 1 < args.length; i += 2) if (args[i] === true) return args[i + 1];
      return args.at(-1);
    },
    pack_all: ([ignoreEmpty], row) =>
      Object.fromEntries(Object.entries(row).filter(([, value]) => ignoreEmpty !== true || !EMPTY(value))),
  };

  const disjunction = (): Expression => {
    const parts = [conjunction()];
    while (accept('or')) parts.push(conjunction());
    if (parts.length === 1) return parts[0];
    return (row) => parts.some((part) => part(row) === true);
  };
  const conjunction = (): Expression => {
    const parts = [comparison()];
    while (accept('and')) parts.push(comparison());
    if (parts.length === 1) return parts[0];
    return (row) => parts.every((part) => part(row) === true);
  };
  const values = (): Expression[] => {
    take('(');
    const list = [disjunction()];
    while (accept(',')) list.push(disjunction());
    take(')');
    return list;
  };
  const comparison = (): Expression => {
    const left = operand();
    const operator = peek();
    if (operator === 'matches') {
      take();
      take('regex');
      const right = operand();
      return (row) => cached(string(right(row))).test(string(left(row)));
    }
    if (operator === 'in' || operator === 'in~') {
      take();
      const list = values();
      const read = operator === 'in~' ? fold : string;
      return (row) => list.some((value) => read(value(row)) === read(left(row)));
    }
    if (operator === 'between') {
      take();
      take('(');
      const low = operand();
      take('..');
      const high = operand();
      take(')');
      return (row) => time(left(row)) >= time(low(row)) && time(left(row)) <= time(high(row));
    }
    const text: Record<string, (a: string, b: string) => boolean> = {
      contains: (a, b) => a.includes(b),
      startswith: (a, b) => a.startsWith(b),
      '!startswith': (a, b) => !a.startsWith(b),
      '=~': (a, b) => a === b,
    };
    if (operator && Object.hasOwn(text, operator)) {
      take();
      const right = operand();
      return (row) => text[operator](fold(left(row)), fold(right(row)));
    }
    const ordered: Record<string, (a: number, b: number) => boolean> = {
      '>': (a, b) => a > b,
      '>=': (a, b) => a >= b,
      '<': (a, b) => a < b,
      '<=': (a, b) => a <= b,
    };
    if (operator && Object.hasOwn(ordered, operator)) {
      take();
      const right = operand();
      return (row) => {
        const [a, b] = [left(row), right(row)];
        if (a === null || a === undefined || b === null || b === undefined) return null;
        return ordered[operator](
          typeof a === 'string' ? time(a) : Number(a),
          typeof b === 'string' ? time(b) : Number(b),
        );
      };
    }
    if (operator === '==' || operator === '!=') {
      take();
      const right = operand();
      return (row) => (left(row) === right(row)) === (operator === '==');
    }
    return left;
  };
  const operand = (): Expression => {
    const token = take();
    if (token === '(') {
      const inner = disjunction();
      take(')');
      return inner;
    }
    if (token.startsWith('"')) {
      let literal = kqlText(token);
      // Literals side by side are one string.
      while (peek()?.startsWith('"')) literal += kqlText(take());
      return () => literal;
    }
    if (token.startsWith('datetime(')) {
      const written = token.slice(9, -1);
      const value = written === 'null' ? null : written;
      if (value !== null && Number.isNaN(Date.parse(value))) throw new KqlError(`Not a datetime: ${written}`);
      return () => value;
    }
    const span = /^(\d+)([smhd])$/.exec(token);
    if (span) return () => Number(span[1]) * { s: 1000, m: 60000, h: 3600000, d: 86400000 }[span[2] as 's']!;
    if (/^-?\d/.test(token)) return () => Number(token);
    if (token === 'true' || token === 'false') return () => token === 'true';
    if (!/^[A-Za-z_]/.test(token)) throw new KqlError(`Unexpected ${token}`);
    if (peek() === '(') {
      if (token === 'column_ifexists') {
        take();
        const name = kqlText(take());
        take(',');
        const fallback = disjunction();
        take(')');
        return (row) => (Object.hasOwn(row, name) ? row[name] : fallback(row));
      }
      if (!Object.hasOwn(functions, token)) throw new KqlError(`Unknown function: '${token}'.`, 'SemanticError');
      take();
      const args: Expression[] = [];
      if (peek() !== ')') {
        args.push(disjunction());
        while (accept(',')) args.push(disjunction());
      }
      take(')');
      return (row) =>
        functions[token](
          args.map((arg) => arg(row)),
          row,
        );
    }
    let value: Expression = (row) => {
      if (!Object.hasOwn(row, token))
        throw new KqlError(`Failed to resolve scalar expression named '${token}'`, 'SemanticError');
      return row[token];
    };
    for (;;) {
      let name: string;
      if (accept('.')) name = take();
      else if (accept('[')) {
        name = kqlText(take());
        take(']');
      } else return value;
      const parent = value;
      value = (row) => {
        const object = parent(row);
        return object && typeof object === 'object' && !Array.isArray(object) && Object.hasOwn(object, name)
          ? (object as Row)[name]
          : null;
      };
    }
  };

  const columnsOf = (): [string, Expression][] => {
    const columns: [string, Expression][] = [];
    do {
      const name = take();
      if (accept('=')) columns.push([name, disjunction()]);
      else columns.push([name, (row) => row[name]]);
    } while (accept(','));
    return columns;
  };
  const steps = (rows: Row[]): Row[] => {
    while (accept('|')) {
      const step = take();
      if (step === 'where') {
        const condition = disjunction();
        rows = rows.filter((row) => condition(row) === true);
      } else if (step === 'extend') {
        const columns = columnsOf();
        rows = rows.map((row) => ({
          ...row,
          ...Object.fromEntries(columns.map(([name, value]) => [name, value(row)])),
        }));
      } else if (step === 'project') {
        const columns = columnsOf();
        rows = rows.map((row) => Object.fromEntries(columns.map(([name, value]) => [name, value(row)])));
      } else if (step === 'summarize') {
        const name = take();
        for (const token of ['=', 'count', '(', ')']) take(token);
        rows = [{ [name]: rows.length }];
      } else if (step === 'top') {
        const count = Number(take());
        take('by');
        const by = operand();
        const sign = take() === 'asc' ? 1 : -1;
        rows = rows
          .map((row) => [time(by(row)) || 0, row] as const)
          .sort((a, b) => sign * (a[0] - b[0]))
          .slice(0, count)
          .map(([, row]) => row);
      } else throw new KqlError(`Unknown operator ${step}`);
    }
    return rows;
  };
  const table = (name: string): Row[] => {
    if (!Object.hasOwn(tables, name))
      throw new KqlError(
        `'where' operator: Failed to resolve table or column expression named '${name}'`,
        'SemanticError',
      );
    return tables[name].map((row) => ({ ...row }));
  };
  const leg = (): Row[] => {
    const name = take('(') && take();
    if (Object.hasOwn(tables, name)) {
      const rows = steps(table(name));
      take(')');
      return rows;
    }
    // A fuzzy union leaves out a table that is not there.
    for (let depth = 1; depth;) {
      const token = take();
      if (token === '(') depth++;
      else if (token === ')') depth--;
    }
    return [];
  };
  let rows: Row[];
  if (accept('union')) {
    for (const token of ['isfuzzy', '=', 'true']) take(token);
    const named = all.filter((_, index) => all[index - 1] === '(' && Object.hasOwn(tables, all[index]));
    rows = leg();
    while (accept(',')) rows.push(...leg());
    if (!named.length)
      throw new KqlError("'union' operator: Failed to resolve table expression: none of the tables", 'SemanticError');
  } else rows = table(take());
  rows = steps(rows);
  if (at < all.length) throw new KqlError(`Unexpected ${all[at]}`);
  return rows;
}
