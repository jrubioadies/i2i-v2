// Formato de cable compartido con la app nativa de iOS (Swift JSONEncoder por defecto):
//   UUID  -> cadena en mayúsculas
//   Data  -> base64 estándar
//   Date  -> segundos desde 2001-01-01 (fecha de referencia de Apple)

export const MESSAGE_ENCODING = "chacha20poly1305-base64";
export const PAIRING_ENCODING = "i2i-pairing-request-v1";

const APPLE_EPOCH_OFFSET = 978307200;
const UUID_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

export function toB64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromB64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toB64Url(text) {
  return toB64(new TextEncoder().encode(text)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64Url(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  return new TextDecoder().decode(fromB64(padded));
}

export const toAppleDate = (ms) => ms / 1000 - APPLE_EPOCH_OFFSET;

export function fromAppleDate(seconds) {
  const ms = (Number(seconds) + APPLE_EPOCH_OFFSET) * 1000;
  return Number.isFinite(ms) && ms > 0 ? ms : Date.now();
}

export function newUUID() {
  return crypto.randomUUID().toUpperCase();
}

export function normalizeId(id) {
  const value = String(id ?? "").trim().toUpperCase();
  return UUID_RE.test(value) ? value : null;
}

/** JSON que va dentro del QR; idéntico al PairingPayload de iOS. */
export function encodePairing(identity) {
  return JSON.stringify({
    deviceId: identity.deviceId,
    displayName: identity.displayName,
    publicKey: identity.publicKey,
    encryptionPublicKey: identity.encryptionPublicKey
  });
}

export function pairingLink(identity, baseUrl) {
  return `${baseUrl}#p=${toB64Url(encodePairing(identity))}`;
}

/** Acepta el JSON del QR o un enlace de invitación. Lanza Error con mensaje legible. */
export function decodePairing(input) {
  let text = String(input ?? "").trim();
  const hashAt = text.indexOf("#p=");
  if (hashAt !== -1) {
    try {
      text = fromB64Url(text.slice(hashAt + 3).trim());
    } catch {
      throw new Error("El enlace de invitación está dañado.");
    }
  }

  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Esto no es un código de emparejamiento de i2i.");
  }

  const deviceId = normalizeId(raw?.deviceId);
  if (!deviceId) throw new Error("El código no trae un identificador de dispositivo válido.");
  if (!isKey(raw.publicKey)) throw new Error("El código no trae una clave de firma válida.");
  if (!isKey(raw.encryptionPublicKey)) {
    throw new Error("Este código es de una versión antigua, sin clave de cifrado. Genera uno nuevo en el otro dispositivo.");
  }

  return {
    deviceId,
    displayName: String(raw.displayName ?? "").slice(0, 60) || "Sin nombre",
    publicKey: raw.publicKey,
    encryptionPublicKey: raw.encryptionPublicKey
  };
}

function isKey(value) {
  if (typeof value !== "string") return false;
  try {
    return fromB64(value).length === 32;
  } catch {
    return false;
  }
}
