// backend/runtimeEnv.js — Async-local Workers runtime bindings & environment lookup
import { AsyncLocalStorage } from 'node:async_hooks';

const workerContextStorage = new AsyncLocalStorage();
let defaultWorkerEnv = null;

export function setWorkerDefaultEnv(env) {
  if (env && typeof env === 'object') {
    defaultWorkerEnv = env;
  }
}

export function runWithWorkerContext({ env, ctx }, fn) {
  return workerContextStorage.run({ env: env || defaultWorkerEnv, ctx: ctx || null }, fn);
}

export function getWorkerEnv() {
  const store = workerContextStorage.getStore();
  return store?.env || defaultWorkerEnv || null;
}

export function isWorkersRuntime() {
  return Boolean(getWorkerEnv());
}

export function getEnvVar(name) {
  if (typeof process !== 'undefined' && process.env && process.env[name] !== undefined) {
    return String(process.env[name]);
  }
  const workerEnv = getWorkerEnv();
  const val = workerEnv && workerEnv[name];
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  return '';
}

export function trackBackgroundTask(promise) {
  const store = workerContextStorage.getStore();
  const ctx = store?.ctx;
  const safePromise = Promise.resolve(promise).catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(safePromise);
  }
  return safePromise;
}
