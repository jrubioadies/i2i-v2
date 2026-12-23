// Criptografía compatible con CryptoKit de la app nativa:
//   firma:    Ed25519
//   acuerdo:  X25519 -> HKDF-SHA256(salt "i2i-relay-v1", info "message-body") -> 32 bytes
//   cifrado:  ChaCha20-Poly1305, "combined" = nonce(12) || cifrado || etiqueta(16), en base64
//
// Las claves privadas se generan con WebCrypto como NO extraíbles: el navegador
// las guarda en IndexedDB pero ni esta página puede leer sus bytes.

import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { fromB64, toB64 } from "./wire.js";

const subtle = globalThis.crypto?.subtle;
const SALT = new TextEncoder().encode("i2i-relay-v1");
const INFO = new TextEncoder().encode("message-body");
const keyCache = new Map();

export async function isSupported() {
  if (!subtle) return false;
  try {
    await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    await subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
    return true;
  } catch {
    return false;
  }
}

export async function generateKeys() {
  const signing = await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
  const agreement = await subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
  return {
    signKey: signing.privateKey,
    encKey: agreement.privateKey,
    publicKey: toB64(new Uint8Array(await subtle.exportKey("raw", signing.publicKey))),
    encryptionPublicKey: toB64(new Uint8Array(await subtle.exportKey("raw", agreement.publicKey)))
  };
}

export async function sign(identity, text) {
  const signature = await subtle.sign({ name: "Ed25519" }, identity.signKey, new TextEncoder().encode(text));
  return toB64(new Uint8Array(signature));
}

async function symmetricKey(identity, peer) {
  const cacheId = `${identity.deviceId}|${peer.encryptionPublicKey}`;
  const cached = keyCache.get(cacheId);
  if (cached) return cached;

  const remote = await subtle.importKey("raw", fromB64(peer.encryptionPublicKey), { name: "X25519" }, false, []);
  const shared = await subtle.deriveBits({ name: "X25519", public: remote }, identity.encKey, 256);
  const hkdfKey = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const bits = await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: SALT, info: INFO }, hkdfKey, 256);
  const key = new Uint8Array(bits);
  keyCache.set(cacheId, key);
  return key;
}

export async function encrypt(identity, peer, plaintext) {
  const key = await symmetricKey(identity, peer);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const sealed = chacha20poly1305(key, nonce).encrypt(new TextEncoder().encode(plaintext));
  const combined = new Uint8Array(nonce.length + sealed.length);
  combined.set(nonce, 0);
  combined.set(sealed, nonce.length);
  return toB64(combined);
}

/** Lanza si el mensaje no viene de quien dice o ha sido alterado. */
export async function decrypt(identity, peer, ciphertext) {
  const key = await symmetricKey(identity, peer);
  const combined = fromB64(ciphertext);
  if (combined.length < 12 + 16) throw new Error("Mensaje cifrado demasiado corto");
  const opened = chacha20poly1305(key, combined.subarray(0, 12)).decrypt(combined.subarray(12));
  return new TextDecoder("utf-8", { fatal: true }).decode(opened);
}

/** Huella corta de la clave de firma, para comparar a ojo entre dos pantallas. */
export async function fingerprint(publicKeyB64) {
  const digest = new Uint8Array(await subtle.digest("SHA-256", fromB64(publicKeyB64)));
  const hex = [...digest.subarray(0, 6)].map((b) => b.toString(16).padStart(2, "0").toUpperCase());
  return `${hex.slice(0, 2).join("")} ${hex.slice(2, 4).join("")} ${hex.slice(4, 6).join("")}`;
}
