import "./style.css";
import QRCode from "qrcode";
import * as C from "./crypto.js";
import { Relay } from "./relay.js";
import { scanQR } from "./scanner.js";
import * as store from "./store.js";
import * as W from "./wire.js";

const DEFAULT_RELAY = import.meta.env.VITE_RELAY_URL ?? "wss://ws-relay-zi5u.onrender.com/ws";
const app = document.getElementById("app");

const state = {
  identity: null,
  peers: [],
  requests: [], // solicitudes de emparejamiento recibidas y aún sin responder
  relayUrl: DEFAULT_RELAY,
  conn: "offline",
  relayError: null,
  tab: "chats", // chats | pair | me
  chatPeerId: null,
  toast: null
};
let relay = null;
let toastTimer = null;

// ---------- utilidades de DOM

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "value") el.value = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

function toast(text) {
  state.toast = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = null;
    document.querySelector(".toast")?.remove();
  }, 3500);
  document.querySelector(".toast")?.remove();
  document.body.append(h("div", { class: "toast", role: "status" }, text));
}

const peerById = (id) => state.peers.find((p) => p.id === id);
const initial = (name) => (name.trim()[0] ?? "?").toUpperCase();

function timeLabel(ms) {
  const date = new Date(ms);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("es-ES", { day: "numeric", month: "short" });
}

const CONN_LABEL = { online: "Conectado", connecting: "Conectando…", offline: "Sin conexión" };
const STATUS_LABEL = { pending: "Pendiente de enviar", sent: "Enviado", delivered: "Entregado", queued: "En cola: se entregará cuando se conecte" };
const STATUS_MARK = { pending: "◷", sent: "✓", delivered: "✓✓", queued: "✓" };
const RELAY_ERRORS = {
  device_key_mismatch: "El servidor ya conoce este dispositivo con otra clave.",
  stale_registration: "La hora de este dispositivo no coincide con la del servidor.",
  invalid_signature: "El servidor ha rechazado la firma de este dispositivo.",
  invalid_url: "La dirección del servidor no es válida."
};

// ---------- arranque

async function boot() {
  if (!(await C.isSupported())) {
    app.replaceChildren(
      h("main", { class: "center" },
        h("h1", null, "Navegador no compatible"),
        h("p", null, "i2i necesita cifrado Ed25519 y X25519 en el navegador. Actualiza a iOS 17 o posterior, o usa una versión reciente de Safari, Chrome o Firefox.")
      )
    );
    return;
  }

  state.identity = (await store.getValue("identity")) ?? null;
  state.peers = await store.allPeers();
  state.requests = (await store.getValue("requests")) ?? [];
  state.relayUrl = (await store.getValue("relayUrl")) ?? DEFAULT_RELAY;
  navigator.storage?.persist?.().catch(() => {});

  if (state.identity) {
    startRelay();
    await consumeInviteHash();
  }
  render();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") relay?.wake();
  });
  window.addEventListener("online", () => relay?.wake());
  window.addEventListener("hashchange", async () => {
    if (state.identity && (await consumeInviteHash())) render();
  });
}

async function createIdentity(name) {
  const identity = {
    deviceId: W.newUUID(),
    displayName: name.trim().slice(0, 60),
    createdAt: Date.now(),
    ...(await C.generateKeys())
  };
  await store.setValue("identity", identity);
  state.identity = identity;
  startRelay();
  await consumeInviteHash();
  render();
}

// ---------- relay

function startRelay() {
  relay?.stop();
  state.relayError = null;
  relay = new Relay({
    url: state.relayUrl,
    identity: state.identity,
    onStatus(status) {
      state.conn = status;
      if (status === "online") {
        state.relayError = null;
        flushOutbox();
      }
      updateConnBadges();
    },
    onEnvelope: (envelope) => handleEnvelope(envelope).catch((error) => console.error("[i2i] entrada", error)),
    onReceipt: (receipt) => handleReceipt(receipt).catch((error) => console.error("[i2i] acuse", error)),
    onError(code) {
      state.relayError = RELAY_ERRORS[code] ?? `Error del servidor: ${code}`;
      if (code === "device_key_mismatch") relay.stop();
      updateConnBadges();
    }
  });
  relay.start();
}

function updateConnBadges() {
  for (const el of document.querySelectorAll("[data-conn]")) {
    el.dataset.conn = state.conn;
    el.textContent = state.relayError ?? CONN_LABEL[state.conn];
  }
}

async function flushOutbox() {
  for (const peer of state.peers.filter((p) => p.helloPending)) await sendPairingHello(peer);
  for (const message of await store.pendingMessages()) await transmit(message);
}

async function transmit(message) {
  const peer = peerById(message.peerId);
  if (!peer || !relay?.ready) return;
  const sent = relay.send({
    type: "message",
    messageId: message.id,
    senderDeviceId: state.identity.deviceId,
    receiverDeviceId: peer.id,
    timestamp: W.toAppleDate(message.ts),
    body: await C.encrypt(state.identity, peer, message.body),
    bodyEncoding: W.MESSAGE_ENCODING
  });
  if (!sent) return;
  // El acuse del relay puede llegar antes de que termine este guardado: no lo pises.
  const current = await store.getMessage(message.id);
  if (current?.status === "pending") {
    current.status = "sent";
    await store.saveMessage(current);
    updateBubbleStatus(current);
  }
}

async function handleReceipt(receipt) {
  const id = W.normalizeId(receipt.messageId);
  const message = id && (await store.getMessage(id));
  if (!message || message.dir !== "out") return;
  if (receipt.status === "delivered_to_relay") message.status = "delivered";
  else if (receipt.status === "queued_offline") message.status = "queued";
  else return;
  await store.saveMessage(message);
  updateBubbleStatus(message);
}

async function handleEnvelope(envelope) {
  const sender = W.normalizeId(envelope.senderDeviceId);
  const receiver = W.normalizeId(envelope.receiverDeviceId);
  const id = W.normalizeId(envelope.messageId);
  if (!sender || !id || receiver !== state.identity.deviceId) return;

  if (envelope.bodyEncoding === W.PAIRING_ENCODING) {
    await handlePairingRequest(sender, envelope.body);
    return;
  }

  const peer = peerById(sender);
  if (!peer || typeof envelope.body !== "string") return;
  if (await store.getMessage(id)) return; // duplicado

  let body;
  try {
    body = await C.decrypt(state.identity, peer, envelope.body);
  } catch {
    console.warn("[i2i] mensaje descartado: no se pudo descifrar");
    return;
  }

  const message = { id, peerId: sender, dir: "in", body, ts: W.fromAppleDate(envelope.timestamp), status: "received" };
  await store.saveMessage(message);

  const viewing = state.chatPeerId === sender && document.visibilityState === "visible";
  peer.lastText = body;
  peer.lastTs = message.ts;
  if (!viewing) peer.unread = (peer.unread ?? 0) + 1;
  await store.savePeer(peer);

  if (state.chatPeerId === sender) appendBubble(message);
  else if (!state.chatPeerId && state.tab === "chats") render();
  updateTitle();
}

function updateTitle() {
  const unread = state.peers.reduce((sum, p) => sum + (p.unread ?? 0), 0) + state.requests.length;
  document.title = unread ? `(${unread}) i2i` : "i2i";
  navigator.setAppBadge?.(unread).catch(() => {});
}

// ---------- emparejamiento

async function consumeInviteHash() {
  if (!location.hash.startsWith("#p=")) return false;
  const link = location.href;
  history.replaceState(null, "", location.pathname + location.search);
  await pairFromText(link);
  return true;
}

/** Empareja a partir de un QR, un enlace o un texto pegado. */
async function pairFromText(text) {
  let payload;
  try {
    payload = W.decodePairing(text);
  } catch (error) {
    toast(error.message);
    return false;
  }
  if (payload.deviceId === state.identity.deviceId) {
    toast("Ese código es el de este mismo dispositivo.");
    return false;
  }
  await acceptPayload(payload, { sayHello: true });
  toast(`Emparejado con ${payload.displayName}`);
  state.tab = "chats";
  state.chatPeerId = payload.deviceId;
  return true;
}

async function acceptPayload(payload, { sayHello }) {
  const existing = peerById(payload.deviceId);
  const peer = {
    unread: 0,
    lastTs: Date.now(),
    lastText: "",
    ...existing,
    id: payload.deviceId,
    displayName: payload.displayName,
    publicKey: payload.publicKey,
    encryptionPublicKey: payload.encryptionPublicKey,
    pairingDate: existing?.pairingDate ?? Date.now(),
    helloPending: sayHello
  };
  await store.savePeer(peer);
  if (existing) Object.assign(existing, peer);
  else state.peers.push(peer);

  state.requests = state.requests.filter((r) => r.deviceId !== peer.id);
  await store.setValue("requests", state.requests);
  if (sayHello) await sendPairingHello(peer);
  updateTitle();
}

/** Le manda al otro nuestro código, para que con un solo escaneo queden emparejados los dos. */
async function sendPairingHello(peer) {
  if (!relay?.ready) return;
  const sent = relay.send({
    type: "message",
    messageId: W.newUUID(),
    senderDeviceId: state.identity.deviceId,
    receiverDeviceId: peer.id,
    timestamp: W.toAppleDate(Date.now()),
    body: W.encodePairing(state.identity),
    bodyEncoding: W.PAIRING_ENCODING
  });
  if (!sent) return;
  peer.helloPending = false;
  await store.savePeer(peer);
}

async function handlePairingRequest(sender, body) {
  let payload;
  try {
    payload = W.decodePairing(body);
  } catch {
    return;
  }
  if (payload.deviceId !== sender) return;

  const existing = peerById(sender);
  if (existing?.encryptionPublicKey === payload.encryptionPublicKey && existing.publicKey === payload.publicKey) {
    if (existing.displayName !== payload.displayName) {
      existing.displayName = payload.displayName;
      await store.savePeer(existing);
      render();
    }
    return;
  }

  const request = { ...payload, keyChanged: Boolean(existing), fingerprint: await C.fingerprint(payload.publicKey) };
  state.requests = [...state.requests.filter((r) => r.deviceId !== sender), request];
  await store.setValue("requests", state.requests);
  updateTitle();
  if (!state.chatPeerId) render();
  else toast(`${payload.displayName} quiere emparejarse contigo`);
}

async function rejectRequest(request) {
  state.requests = state.requests.filter((r) => r !== request);
  await store.setValue("requests", state.requests);
  updateTitle();
  render();
}

// ---------- mensajes

async function sendText(peer, text) {
  const message = { id: W.newUUID(), peerId: peer.id, dir: "out", body: text, ts: Date.now(), status: "pending" };
  await store.saveMessage(message);
  peer.lastText = text;
  peer.lastTs = message.ts;
  await store.savePeer(peer);
  appendBubble(message);
  await transmit(message);
}

function bubble(message) {
  const mine = message.dir === "out";
  return h("li", { class: `bubble ${mine ? "out" : "in"}`, "data-id": message.id },
    h("span", { class: "text" }, message.body),
    h("span", { class: "meta" },
      timeLabel(message.ts),
      mine && h("span", { class: "mark", "data-status": message.status, title: STATUS_LABEL[message.status] }, STATUS_MARK[message.status])
    )
  );
}

function appendBubble(message) {
  const list = document.querySelector(".messages");
  if (!list || state.chatPeerId !== message.peerId) return;
  list.querySelector(".empty")?.remove();
  list.append(bubble(message));
  list.scrollTop = list.scrollHeight;
}

function updateBubbleStatus(message) {
  const mark = document.querySelector(`.bubble[data-id="${message.id}"] .mark`);
  if (!mark) return;
  mark.dataset.status = message.status;
  mark.title = STATUS_LABEL[message.status];
  mark.textContent = STATUS_MARK[message.status];
}

// ---------- vistas

function render() {
  updateTitle();
  if (!state.identity) return app.replaceChildren(viewOnboarding());
  if (state.chatPeerId && peerById(state.chatPeerId)) return renderChat(peerById(state.chatPeerId));
  state.chatPeerId = null;

  const body = state.tab === "pair" ? viewPair() : state.tab === "me" ? viewMe() : viewChats();
  app.replaceChildren(body, tabBar());
}

function connBadge() {
  return h("span", { class: "conn", "data-conn": state.conn }, state.relayError ?? CONN_LABEL[state.conn]);
}

function tabBar() {
  const tab = (id, label, badge) =>
    h("button", { class: "tab", "aria-current": state.tab === id ? "page" : null, onclick: () => { state.tab = id; render(); } },
      label, badge ? h("span", { class: "count" }, badge) : null);
  const unread = state.peers.reduce((sum, p) => sum + (p.unread ?? 0), 0) + state.requests.length;
  return h("nav", { class: "tabs" }, tab("chats", "Chats", unread), tab("pair", "Emparejar"), tab("me", "Yo"));
}

function viewOnboarding() {
  const input = h("input", { type: "text", maxlength: 60, placeholder: "Tu nombre", autocomplete: "given-name", required: true });
  const invited = location.hash.startsWith("#p=");
  return h("main", { class: "center" },
    h("img", { class: "logo", src: "icons/icon-192.png", alt: "" }),
    h("h1", null, "i2i"),
    h("p", null, invited
      ? "Te han invitado a chatear. Elige cómo quieres que te vean y quedaréis emparejados."
      : "Mensajes cifrados de móvil a móvil. Sin número de teléfono, sin cuenta y sin contraseña."),
    h("form", {
      class: "stack",
      onsubmit: async (event) => {
        event.preventDefault();
        if (!input.value.trim()) return;
        event.target.querySelector("button").disabled = true;
        await createIdentity(input.value);
      }
    }, input, h("button", { class: "primary", type: "submit" }, "Empezar")),
    h("p", { class: "hint" }, "Tu identidad se crea y se guarda solo en este dispositivo.")
  );
}

function viewChats() {
  const peers = [...state.peers].sort((a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0));
  return h("main", null,
    h("header", { class: "bar" }, h("h1", null, "Chats"), connBadge()),
    state.requests.map((request) =>
      h("section", { class: `request ${request.keyChanged ? "warn" : ""}` },
        h("p", null,
          h("strong", null, request.displayName),
          request.keyChanged
            ? " quiere emparejarse otra vez, con una clave distinta a la que tenías. Acepta solo si sabes que ha reinstalado la app."
            : " quiere emparejarse contigo."),
        h("p", { class: "hint" }, "Huella: ", h("code", null, request.fingerprint), " · compárala con la que ve en su pestaña «Yo»."),
        h("div", { class: "row" },
          h("button", { class: "primary", onclick: async () => { await acceptPayload(request, { sayHello: false }); toast(`Emparejado con ${request.displayName}`); render(); } }, "Aceptar"),
          h("button", { onclick: () => rejectRequest(request) }, "Rechazar"))
      )),
    peers.length === 0
      ? h("div", { class: "empty" },
          h("p", null, "Todavía no tienes contactos."),
          h("button", { class: "primary", onclick: () => { state.tab = "pair"; render(); } }, "Emparejar un dispositivo"))
      : h("ul", { class: "list" }, peers.map((peer) =>
          h("li", null,
            h("button", { class: "item", onclick: () => { state.chatPeerId = peer.id; render(); } },
              h("span", { class: "avatar" }, initial(peer.displayName)),
              h("span", { class: "who" },
                h("span", { class: "name" }, peer.displayName),
                h("span", { class: "last" }, peer.lastText || "Emparejado. Di hola.")),
              h("span", { class: "side" },
                peer.lastText ? h("span", { class: "time" }, timeLabel(peer.lastTs)) : null,
                peer.unread ? h("span", { class: "count" }, peer.unread) : null)))))
  );
}

function viewPair() {
  const code = W.encodePairing(state.identity);
  const link = W.pairingLink(state.identity, location.origin + location.pathname);
  const canvas = h("canvas", { class: "qr", "aria-label": "Tu código QR de emparejamiento" });
  QRCode.toCanvas(canvas, code, { width: 260, margin: 2, errorCorrectionLevel: "M" }).catch(console.error);
  const pasted = h("textarea", { rows: 2, placeholder: "Pega aquí un enlace de invitación o un código" });

  const share = async () => {
    const data = { title: "i2i", text: `Chatea conmigo en i2i (${state.identity.displayName})`, url: link };
    try {
      if (navigator.share) await navigator.share(data);
      else {
        await navigator.clipboard.writeText(link);
        toast("Enlace copiado");
      }
    } catch (error) {
      if (error.name !== "AbortError") toast("No se pudo compartir el enlace");
    }
  };

  const scan = async () => {
    const text = await scanQR();
    if (text && (await pairFromText(text))) render();
  };

  return h("main", null,
    h("header", { class: "bar" }, h("h1", null, "Emparejar"), connBadge()),
    h("section", { class: "card center" },
      h("p", null, "Que la otra persona escanee este código, o envíale tu enlace."),
      canvas,
      h("div", { class: "row" },
        h("button", { class: "primary", onclick: scan }, "Escanear un código"),
        h("button", { onclick: share }, "Enviar mi enlace"))),
    h("section", { class: "card" },
      h("form", {
        class: "stack",
        onsubmit: async (event) => {
          event.preventDefault();
          if (pasted.value.trim() && (await pairFromText(pasted.value))) render();
        }
      }, pasted, h("button", { type: "submit" }, "Emparejar con este código")),
      h("p", { class: "hint" }, "Basta con que uno de los dos escanee o abra el enlace: el otro recibe una solicitud y la acepta."))
  );
}

function viewMe() {
  const name = h("input", { type: "text", maxlength: 60, value: state.identity.displayName, "aria-label": "Tu nombre" });
  const url = h("input", { type: "url", value: state.relayUrl, "aria-label": "Servidor relay", autocapitalize: "off", spellcheck: "false" });
  const print = h("code", null, "…");
  C.fingerprint(state.identity.publicKey).then((value) => { print.textContent = value; });
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;

  const wipeButton = h("button", { class: "danger", onclick: async () => {
    if (wipeButton.dataset.armed !== "1") {
      wipeButton.dataset.armed = "1";
      wipeButton.textContent = "Pulsa otra vez para borrarlo todo";
      setTimeout(() => { wipeButton.dataset.armed = ""; wipeButton.textContent = "Borrar identidad y mensajes"; }, 4000);
      return;
    }
    relay?.stop();
    await store.wipe();
    location.reload();
  } }, "Borrar identidad y mensajes");

  return h("main", null,
    h("header", { class: "bar" }, h("h1", null, "Yo"), connBadge()),
    h("section", { class: "card" },
      h("h2", null, "Nombre"),
      h("form", {
        class: "row",
        onsubmit: async (event) => {
          event.preventDefault();
          const value = name.value.trim().slice(0, 60);
          if (!value) return;
          state.identity.displayName = value;
          await store.setValue("identity", state.identity);
          for (const peer of state.peers) { peer.helloPending = true; await store.savePeer(peer); }
          await flushOutbox();
          toast("Nombre guardado");
        }
      }, name, h("button", { type: "submit" }, "Guardar"))),
    h("section", { class: "card" },
      h("h2", null, "Este dispositivo"),
      h("dl", null,
        h("dt", null, "Huella"), h("dd", null, print),
        h("dt", null, "Identificador"), h("dd", null, h("code", { class: "small" }, state.identity.deviceId))),
      h("p", { class: "hint" }, "La clave privada no sale de este dispositivo y los mensajes viajan cifrados de extremo a extremo: el servidor solo ve a quién van.")),
    h("section", { class: "card" },
      h("h2", null, "Servidor"),
      h("form", {
        class: "stack",
        onsubmit: async (event) => {
          event.preventDefault();
          const value = url.value.trim() || DEFAULT_RELAY;
          if (!/^wss?:\/\//.test(value)) return toast("La dirección debe empezar por wss://");
          state.relayUrl = value;
          await store.setValue("relayUrl", value);
          startRelay();
          render();
        }
      }, url, h("button", { type: "submit" }, "Usar este servidor")),
      h("p", { class: "hint" }, "El servidor gratuito se duerme si nadie lo usa: la primera conexión puede tardar medio minuto.")),
    standalone ? null : h("section", { class: "card" },
      h("h2", null, "Instalar en el iPhone"),
      h("p", null, "En Safari, pulsa Compartir y luego «Añadir a pantalla de inicio». Se abrirá como una app y conservará tus mensajes.")),
    h("section", { class: "card" }, wipeButton)
  );
}

async function renderChat(peer) {
  const messages = await store.messagesFor(peer.id);
  if (peer.unread) {
    peer.unread = 0;
    await store.savePeer(peer);
    updateTitle();
  }

  const list = h("ul", { class: "messages" },
    messages.length ? messages.map(bubble) : h("li", { class: "empty" }, "Los mensajes de este chat van cifrados de extremo a extremo."));
  const input = h("textarea", { rows: 1, placeholder: "Mensaje", "aria-label": "Mensaje", enterkeyhint: "send" });
  const submit = async () => {
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    input.style.height = "";
    await sendText(peer, text);
    input.focus();
  };
  input.addEventListener("input", () => {
    input.style.height = "";
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && matchMedia("(pointer: fine)").matches) {
      event.preventDefault();
      submit();
    }
  });

  const remove = h("button", { class: "ghost", onclick: async () => {
    if (remove.dataset.armed !== "1") {
      remove.dataset.armed = "1";
      remove.textContent = "¿Seguro?";
      setTimeout(() => { remove.dataset.armed = ""; remove.textContent = "Eliminar"; }, 4000);
      return;
    }
    await store.deletePeer(peer.id);
    state.peers = state.peers.filter((p) => p.id !== peer.id);
    state.chatPeerId = null;
    render();
  } }, "Eliminar");

  app.replaceChildren(
    h("main", { class: "chat" },
      h("header", { class: "bar" },
        h("button", { class: "ghost back", "aria-label": "Volver a chats", onclick: () => { state.chatPeerId = null; render(); } }, "‹ Chats"),
        h("div", { class: "title" }, h("h1", null, peer.displayName), connBadge()),
        remove),
      list,
      h("form", { class: "composer", onsubmit: (event) => { event.preventDefault(); submit(); } },
        input, h("button", { class: "primary", type: "submit", "aria-label": "Enviar" }, "Enviar")))
  );
  list.scrollTop = list.scrollHeight;
}

document.addEventListener("visibilitychange", async () => {
  const peer = state.chatPeerId && peerById(state.chatPeerId);
  if (document.visibilityState === "visible" && peer?.unread) {
    peer.unread = 0;
    await store.savePeer(peer);
    updateTitle();
  }
});

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

boot().catch((error) => {
  console.error(error);
  app.replaceChildren(h("main", { class: "center" }, h("h1", null, "No se pudo iniciar"), h("p", null, String(error?.message ?? error))));
});
