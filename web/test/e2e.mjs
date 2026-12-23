// Prueba de extremo a extremo sin navegador:
//   1. interoperabilidad del cifrado con CryptoKit (si hay `swift` en el sistema)
//   2. dos clientes contra un relay local: registro, mensaje en vivo, cola sin conexión,
//      solicitud de emparejamiento y rechazo de mensajes manipulados
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as C from "../src/crypto.js";
import { Relay } from "../src/relay.js";
import * as W from "../src/wire.js";

const here = dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function makeIdentity(name) {
  return { deviceId: W.newUUID(), displayName: name, ...(await C.generateKeys()) };
}
const asPeer = (identity) => W.decodePairing(W.encodePairing(identity));

assert.equal(await C.isSupported(), true, "WebCrypto Ed25519/X25519");
const ana = await makeIdentity("Ana");
const luis = await makeIdentity("Luis");

// --- formato de cable
assert.equal(W.fromAppleDate(W.toAppleDate(1775000000000)), 1775000000000);
assert.equal(W.toAppleDate(978307200000), 0);
assert.deepEqual(W.decodePairing(W.pairingLink(ana, "https://x.test/app/")), asPeer(ana));
assert.throws(() => W.decodePairing("hola"));
assert.throws(() => W.decodePairing(JSON.stringify({ deviceId: ana.deviceId, displayName: "x", publicKey: ana.publicKey })));
console.log("ok  formato de cable y enlaces de invitación");

// --- cifrado JS <-> JS
const sealed = await C.encrypt(ana, asPeer(luis), "hola Luis ñ 👋");
assert.equal(await C.decrypt(luis, asPeer(ana), sealed), "hola Luis ñ 👋");
const tampered = W.fromB64(sealed); tampered[20] ^= 1;
await assert.rejects(C.decrypt(luis, asPeer(ana), W.toB64(tampered)));
const eva = await makeIdentity("Eva");
await assert.rejects(C.decrypt(eva, asPeer(ana), sealed));
console.log("ok  cifrado, detección de manipulación y de clave ajena");

// --- cifrado JS <-> CryptoKit
try {
  const swift = join(here, "interop.swift");
  const [priv, pub, fromSwift] = execFileSync("swift", [swift, "seal", ana.encryptionPublicKey], { encoding: "utf8" }).trim().split(" ");
  const swiftPeer = { encryptionPublicKey: pub };
  assert.equal(await C.decrypt(ana, swiftPeer, fromSwift), "hola desde Swift ñ 👋");
  const toSwift = await C.encrypt(ana, swiftPeer, "hola desde JS ñ 👋");
  const opened = execFileSync("swift", [swift, "open", priv, ana.encryptionPublicKey, toSwift], { encoding: "utf8" }).trim();
  assert.equal(opened, "hola desde JS ñ 👋");
  console.log("ok  interoperabilidad con CryptoKit en los dos sentidos");
} catch (error) {
  if (error.code === "ENOENT") console.log("--  sin `swift`: se omite la prueba con CryptoKit");
  else throw error;
}

// --- relay local
const port = 18000 + Math.floor(Math.random() * 1000);
const data = mkdtempSync(join(tmpdir(), "i2i-relay-"));
const server = spawn("node", ["server.js"], {
  cwd: join(here, "../../phase-2-internet-relay/backend"),
  env: { ...process.env, PORT: String(port), RELAY_QUEUE_FILE: join(data, "q.json"), RELAY_DEVICE_KEYS_FILE: join(data, "k.json") },
  stdio: "ignore"
});
try {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://localhost:${port}/health`)).ok) break; } catch { await sleep(100); }
  }
  const url = `ws://localhost:${port}/ws`;

  function client(identity) {
    const box = { envelopes: [], receipts: [], errors: [], statuses: [] };
    box.relay = new Relay({
      url, identity,
      onStatus: (s) => box.statuses.push(s),
      onEnvelope: (e) => box.envelopes.push(e),
      onReceipt: (r) => box.receipts.push(r),
      onError: (e) => box.errors.push(e)
    });
    return box;
  }
  const until = async (test, label) => {
    for (let i = 0; i < 100; i++) { if (test()) return; await sleep(50); }
    assert.fail(`tiempo agotado: ${label}`);
  };
  const envelope = async (from, to, text, id = W.newUUID()) => ({
    type: "message", messageId: id, senderDeviceId: from.deviceId, receiverDeviceId: to.deviceId,
    timestamp: W.toAppleDate(Date.now()), body: await C.encrypt(from, asPeer(to), text), bodyEncoding: W.MESSAGE_ENCODING
  });

  const a = client(ana);
  const b = client(luis);
  a.relay.start();
  await until(() => a.relay.ready, "registro de Ana");
  console.log("ok  registro firmado aceptado por el relay");

  // Luis desconectado: el mensaje se encola
  assert.equal(a.relay.send(await envelope(ana, luis, "¿estás?")), true);
  await until(() => a.receipts.some((r) => r.status === "queued_offline"), "acuse de cola");
  b.relay.start();
  await until(() => b.envelopes.length === 1, "entrega de la cola");
  assert.equal(await C.decrypt(luis, asPeer(ana), b.envelopes[0].body), "¿estás?");
  console.log("ok  mensaje encolado sin conexión y entregado al conectar");

  // Los dos conectados
  assert.equal(b.relay.send(await envelope(luis, ana, "sí, aquí")), true);
  await until(() => a.envelopes.length === 1 && b.receipts.some((r) => r.status === "delivered_to_relay"), "entrega en vivo");
  assert.equal(await C.decrypt(ana, asPeer(luis), a.envelopes[0].body), "sí, aquí");
  console.log("ok  mensaje en vivo con acuse de entrega");

  // Solicitud de emparejamiento
  b.relay.send({ ...(await envelope(luis, ana, "x")), body: W.encodePairing(luis), bodyEncoding: W.PAIRING_ENCODING });
  await until(() => a.envelopes.length === 2, "solicitud de emparejamiento");
  assert.deepEqual(W.decodePairing(a.envelopes[1].body), asPeer(luis));
  console.log("ok  solicitud de emparejamiento");

  // Otra clave con el mismo deviceId: el relay la rechaza
  const impostor = client({ ...(await makeIdentity("X")), deviceId: ana.deviceId });
  impostor.relay.start();
  await until(() => impostor.errors.includes("device_key_mismatch"), "rechazo del impostor");
  impostor.relay.stop();
  console.log("ok  el relay rechaza otra clave para un dispositivo ya registrado");

  // Reconexión tras caída
  a.relay.socket.close();
  await until(() => a.statuses.at(-1) === "offline", "caída");
  a.relay.wake();
  await until(() => a.relay.ready, "reconexión");
  console.log("ok  reconexión");

  a.relay.stop();
  b.relay.stop();
} finally {
  server.kill();
}
console.log("\nTodo correcto.");
