# i2i web

Versión web instalable (PWA) de i2i. Se abre desde el navegador y se añade a la
pantalla de inicio: no pasa por Xcode, por la App Store ni por una cuenta de
desarrollador de Apple.

Habla el mismo protocolo que la app nativa de `../ios`, así que un dispositivo
con la web puede emparejarse y chatear con otro igual o con la app de iOS:

- mismo relay (`../phase-2-internet-relay/backend`), con registro firmado Ed25519
- mismo cifrado de extremo a extremo: X25519 + HKDF-SHA256 + ChaCha20-Poly1305
- mismo formato de código QR

## Diferencias con la app nativa

- **Sin modo local.** La conexión directa entre móviles sin internet
  (MultipeerConnectivity) no existe en el navegador: todo va por el relay.
- **Sin avisos en segundo plano.** Los mensajes que llegan con la app cerrada
  esperan en el relay (hasta 100 por dispositivo) y se entregan al abrirla.
- **Un solo escaneo.** Quien escanea o abre el enlace envía su código al otro,
  que recibe una solicitud y la acepta comparando la huella. La app nativa
  ignora esa solicitud: con ella hay que escanear en los dos sentidos.
- **Enlace de invitación** además del QR, para emparejar a distancia.

## Uso

```sh
npm install
npm run dev      # desarrollo, contra el relay de producción
npm run build    # genera dist/, estático, sirve desde cualquier ruta
npm test         # cifrado contra CryptoKit + flujo completo contra un relay local
```

Para desarrollar contra un relay local:

```sh
(cd ../phase-2-internet-relay/backend && npm install && PORT=8080 npm start)
VITE_RELAY_URL=ws://localhost:8080/ws npm run dev
```

En un móvil hace falta servir `dist/` por **HTTPS**: el cifrado del navegador,
la cámara y la instalación solo funcionan en un contexto seguro.

## Dónde está cada cosa

| Fichero | Qué hace |
|---|---|
| `src/wire.js` | Formato de cable compartido con iOS (UUID, fechas, base64, QR, enlaces) |
| `src/crypto.js` | Claves, firma y cifrado; las claves privadas no son extraíbles |
| `src/relay.js` | Cliente WebSocket del relay, con reconexión |
| `src/store.js` | Identidad, contactos y mensajes en IndexedDB |
| `src/scanner.js` | Lector de QR con la cámara |
| `src/main.js` | Interfaz |
| `public/sw.js` | Service worker: abre la app sin red |
