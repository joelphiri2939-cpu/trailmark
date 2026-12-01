// IndexedDB wrapper. Stores required by the spec.
const STORES = { cached_projects: 'id', cached_project_records: 'id', pending_operations: 'opId', pending_uploads: 'id', cached_user_preferences: 'key', sync_metadata: 'key' };
let dbp;
function open() {
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('trailmark', 1);
    r.onupgradeneeded = () => Object.entries(STORES).forEach(([n, k]) => r.result.createObjectStore(n, { keyPath: k }));
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
}
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode), out = fn(t.objectStore(store));
    t.oncomplete = () => res(out.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
export const dbPut = (s, v) => tx(s, 'readwrite', (o) => o.put(v));
export const dbGet = (s, k) => tx(s, 'readonly', (o) => o.get(k));
export const dbDel = (s, k) => tx(s, 'readwrite', (o) => o.delete(k));
export const dbAll = (s) => tx(s, 'readonly', (o) => o.getAll());
export const isQuota = (e) => e && (e.name === 'QuotaExceededError' || e.code === 22);
