// Lector de QR con la cámara. Devuelve el texto leído, o null si se cancela o no hay cámara.

import jsQR from "jsqr";

export function scanQR() {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.setAttribute("playsinline", "");
    video.muted = true;

    const message = document.createElement("p");
    message.textContent = "Apunta al código QR del otro dispositivo";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancelar";

    const overlay = document.createElement("div");
    overlay.className = "scanner";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", "Escanear código QR");
    overlay.append(video, message, cancel);
    document.body.append(overlay);

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    let stream = null;
    let frame = 0;
    let done = false;

    const finish = (result) => {
      if (done) return;
      done = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      overlay.remove();
      resolve(result);
    };
    cancel.addEventListener("click", () => finish(null));

    const tick = () => {
      if (done) return;
      if (video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth) {
        // Reducir el fotograma mantiene la lectura fluida en móviles.
        const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(image.data, image.width, image.height, { inversionAttempts: "dontInvert" });
        if (code?.data) return finish(code.data);
      }
      frame = requestAnimationFrame(tick);
    };

    if (!navigator.mediaDevices?.getUserMedia) {
      message.textContent = "Este navegador no da acceso a la cámara. Usa el enlace de invitación.";
      return;
    }

    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
      .then((mediaStream) => {
        if (done) return mediaStream.getTracks().forEach((track) => track.stop());
        stream = mediaStream;
        video.srcObject = mediaStream;
        return video.play().then(() => { frame = requestAnimationFrame(tick); });
      })
      .catch((error) => {
        message.textContent = error?.name === "NotAllowedError"
          ? "No hay permiso para usar la cámara. Actívalo en los ajustes del navegador o usa el enlace de invitación."
          : "No se pudo abrir la cámara. Usa el enlace de invitación.";
      });
  });
}
