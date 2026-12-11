import vm from 'node:vm';
import type { ConditionOperator } from './types.js';

export interface TemplateScope {
  trigger: Record<string, unknown>;
  steps: Record<string, { output: unknown }>;
  prev: unknown;
  workspaceId: string;
  flowId: string;
  flowName: string;
  now: string;
}

const TEXT_FIELD_ALIASES = new Set(['content', 'message', 'result', 'answer', 'summary', 'body']);

/** Safely reads nested properties like `trigger.data.amount` or `steps.stats.output.count`. */
export function getByPath(root: unknown, rawPath: string): unknown {
  const path = rawPath.trim();
  if (!path) return undefined;
  const parts = path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let cur: unknown = root;
  for (const seg of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') return undefined;
    if (typeof cur === 'object') {
      const rec = cur as Record<string, unknown>;
      if (rec[seg] !== undefined) {
        cur = rec[seg];
      } else if (
        seg !== 'output' &&
        rec.output &&
        typeof rec.output === 'object' &&
        (rec.output as Record<string, unknown>)[seg] !== undefined
      ) {
        // Tolerate LLM omitting `.output` (e.g. `steps.gen.text` -> `steps.gen.output.text`)
        cur = (rec.output as Record<string, unknown>)[seg];
      } else if (TEXT_FIELD_ALIASES.has(seg) && typeof rec.text === 'string') {
        // Tolerate LLM guessing `.content`/`.result`/`.message` on `ai_process` output `{ text }`
        cur = rec.text;
      } else if (
        seg !== 'output' &&
        TEXT_FIELD_ALIASES.has(seg) &&
        rec.output &&
        typeof rec.output === 'object' &&
        typeof (rec.output as Record<string, unknown>).text === 'string'
      ) {
        cur = (rec.output as Record<string, unknown>).text;
      } else {
        return undefined;
      }
    } else {
      return undefined;
    }
  }
  return cur;
}

/**
 * Resolves `{{expression}}` templates inside strings, arrays, and nested objects.
 * - Full-string token `"{{steps.calc.output}}"` preserves native JSON types (object/array/number).
 * - Inline tokens `"共 {{steps.calc.output.count}} 条"` render clean strings.
 */
export function resolveTemplates<T = unknown>(input: T, scope: TemplateScope): T {
  if (typeof input === 'string') {
    const exactMatch = /^\{\{\s*([^}]+?)\s*\}\}$/.exec(input);
    if (exactMatch?.[1]) {
      const resolved = getByPath(scope, exactMatch[1]);
      return (resolved !== undefined ? resolved : '') as T;
    }
    if (!input.includes('{{')) return input;
    return input.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_all, expr: string) => {
      const val = getByPath(scope, expr);
      if (val === undefined || val === null) return '';
      if (typeof val === 'object') {
        const rec = val as Record<string, unknown>;
        if (typeof rec.text === 'string' && rec.text.trim()) {
          return rec.text;
        }
        try {
          return JSON.stringify(val);
        } catch {
          return String(val);
        }
      }
      return String(val);
    }) as T;
  }

  if (Array.isArray(input)) {
    return input.map((item) => resolveTemplates(item, scope)) as T;
  }

  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = resolveTemplates(v, scope);
    }
    return out as T;
  }

  return input;
}

export function evaluateCondition(
  scope: TemplateScope,
  config: { path?: string; operator?: ConditionOperator; value?: unknown }
): { matched: boolean; actual: unknown; expected: unknown } {
  const path = String(config.path ?? '').trim();
  const op = (config.operator ?? 'exists') as ConditionOperator;
  const actual = path ? getByPath(scope, path) : scope.prev;
  const expected = resolveTemplates(config.value, scope);

  let matched = false;
  switch (op) {
    case 'exists':
      matched = actual !== undefined && actual !== null;
      break;
    case 'not_empty':
      if (actual === undefined || actual === null) matched = false;
      else if (typeof actual === 'string') matched = actual.trim().length > 0;
      else if (Array.isArray(actual)) matched = actual.length > 0;
      else if (typeof actual === 'object') matched = Object.keys(actual).length > 0;
      else matched = true;
      break;
    case 'eq':
      matched = String(actual) === String(expected) || actual === expected;
      break;
    case 'neq':
      matched = String(actual) !== String(expected) && actual !== expected;
      break;
    case 'gt':
      matched = Number(actual) > Number(expected);
      break;
    case 'gte':
      matched = Number(actual) >= Number(expected);
      break;
    case 'lt':
      matched = Number(actual) < Number(expected);
      break;
    case 'lte':
      matched = Number(actual) <= Number(expected);
      break;
    case 'contains':
      if (Array.isArray(actual)) {
        matched = actual.some((item) => String(item) === String(expected));
      } else {
        matched = String(actual ?? '')
          .toLowerCase()
          .includes(String(expected ?? '').toLowerCase());
      }
      break;
    default:
      matched = Boolean(actual);
  }

  return { matched, actual, expected };
}

export interface SandboxStateApi {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  entries(): Record<string, unknown>;
}

const FORBIDDEN_SCRIPT_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\bprocess\s*\./i, reason: '禁止访问宿主 process 对象' },
  { re: /\brequire\s*\(/i, reason: '禁止在沙箱脚本中使用 require()' },
  { re: /\bimport\s*\(/i, reason: '禁止动态 import()' },
  { re: /\bchild_process\b/i, reason: '禁止访问 child_process' },
  { re: /\bconstructor\s*\.\s*constructor\b/i, reason: '禁止原型链逃逸 (constructor.constructor)' },
  { re: /\b__proto__\b/i, reason: '禁止修改原型链 (__proto__)' },
];

function cloneSafeJson(val: unknown): unknown {
  if (val === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    return String(val);
  }
}

/**
 * Executes user-defined or AI-generated custom business/data-processing JavaScript inside a
 * locked-down `node:vm` context with:
 *   - ZERO host globals (`process`, `require`, `fs`, `fetch`, `Buffer`, `global`)
 *   - `codeGeneration: { strings: false, wasm: false }` (blocks eval / new Function escapes)
 *   - Hard CPU execution timeout (default 1500ms, max 3000ms)
 *   - Built-in data utilities (`utils`) & persistent per-flow KV (`state.get/set`)
 *   - Captured `console.log` lines for live step debugging
 */
export function runSandboxedTransform(input: {
  code: string;
  scope: TemplateScope;
  initialState: Record<string, unknown>;
  timeoutMs?: number;
}): {
  output: unknown;
  logs: string[];
  nextState: Record<string, unknown>;
  stateDirty: boolean;
} {
  const code = String(input.code ?? '').trim();
  if (!code) {
    return {
      output: input.scope.prev ?? input.scope.trigger,
      logs: [],
      nextState: { ...input.initialState },
      stateDirty: false,
    };
  }
  if (code.length > 32 * 1024) {
    throw new Error('自定义脚本超出 32KB 长度限制');
  }

  for (const rule of FORBIDDEN_SCRIPT_PATTERNS) {
    if (rule.re.test(code)) {
      throw new Error(`沙箱安全策略拦截：${rule.reason}`);
    }
  }

  const logs: string[] = [];
  const stateMap = new Map<string, unknown>(Object.entries(cloneSafeJson(input.initialState) as Record<string, unknown>));
  let stateDirty = false;
  let stateWrites = 0;

  const stateApi: SandboxStateApi = {
    get: (key: string) => cloneSafeJson(stateMap.get(String(key).slice(0, 120))),
    set: (key: string, value: unknown) => {
      const k = String(key).trim().slice(0, 120);
      if (!k) return;
      if (++stateWrites > 30) throw new Error('单次脚本运行最多写入 30 次持久化状态');
      const serialized = JSON.stringify(value ?? null);
      if (serialized.length > 64 * 1024) {
        throw new Error(`持久化状态 key "${k}" 超出 64KB 限制`);
      }
      stateMap.set(k, JSON.parse(serialized));
      stateDirty = true;
    },
    delete: (key: string) => {
      if (stateMap.delete(String(key).trim().slice(0, 120))) {
        stateDirty = true;
      }
    },
    entries: () => Object.fromEntries(stateMap.entries()),
  };

  const utils = Object.freeze({
    sum: (arr: unknown[], field?: string): number => {
      if (!Array.isArray(arr)) return 0;
      return arr.reduce<number>((acc, item) => {
        const n =
          field && item && typeof item === 'object'
            ? Number((item as Record<string, unknown>)[field] ?? 0)
            : Number(item ?? 0);
        return acc + (Number.isFinite(n) ? n : 0);
      }, 0);
    },
    groupBy: (arr: unknown[], field: string): Record<string, unknown[]> => {
      const out: Record<string, unknown[]> = {};
      if (!Array.isArray(arr)) return out;
      for (const item of arr) {
        const key =
          item && typeof item === 'object'
            ? String((item as Record<string, unknown>)[field] ?? 'other')
            : 'other';
        (out[key] ??= []).push(item);
      }
      return out;
    },
    pick: (obj: Record<string, unknown>, keys: string[]): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      if (!obj || typeof obj !== 'object') return out;
      for (const k of keys) {
        if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
      }
      return out;
    },
    unique: (arr: unknown[]): unknown[] => (Array.isArray(arr) ? Array.from(new Set(arr)) : []),
    formatDate: (d?: string | number | Date): string => {
      const date = d ? new Date(d) : new Date();
      return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
    },
    markdownTable: (headers: string[], rows: unknown[][]): string => {
      if (!Array.isArray(headers) || headers.length === 0) return '';
      const head = `| ${headers.map((h) => String(h).replace(/\|/g, '\\|')).join(' | ')} |`;
      const sep = `| ${headers.map(() => '---').join(' | ')} |`;
      const body = (Array.isArray(rows) ? rows : []).map(
        (r) =>
          `| ${headers
            .map((_h, idx) => String(Array.isArray(r) ? (r[idx] ?? '') : '').replace(/\|/g, '\\|'))
            .join(' | ')} |`
      );
      return [head, sep, ...body].join('\n');
    },
  });

  const safeConsole = Object.freeze({
    log: (...args: unknown[]) => {
      if (logs.length >= 50) return;
      logs.push(
        args
          .map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a)))
          .join(' ')
          .slice(0, 500)
      );
    },
    warn: (...args: unknown[]) => safeConsole.log('[WARN]', ...args),
    error: (...args: unknown[]) => safeConsole.log('[ERROR]', ...args),
  });

  const sandboxGlobals = {
    trigger: cloneSafeJson(input.scope.trigger),
    steps: cloneSafeJson(input.scope.steps),
    prev: cloneSafeJson(input.scope.prev),
    workspaceId: input.scope.workspaceId,
    flowId: input.scope.flowId,
    flowName: input.scope.flowName,
    now: input.scope.now,
    state: Object.freeze(stateApi),
    utils,
    console: safeConsole,
    JSON,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Map,
    Set,
    URLSearchParams,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
  };

  const context = vm.createContext(sandboxGlobals, {
    codeGeneration: { strings: false, wasm: false },
  });

  const timeoutMs = Math.min(3000, Math.max(200, input.timeoutMs ?? 1500));
  const wrapped = `
    (function() {
      "use strict";
      ${code}
      if (typeof run === 'function') {
        return run({ trigger, steps, prev, state, utils, workspaceId, flowId, flowName, now });
      }
      if (typeof transform === 'function') {
        return transform({ trigger, steps, prev, state, utils, workspaceId, flowId, flowName, now });
      }
    })();
  `;

  const script = new vm.Script(wrapped, { filename: 'automation-step.sandbox.js' });
  const rawResult = script.runInContext(context, { timeout: timeoutMs });

  if (rawResult && typeof (rawResult as Promise<unknown>).then === 'function') {
    throw new Error('沙箱转换脚本必须为同步纯计算函数（网络请求与插件调用请使用独立节点编排）');
  }

  return {
    output: cloneSafeJson(rawResult),
    logs,
    nextState: Object.fromEntries(stateMap.entries()),
    stateDirty,
  };
}
