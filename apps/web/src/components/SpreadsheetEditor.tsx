import { lazy, Suspense } from 'react';
import { FileSpreadsheet } from 'lucide-react';
import { useI18n } from '../i18n';

const LazyUniverSpreadsheetEditor = lazy(() => import('./UniverSpreadsheetEditor'));

export interface SpreadsheetSheet {
  name: string;
  rows: string[][];
}

export interface SpreadsheetWorkbook {
  sheets: SpreadsheetSheet[];
  activeSheet?: number;
  /** Full Apache-2.0 Univer IWorkbookData snapshot preserving rich styles, merges, formulas & freeze panes */
  univerSnapshot?: Record<string, unknown>;
}

function letterToColIndex(letters: string): number {
  let result = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    result = result * 26 + (upper.charCodeAt(i) - 64);
  }
  return result - 1;
}

function parseCellRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(ref.trim());
  if (!m) return null;
  return { col: letterToColIndex(m[1]!), row: Number(m[2]) - 1 };
}

type FormulaValue = number | string | boolean;

function toNumber(v: FormulaValue): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const s = v.trim();
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

type Token =
  | { type: 'num'; value: number }
  | { type: 'str'; value: string }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'comma' }
  | { type: 'colon' };

function tokenizeFormula(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let str = '';
      i++;
      while (i < input.length && input[i] !== quote) {
        if (input[i] === '\\' && i + 1 < input.length) {
          i++;
        }
        str += input[i]!;
        i++;
      }
      if (input[i] === quote) i++;
      tokens.push({ type: 'str', value: str });
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      while (i < input.length && /[0-9.]/.test(input[i]!)) {
        numStr += input[i]!;
        i++;
      }
      const value = Number(numStr);
      if (!Number.isFinite(value)) throw new Error('Invalid number');
      tokens.push({ type: 'num', value });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let ident = '';
      while (i < input.length && /[A-Za-z0-9_$]/.test(input[i]!)) {
        ident += input[i]!;
        i++;
      }
      tokens.push({ type: 'ident', value: ident });
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>' || two === '!=' || two === '==') {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/%^=<>'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }
    if (ch === ':') {
      tokens.push({ type: 'colon' });
      i++;
      continue;
    }
    throw new Error(`Unexpected token: ${ch}`);
  }
  return tokens;
}

/**
 * Pure TypeScript, CSP-safe (zero eval / zero Function), cycle-checked Excel Formula helper.
 * Used for lightweight server/headless evaluations alongside the full 500+ function Univer Sheets engine.
 */
export function evaluateSheetCell(
  rows: string[][],
  rowIdx: number,
  colIdx: number,
  visited = new Set<string>()
): string {
  const raw = (rows[rowIdx]?.[colIdx] ?? '').trim();
  if (!raw.startsWith('=')) return raw;

  const key = `${rowIdx}:${colIdx}`;
  if (visited.has(key)) return '#CYCLE!';
  const nextVisited = new Set(visited);
  nextVisited.add(key);

  const readCellValue = (r: number, c: number): FormulaValue => {
    const val = evaluateSheetCell(rows, r, c, nextVisited).trim();
    if (val === '') return '';
    if (val === 'TRUE') return true;
    if (val === 'FALSE') return false;
    const n = Number(val);
    return Number.isFinite(n) ? n : val;
  };

  const expandRangeValues = (startRef: string, endRef: string): FormulaValue[] => {
    const start = parseCellRef(startRef);
    const end = parseCellRef(endRef);
    if (!start || !end) return [];
    const out: FormulaValue[] = [];
    const r1 = Math.min(start.row, end.row);
    const r2 = Math.max(start.row, end.row);
    const c1 = Math.min(start.col, end.col);
    const c2 = Math.max(start.col, end.col);
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        out.push(readCellValue(r, c));
      }
    }
    return out;
  };

  try {
    const tokens = tokenizeFormula(raw.slice(1).trim());
    if (tokens.length === 0) return '';
    let pos = 0;

    const peek = (offset = 0): Token | undefined => tokens[pos + offset];
    const consume = (): Token => {
      const t = tokens[pos++];
      if (!t) throw new Error('Unexpected end of formula');
      return t;
    };

    const parseComparison = (): FormulaValue => {
      let left = parseAdditive();
      while (peek()?.type === 'op' && ['=', '==', '<>', '!=', '<', '<=', '>', '>='].includes((peek() as { type: 'op'; value: string }).value)) {
        const op = (consume() as { type: 'op'; value: string }).value;
        const right = parseAdditive();
        if (op === '=' || op === '==') left = left === right || (typeof left === 'number' && typeof right === 'number' && left === right);
        else if (op === '<>' || op === '!=') left = left !== right;
        else if (op === '<') left = toNumber(left) < toNumber(right);
        else if (op === '<=') left = toNumber(left) <= toNumber(right);
        else if (op === '>') left = toNumber(left) > toNumber(right);
        else if (op === '>=') left = toNumber(left) >= toNumber(right);
      }
      return left;
    };

    const parseAdditive = (): FormulaValue => {
      let left = parseMultiplicative();
      while (peek()?.type === 'op' && ['+', '-'].includes((peek() as { type: 'op'; value: string }).value)) {
        const op = (consume() as { type: 'op'; value: string }).value;
        const right = parseMultiplicative();
        left = op === '+' ? toNumber(left) + toNumber(right) : toNumber(left) - toNumber(right);
      }
      return left;
    };

    const parseMultiplicative = (): FormulaValue => {
      let left = parsePower();
      while (peek()?.type === 'op' && ['*', '/', '%'].includes((peek() as { type: 'op'; value: string }).value)) {
        const op = (consume() as { type: 'op'; value: string }).value;
        const right = parsePower();
        const rNum = toNumber(right);
        if (op === '*') left = toNumber(left) * rNum;
        else if (op === '/') {
          if (rNum === 0) throw new Error('#DIV/0!');
          left = toNumber(left) / rNum;
        } else {
          if (rNum === 0) throw new Error('#DIV/0!');
          left = toNumber(left) % rNum;
        }
      }
      return left;
    };

    const parsePower = (): FormulaValue => {
      let left = parseUnary();
      while (peek()?.type === 'op' && (peek() as { type: 'op'; value: string }).value === '^') {
        consume();
        const right = parseUnary();
        left = Math.pow(toNumber(left), toNumber(right));
      }
      return left;
    };

    const parseUnary = (): FormulaValue => {
      const t = peek();
      if (t?.type === 'op' && (t.value === '+' || t.value === '-')) {
        consume();
        const val = toNumber(parseUnary());
        return t.value === '-' ? -val : val;
      }
      return parsePrimary();
    };

    const parseFunctionArgs = (): Array<{ kind: 'range'; values: FormulaValue[] } | { kind: 'val'; value: FormulaValue }> => {
      const args: Array<{ kind: 'range'; values: FormulaValue[] } | { kind: 'val'; value: FormulaValue }> = [];
      if (peek()?.type === 'paren' && (peek() as { type: 'paren'; value: string }).value === ')') {
        consume();
        return args;
      }
      while (pos < tokens.length) {
        const cur = peek();
        const nxt = peek(1);
        const nxt2 = peek(2);
        if (cur?.type === 'ident' && nxt?.type === 'colon' && nxt2?.type === 'ident') {
          consume();
          consume();
          consume();
          args.push({ kind: 'range', values: expandRangeValues(cur.value, nxt2.value) });
        } else {
          args.push({ kind: 'val', value: parseComparison() });
        }
        if (peek()?.type === 'comma') {
          consume();
          continue;
        }
        if (peek()?.type === 'paren' && (peek() as { type: 'paren'; value: string }).value === ')') {
          consume();
          break;
        }
        throw new Error('Expected "," or ")"');
      }
      return args;
    };

    const parsePrimary = (): FormulaValue => {
      const t = consume();
      if (t.type === 'num') return t.value;
      if (t.type === 'str') return t.value;
      if (t.type === 'paren' && t.value === '(') {
        const val = parseComparison();
        const close = consume();
        if (close.type !== 'paren' || close.value !== ')') throw new Error('Missing )');
        return val;
      }
      if (t.type === 'ident') {
        const upper = t.value.toUpperCase();
        if (peek()?.type === 'paren' && (peek() as { type: 'paren'; value: string }).value === '(') {
          consume();
          const args = parseFunctionArgs();
          const flatValues = args.flatMap((a) => (a.kind === 'range' ? a.values : [a.value]));
          const flatNums = flatValues.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

          if (upper === 'SUM') return flatNums.reduce((a, b) => a + b, 0);
          if (upper === 'AVERAGE' || upper === 'AVG') {
            return flatNums.length ? flatNums.reduce((a, b) => a + b, 0) / flatNums.length : 0;
          }
          if (upper === 'MIN') return flatNums.length ? Math.min(...flatNums) : 0;
          if (upper === 'MAX') return flatNums.length ? Math.max(...flatNums) : 0;
          if (upper === 'COUNT') return flatNums.length;
          if (upper === 'COUNTA') return flatValues.filter((v) => v !== '').length;
          if (upper === 'ABS') return Math.abs(toNumber(flatValues[0] ?? 0));
          if (upper === 'ROUND') {
            const val = toNumber(flatValues[0] ?? 0);
            const digits = Math.max(0, Math.min(10, Math.trunc(toNumber(flatValues[1] ?? 0))));
            const factor = Math.pow(10, digits);
            return Math.round(val * factor) / factor;
          }
          if (upper === 'IF') {
            const cond = args[0]?.kind === 'val' ? args[0].value : false;
            const truthy = typeof cond === 'boolean' ? cond : typeof cond === 'number' ? cond !== 0 : Boolean(cond);
            const branch = truthy ? args[1] : args[2];
            return branch?.kind === 'val' ? branch.value : '';
          }
          throw new Error(`Unknown function: ${upper}`);
        }
        if (upper === 'TRUE') return true;
        if (upper === 'FALSE') return false;
        const ref = parseCellRef(t.value);
        if (ref) return readCellValue(ref.row, ref.col);
        throw new Error(`Unknown identifier: ${t.value}`);
      }
      throw new Error('Unexpected expression');
    };

    const computed = parseComparison();
    if (pos < tokens.length) throw new Error('Trailing tokens');

    if (typeof computed === 'number' && Number.isFinite(computed)) {
      return Number.isInteger(computed) ? String(computed) : String(Number(computed.toFixed(2)));
    }
    if (typeof computed === 'boolean') return computed ? 'TRUE' : 'FALSE';
    return String(computed ?? '');
  } catch (err) {
    if (err instanceof Error && err.message === '#DIV/0!') return '#DIV/0!';
    return '#ERR';
  }
}

export function SpreadsheetEditor({
  docId = 'sheet_default',
  docTitle = 'Spreadsheet',
  workbook,
  remoteVersionTick = 0,
  readOnly = false,
  onChange,
  onSnapshotPatch,
  onSelectAnchor,
}: {
  docId?: string;
  docTitle?: string;
  workbook: SpreadsheetWorkbook;
  remoteVersionTick?: number;
  readOnly?: boolean;
  onChange: (next: SpreadsheetWorkbook) => void;
  onCellPatch?: (sheetIndex: number, row: number, col: number, value: string) => void;
  onSnapshotPatch?: (next: SpreadsheetWorkbook) => void;
  onSelectAnchor?: (anchor: string) => void;
}) {
  const { l } = useI18n();

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 bg-slate-950/60 overflow-hidden">
      <Suspense
        fallback={
          <div className="flex-1 flex flex-col items-center justify-center gap-3 text-slate-400 text-xs">
            <FileSpreadsheet className="w-8 h-8 text-emerald-400 animate-pulse" />
            <div>
              {l(
                '正在加载在线电子表格引擎（500+ Excel 函数 / 样式 / 合并 / 冻结）…',
                'Loading Univer Sheets engine (500+ Excel functions, formatting, merges & freeze)…'
              )}
            </div>
          </div>
        }
      >
        <LazyUniverSpreadsheetEditor
          docId={docId}
          docTitle={docTitle}
          workbook={workbook}
          remoteVersionTick={remoteVersionTick}
          readOnly={readOnly}
          onChange={onChange}
          onSnapshotPatch={onSnapshotPatch}
          onSelectAnchor={onSelectAnchor}
        />
      </Suspense>
    </div>
  );
}
