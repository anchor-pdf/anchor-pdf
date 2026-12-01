// SPDX-License-Identifier: AGPL-3.0-or-later
// Talks to the PDF worker. Every call returns a promise; long jobs can report progress.

let worker;
let ready;
let seq = 0;
const pending = new Map();

export function startWorker() {
  if (worker) return ready;
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("The PDF engine did not start. Please reload the page.")), 60000);
    worker.addEventListener("message", function first(e) {
      if (e.data?.ready) {
        clearTimeout(timer);
        worker.removeEventListener("message", first);
        resolve();
      }
    });
    worker.addEventListener("error", (e) => {
      clearTimeout(timer);
      reject(new Error("The PDF engine failed to load: " + (e.message || "unknown error")));
    });
  });
  worker.addEventListener("message", (e) => {
    const { id, result, error, progress } = e.data || {};
    const p = pending.get(id);
    if (!p) return;
    if (progress) return p.onProgress?.(progress);
    pending.delete(id);
    if (error) p.reject(new Error(error));
    else p.resolve(result);
  });
  return ready;
}

export async function call(method, args = [], { onProgress, transfer = [] } = {}) {
  await startWorker();
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, method, args }, transfer);
  });
}

// Convenience wrappers with names that read well at the call site.
export const pdf = new Proxy({}, {
  get: (_, method) => (...args) => call(method, args),
});
