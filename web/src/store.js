// Persistencia local en IndexedDB. Todo se queda en el dispositivo.
//   kv        clave -> valor (identidad con sus CryptoKey, ajustes, solicitudes pendientes)
//   peers     contactos emparejados, por id
//   messages  mensajes, por id, con índice por contacto

const DB_NAME = "i2i";
const DB_VERSION = 1;
let dbPromise;

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("kv");
      db.createObjectStore("peers", { keyPath: "id" });
      db.createObjectStore("messages", { keyPath: "id" }).createIndex("peerId", "peerId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

async function run(storeName, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = work(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const getValue = (key) => run("kv", "readonly", (s) => s.get(key));
export const setValue = (key, value) => run("kv", "readwrite", (s) => s.put(value, key));

export const allPeers = () => run("peers", "readonly", (s) => s.getAll());
export const savePeer = (peer) => run("peers", "readwrite", (s) => s.put(peer));

export async function deletePeer(peerId) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["peers", "messages"], "readwrite");
    tx.objectStore("peers").delete(peerId);
    const cursorRequest = tx.objectStore("messages").index("peerId").openCursor(IDBKeyRange.only(peerId));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export const getMessage = (id) => run("messages", "readonly", (s) => s.get(id));
export const saveMessage = (message) => run("messages", "readwrite", (s) => s.put(message));

export async function messagesFor(peerId) {
  const list = await run("messages", "readonly", (s) => s.index("peerId").getAll(IDBKeyRange.only(peerId)));
  return list.sort((a, b) => a.ts - b.ts);
}

export async function pendingMessages() {
  const list = await run("messages", "readonly", (s) => s.getAll());
  return list.filter((m) => m.dir === "out" && m.status === "pending").sort((a, b) => a.ts - b.ts);
}

export async function wipe() {
  const db = await open();
  db.close();
  dbPromise = undefined;
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}
