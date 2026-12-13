import { validateSnapshot, snapshotDigest } from "./protocol.mjs";
const budget=512*1024*1024;
export async function openSaveStore(database, boundPilot) {
  if (!/^wvn-kit-v1-[a-f0-9]{64}$/.test(database)) throw Error('INVALID_PARTITION');
  function scope(pilot){ if(pilot!==boundPilot)throw Error('WRONG_PILOT'); return pilot; }
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open(database, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("heads", { keyPath: "pilot" });
      r.result.createObjectStore("snapshots", { keyPath: "id" }).createIndex("pilot", "pilot");
    };
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    r.onblocked = () => reject(Error("存档数据库被其他页面占用，请关闭旧页面后重试"));
  });
  db.onversionchange = () => db.close();
  function read(store, key) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, "readonly"), r = t.objectStore(store).get(key);
      r.onsuccess = () => resolve(r.result ?? null); r.onerror = () => reject(r.error);
    });
  }
  return {
    close() { db.close(); },
    async get(pilot) { return read("heads", scope(pilot)); },
    async getRevision(id, pilot) {
      scope(pilot);
      const row = await read("snapshots", id);
      if (!row || row.pilot !== pilot) throw Error("存档历史不属于当前版本");
      return row;
    },
    async history(pilot) {
      scope(pilot);
      return new Promise((resolve, reject) => {
        const rows = [], t = db.transaction("snapshots", "readonly");
        const r = t.objectStore("snapshots").index("pilot").openCursor(IDBKeyRange.only(pilot));
        r.onsuccess = () => {
          const cursor = r.result;
          if (!cursor) return;
          const { id, pilot, revision, digest, reason, runtimeReleaseId, createdAt, bytes } = cursor.value;
          rows.push({ id, pilot, revision, digest, reason, ...(runtimeReleaseId?{runtimeReleaseId}:{}), createdAt, bytes }); cursor.continue();
        };
        t.oncomplete = () => resolve(rows.sort((a, b) => b.revision - a.revision));
        t.onabort = () => reject(t.error);
      });
    },
    async commit(pilot, base, input, reason = "engine", check = () => {}) {
      scope(pilot);
      if (!Number.isSafeInteger(base) || base < 0 || !["engine", "legacy-import", "file-import", "restore"].includes(reason)) throw Error("无效存档事务");
      const snapshot = validateSnapshot(input, pilot), digest = await snapshotDigest(snapshot);
      check();
      const bytes = snapshot.files.reduce((n, f) => n + f.data.byteLength, 0);
      return new Promise((resolve, reject) => {
        const t = db.transaction(["heads", "snapshots"], "readwrite", { durability: "strict" });
        let result, failure;
        const fail = message => { failure = Error(message); t.abort(); };
        const heads = t.objectStore("heads"), r = heads.get(pilot);
        r.onsuccess = () => {
          try { check(); } catch { return fail('账号状态已变化；原本机存档未修改'); }
          const current = r.result;
          if ((current?.revision ?? 0) !== base) return fail("另一个页面已保存新进度；本页暂停保存，请先导出本页存档再重新载入");
          if (current?.digest === digest) { result = current; return; }
          if (reason === "engine" && current?.snapshot.files.length && !snapshot.files.length) return fail("拒绝用空存档覆盖已有进度");
          if ((current?.bytesHeld ?? 0) + bytes > budget) return fail("本机历史备份已达 512 MiB；请先导出备份，当前进度未覆盖");
          result = { id: crypto.randomUUID(), pilot, revision: base + 1, digest, snapshot, reason, ...(database.startsWith("wvn-engine-releases-v1-")?{runtimeReleaseId:database.slice("wvn-engine-releases-v1-".length)}:{}), bytes, bytesHeld: (current?.bytesHeld ?? 0) + bytes, createdAt: new Date().toISOString() };
          t.objectStore("snapshots").add(result);
          heads.put(result);
        };
        t.oncomplete = () => resolve(result);
        t.onabort = () => reject(failure ?? t.error ?? Error("本机保存失败；请立即导出存档备份"));
        t.onerror = () => { /* onabort is the single failure acknowledgement */ };
      });
    },
  };
}

