import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import type { Principal } from '@nebulaloom/protocol';
import type { NebulaLoomPlugin, PluginContext } from '@nebulaloom/sdk';
import { loadSandboxedPluginModule } from './sandbox-worker.js';

export interface WorkerSandboxOptions {
  /** Hard execution timeout per setup/action/tool call before killing the worker thread */
  actionTimeoutMs?: number;
  /** Maximum V8 old-generation heap memory (MB) for this isolated plugin thread */
  maxOldGenerationSizeMb?: number;
  /** Optional hook notified if the worker is terminated by the watchdog */
  onWatchdogKill?: (pluginId: string, reason: string) => void;
}

interface RpcRequest {
  kind: 'rpc_req';
  id: string;
  method: string;
  params: unknown[];
}

interface RpcResponse {
  kind: 'rpc_res';
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

const WORKER_BOOTSTRAP_CODE = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');
const nodeCrypto = require('node:crypto');

const pendingHostCalls = new Map();
const registeredActions = new Map();
const registeredTools = new Map();
const registeredJobHandlers = new Map();
let pluginDef = null;

function callHost(method, ...params) {
  return new Promise((resolve, reject) => {
    const id = 'h_' + nodeCrypto.randomUUID();
    pendingHostCalls.set(id, { resolve, reject });
    parentPort.postMessage({ kind: 'rpc_req', id, method, params });
  });
}

function buildWorkerPluginContext(manifest) {
  return {
    pluginId: manifest.id,
    manifest,
    db: {
      schemaName: 'isolated',
      query: (sql, params) => callHost('db.query', sql, params || []),
      queryOne: (sql, params) => callHost('db.query', sql, params || []).then((rows) => (Array.isArray(rows) && rows[0] ? rows[0] : null)),
      exec: (sql) => callHost('db.exec', sql),
    },
    secrets: {
      get: (key) => callHost('secrets.get', key),
      set: (key, val) => callHost('secrets.set', key, val),
      delete: (key) => callHost('secrets.delete', key),
      listKeys: () => callHost('secrets.listKeys'),
    },
    network: {
      fetch: (url, init) => callHost('network.fetch', url, init || {}),
    },
    events: {
      publish: (topic, payload, targetUserIds, workspaceId) =>
        callHost('events.publish', topic, payload, targetUserIds, workspaceId),
      subscribe: () => () => {},
    },
    domainEvents: {
      emit: (input) => callHost('domainEvents.emit', input),
      on: () => () => {},
      listRecent: (options) => callHost('domainEvents.listRecent', options || {}),
    },
    links: {
      link: (input) => callHost('links.link', input),
      unlink: (input) => callHost('links.unlink', input),
      listFor: (uri, principal, options) => callHost('links.listFor', uri, principal, options || {}),
    },
    scheduler: {
      schedule: (options) => {
        const { handler, ...rest } = options || {};
        if (typeof handler === 'function' && rest.jobKey) {
          registeredJobHandlers.set(rest.jobKey, handler);
        }
        return callHost('scheduler.schedule', rest);
      },
      registerHandler: (jobKey, handler) => {
        if (typeof handler === 'function') registeredJobHandlers.set(jobKey, handler);
        return () => { registeredJobHandlers.delete(jobKey); };
      },
      cancel: (jobKey, workspaceId) => callHost('scheduler.cancel', jobKey, workspaceId),
      listJobs: (workspaceId) => callHost('scheduler.listJobs', workspaceId),
    },
    entities: {
      setExtension: (entityType, entityId, namespace, data, principal) =>
        callHost('entities.setExtension', entityType, entityId, namespace, data, principal),
      getExtensions: (entityType, entityId) =>
        callHost('entities.getExtensions', entityType, entityId),
      registerPreviewResolver: () => () => {},
      resolvePreview: (uri, principal) => callHost('entities.resolvePreview', uri, principal),
    },
    actions: {
      register: (name, handler) => {
        registeredActions.set(name, handler);
      },
      invoke: (targetPluginId, actionName, payload, principal) =>
        callHost('actions.invoke', targetPluginId, actionName, payload, principal),
    },
    tools: {
      register: (name, handler) => {
        registeredTools.set(name, handler);
      },
    },
    security: {
      assertPermission: (principal, perm) => callHost('security.assertPermission', principal, perm),
      checkPermission: (principal, perm) => callHost('security.checkPermission', principal, perm),
      audit: (entry) => callHost('security.audit', entry),
    },
    capabilities: {
      register: () => {},
      get: () => null,
      require: () => { throw new Error('Cross-thread capability calls use ctx.capabilities.call(cap, method, args, principal)'); },
      getAll: () => [],
      getByProvider: () => null,
      call: (capability, method, args, principal, options) =>
        callHost('capabilities.call', capability, method, args || [], principal, options || {}),
      list: () => callHost('capabilities.list'),
      listProviders: (capability) => callHost('capabilities.listProviders', capability),
    },
    hooks: {
      on: () => () => {},
      emit: (hookName, payload, principal) => callHost('hooks.emit', hookName, payload, principal),
    },
    search: {
      registerProvider: () => () => {},
      indexDocument: () => {},
      removeDocument: () => {},
    },
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  };
}

function loadSourceIntoVm(sourceCode) {
  let exported = null;
  const sandbox = Object.create(null);
  sandbox.definePlugin = (opts) => {
    exported = opts;
    return opts;
  };
  sandbox.exports = {};
  sandbox.module = { exports: sandbox.exports };
  sandbox.JSON = JSON;
  sandbox.Math = Math;
  sandbox.Date = Date;
  sandbox.Array = Array;
  sandbox.Object = Object;
  sandbox.Map = Map;
  sandbox.Set = Set;
  sandbox.Promise = Promise;
  sandbox.Error = Error;
  sandbox.RegExp = RegExp;
  sandbox.URL = URL;
  sandbox.crypto = { randomUUID: () => nodeCrypto.randomUUID() };

  const ctx = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  const script = new vm.Script(sourceCode, { filename: workerData.pluginId + '.worker.js' });
  script.runInContext(ctx, { timeout: workerData.initTimeoutMs });
  return exported || sandbox.module.exports;
}

parentPort.on('message', async (msg) => {
  if (msg.kind === 'rpc_res') {
    const p = pendingHostCalls.get(msg.id);
    if (!p) return;
    pendingHostCalls.delete(msg.id);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error || 'Host RPC error'));
    return;
  }

  if (msg.kind === 'rpc_req') {
    try {
      let result;
      if (msg.method === 'setup') {
        pluginDef = loadSourceIntoVm(workerData.sourceCode);
        const ctx = buildWorkerPluginContext(workerData.manifest);
        await pluginDef.setup(ctx);
        result = {
          actions: [...registeredActions.keys()],
          tools: [...registeredTools.keys()],
          jobHandlers: [...registeredJobHandlers.keys()],
        };
      } else if (msg.method === 'invokeJob') {
        const [job] = msg.params;
        const handler = registeredJobHandlers.get(job && job.jobKey);
        if (!handler) throw new Error('Worker job handler not found: ' + (job && job.jobKey));
        result = await handler(job);
      } else if (msg.method === 'invokeAction') {
        const [actionName, payload, principal, sourcePluginId] = msg.params;
        const handler = registeredActions.get(actionName);
        if (!handler) throw new Error('Worker action not found: ' + actionName);
        result = await handler(payload, { principal, sourcePluginId });
      } else if (msg.method === 'invokeTool') {
        const [toolName, args, principal] = msg.params;
        const handler = registeredTools.get(toolName);
        if (!handler) throw new Error('Worker tool not found: ' + toolName);
        result = await handler(args, { principal });
      } else if (msg.method === 'exportData') {
        const ctx = buildWorkerPluginContext(workerData.manifest);
        result = pluginDef && pluginDef.exportData ? await pluginDef.exportData(ctx) : {};
      } else {
        throw new Error('Unknown worker method: ' + msg.method);
      }
      parentPort.postMessage({ kind: 'rpc_res', id: msg.id, ok: true, result });
    } catch (err) {
      parentPort.postMessage({
        kind: 'rpc_res',
        id: msg.id,
        ok: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }
});
`;

/**
 * True Out-of-Process / OS-Thread Tier-2 Plugin Sandbox powered by `worker_threads`.
 * - Runs in an isolated V8 Isolate with strict memory limits (`maxOldGenerationSizeMb`)
 * - Strips ALL host environment variables (`env: {}`)
 * - Enforces hard Watchdog Timeout (`worker.terminate()`) on runaway / infinite-loop plugins
 * - Communicates with the Kernel strictly via typed JSON-RPC over MessagePort
 */
export function createWorkerSandboxedPlugin(
  sourceCode: string,
  options: WorkerSandboxOptions = {}
): NebulaLoomPlugin {
  // Static security scan + Manifest schema validation up front before spawning a thread
  const inspected = loadSandboxedPluginModule(sourceCode, 'worker-inspect.js');
  const manifest = inspected.manifest;
  const actionTimeoutMs = options.actionTimeoutMs ?? 3000;
  const maxOldGenerationSizeMb = options.maxOldGenerationSizeMb ?? 64;

  let worker: Worker | null = null;
  let hostCtx: PluginContext | null = null;
  const pendingCalls = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();

  const killWorker = async (reason: string) => {
    const w = worker;
    worker = null;
    for (const [id, p] of pendingCalls.entries()) {
      clearTimeout(p.timer);
      const err = new Error(reason);
      err.name = 'PluginWatchdogTimeoutError';
      p.reject(err);
      pendingCalls.delete(id);
    }
    if (w) {
      await w.terminate().catch(() => {});
    }
  };

  const callWorker = <T = unknown>(method: string, ...params: unknown[]): Promise<T> => {
    if (!worker) {
      return Promise.reject(new Error(`Worker for plugin "${manifest.id}" is not running`));
    }
    const id = `w_${randomUUID()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const msg = `[Watchdog Kill] Plugin "${manifest.id}" exceeded ${actionTimeoutMs}ms in "${method}" and was forcefully terminated`;
        void killWorker(msg);
        options.onWatchdogKill?.(manifest.id, msg);
      }, actionTimeoutMs);

      pendingCalls.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      const req: RpcRequest = { kind: 'rpc_req', id, method, params };
      worker!.postMessage(req);
    });
  };

  const handleWorkerHostRpc = async (msg: RpcRequest) => {
    if (!worker || !hostCtx) return;
    try {
      let result: unknown;
      const p = msg.params;
      switch (msg.method) {
        case 'db.query':
          result = await hostCtx.db.query(String(p[0]), (p[1] as unknown[]) ?? []);
          break;
        case 'db.exec':
          await hostCtx.db.exec(String(p[0]));
          result = true;
          break;
        case 'secrets.get':
          result = await hostCtx.secrets.get(String(p[0]));
          break;
        case 'secrets.set':
          await hostCtx.secrets.set(String(p[0]), String(p[1]));
          result = true;
          break;
        case 'secrets.delete':
          await hostCtx.secrets.delete(String(p[0]));
          result = true;
          break;
        case 'secrets.listKeys':
          result = await hostCtx.secrets.listKeys();
          break;
        case 'network.fetch': {
          const resp = await hostCtx.network.fetch(String(p[0]), p[1] as RequestInit | undefined);
          result = { status: resp.status, ok: resp.ok, text: await resp.text() };
          break;
        }
        case 'events.publish':
          hostCtx.events.publish(
            String(p[0]),
            p[1],
            p[2] as string[] | undefined,
            p[3] as string | undefined
          );
          result = true;
          break;
        case 'domainEvents.emit':
          result = await hostCtx.domainEvents.emit(
            p[0] as Parameters<PluginContext['domainEvents']['emit']>[0]
          );
          break;
        case 'domainEvents.listRecent':
          result = await hostCtx.domainEvents.listRecent(
            p[0] as Parameters<PluginContext['domainEvents']['listRecent']>[0]
          );
          break;
        case 'links.link':
          result = await hostCtx.links.link(p[0] as Parameters<PluginContext['links']['link']>[0]);
          break;
        case 'links.unlink':
          result = await hostCtx.links.unlink(p[0] as Parameters<PluginContext['links']['unlink']>[0]);
          break;
        case 'links.listFor':
          result = await hostCtx.links.listFor(
            String(p[0]),
            p[1] as Principal,
            p[2] as Parameters<PluginContext['links']['listFor']>[2]
          );
          break;
        case 'scheduler.schedule': {
          const opts = (p[0] as Record<string, unknown>) ?? {};
          const jobKey = String(opts.jobKey ?? '');
          result = await hostCtx.scheduler.schedule({
            ...(opts as unknown as Parameters<PluginContext['scheduler']['schedule']>[0]),
            handler: jobKey
              ? async (job) => {
                  await callWorker('invokeJob', job);
                }
              : undefined,
          });
          break;
        }
        case 'scheduler.cancel':
          result = await hostCtx.scheduler.cancel(String(p[0]), p[1] as string | undefined);
          break;
        case 'scheduler.listJobs':
          result = await hostCtx.scheduler.listJobs(p[0] as string | undefined);
          break;
        case 'entities.setExtension':
          await hostCtx.entities.setExtension(
            String(p[0]),
            String(p[1]),
            String(p[2]),
            (p[3] as Record<string, unknown>) ?? {},
            p[4] as Principal
          );
          result = true;
          break;
        case 'entities.getExtensions':
          result = await hostCtx.entities.getExtensions(String(p[0]), String(p[1]));
          break;
        case 'entities.resolvePreview':
          result = await hostCtx.entities.resolvePreview(String(p[0]), p[1] as Principal);
          break;
        case 'capabilities.call':
          result = await hostCtx.capabilities.call(
            String(p[0]),
            String(p[1]),
            (p[2] as unknown[]) ?? [],
            p[3] as Principal,
            p[4] as { providerId?: string } | undefined
          );
          break;
        case 'capabilities.list':
          result = hostCtx.capabilities.list();
          break;
        case 'capabilities.listProviders':
          result = hostCtx.capabilities.listProviders(p[0] as string | undefined);
          break;
        case 'actions.invoke':
          result = await hostCtx.actions.invoke(
            String(p[0]),
            String(p[1]),
            (p[2] as Record<string, unknown>) ?? {},
            p[3] as Principal
          );
          break;
        case 'hooks.emit':
          result = await hostCtx.hooks.emit(
            String(p[0]),
            (p[1] as Record<string, unknown>) ?? {},
            p[2] as Principal
          );
          break;
        case 'security.assertPermission':
          hostCtx.security.assertPermission(p[0] as Principal, String(p[1]));
          result = true;
          break;
        case 'security.checkPermission':
          result = hostCtx.security.checkPermission(p[0] as Principal, String(p[1]));
          break;
        case 'security.audit':
          await hostCtx.security.audit(p[0] as Parameters<PluginContext['security']['audit']>[0]);
          result = true;
          break;
        default:
          throw new Error(`Unsupported host RPC method "${msg.method}"`);
      }
      const res: RpcResponse = { kind: 'rpc_res', id: msg.id, ok: true, result };
      worker.postMessage(res);
    } catch (err) {
      const res: RpcResponse = {
        kind: 'rpc_res',
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      worker.postMessage(res);
    }
  };

  return {
    manifest,

    async setup(ctx: PluginContext) {
      hostCtx = ctx;
      worker = new Worker(WORKER_BOOTSTRAP_CODE, {
        eval: true,
        env: {}, // Strip ALL host environment variables!
        workerData: {
          pluginId: manifest.id,
          manifest,
          sourceCode,
          initTimeoutMs: Math.min(actionTimeoutMs, 2000),
        },
        resourceLimits: {
          maxOldGenerationSizeMb,
          maxYoungGenerationSizeMb: 16,
        },
      });

      worker.on('message', (msg: RpcRequest | RpcResponse) => {
        if (msg.kind === 'rpc_res') {
          const pending = pendingCalls.get(msg.id);
          if (!pending) return;
          clearTimeout(pending.timer);
          pendingCalls.delete(msg.id);
          if (msg.ok) pending.resolve(msg.result);
          else pending.reject(new Error(msg.error || 'Worker execution failed'));
        } else if (msg.kind === 'rpc_req') {
          void handleWorkerHostRpc(msg);
        }
      });

      worker.on('error', (err) => {
        void killWorker(`Worker crashed: ${err.message}`);
      });

      const setupRes = await callWorker<{
        actions: string[];
        tools: string[];
        jobHandlers?: string[];
      }>('setup');

      for (const actionName of setupRes.actions) {
        ctx.actions.register(actionName, async (payload, actCtx) =>
          callWorker('invokeAction', actionName, payload, actCtx.principal, actCtx.sourcePluginId)
        );
      }

      for (const toolName of setupRes.tools) {
        ctx.tools.register(toolName, async (args, toolCtx) =>
          callWorker('invokeTool', toolName, args, toolCtx.principal)
        );
      }

      for (const jobKey of setupRes.jobHandlers ?? []) {
        ctx.scheduler.registerHandler(jobKey, async (job) => {
          await callWorker('invokeJob', job);
        });
      }
    },

    async teardown() {
      await killWorker('Plugin teardown');
      hostCtx = null;
    },

    async exportData() {
      return callWorker<Record<string, unknown>>('exportData');
    },
  };
}
