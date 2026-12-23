// Cliente del relay WebSocket (phase-2-internet-relay/backend/server.js).
// Estados: "offline" | "connecting" | "online"

import { sign } from "./crypto.js";

export class Relay {
  constructor({ url, identity, onStatus, onEnvelope, onReceipt, onError }) {
    this.url = url;
    this.identity = identity;
    this.onStatus = onStatus ?? (() => {});
    this.onEnvelope = onEnvelope ?? (() => {});
    this.onReceipt = onReceipt ?? (() => {});
    this.onError = onError ?? (() => {});
    this.socket = null;
    this.status = "offline";
    this.wanted = false;
    this.attempts = 0;
    this.timer = null;
  }

  get ready() {
    return this.status === "online" && this.socket?.readyState === WebSocket.OPEN;
  }

  start() {
    this.wanted = true;
    this.connect();
  }

  stop() {
    this.wanted = false;
    clearTimeout(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.setStatus("offline");
  }

  /** Reintenta ya, sin esperar al temporizador (p. ej. al volver a primer plano). */
  wake() {
    if (!this.wanted || this.socket) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.connect();
  }

  send(payload) {
    if (!this.ready) return false;
    this.socket.send(JSON.stringify(payload));
    return true;
  }

  setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    this.onStatus(status);
  }

  connect() {
    if (!this.wanted || this.socket) return;
    this.setStatus("connecting");

    let socket;
    try {
      socket = new WebSocket(this.url);
    } catch (error) {
      this.onError("invalid_url");
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.addEventListener("open", async () => {
      try {
        const timestamp = Date.now();
        const signature = await sign(this.identity, `${this.identity.deviceId}|${timestamp}`);
        if (this.socket !== socket) return;
        socket.send(JSON.stringify({
          type: "register",
          deviceId: this.identity.deviceId,
          publicKey: this.identity.publicKey,
          timestamp,
          signature
        }));
      } catch (error) {
        this.onError("sign_failed");
        socket.close();
      }
    });

    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) return;
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

      if (payload.type === "registered") {
        this.attempts = 0;
        this.setStatus("online");
      } else if (payload.type === "message") {
        this.onEnvelope(payload);
      } else if (payload.type === "delivery") {
        this.onReceipt(payload);
      } else if (payload.type === "error") {
        this.onError(payload.code ?? "unknown");
      }
    });

    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.setStatus("offline");
      this.scheduleReconnect();
    });

    socket.addEventListener("error", () => {
      // Siempre va seguido de "close"; ahí se gestiona la reconexión.
    });
  }

  scheduleReconnect() {
    if (!this.wanted || this.timer) return;
    this.attempts += 1;
    const delay = Math.min(this.attempts * 2000, 20000);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connect();
    }, delay);
  }
}
