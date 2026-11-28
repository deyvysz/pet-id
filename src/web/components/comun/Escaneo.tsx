"use client";
// Escaneo guiado: abre la cámara dentro de la página, encuadra con un óvalo y dispara
// cuando la imagen deja de moverse. Entrega un File igual al del input de archivo,
// así que todo lo que viene después (revisión, subida, worker) no cambia.
import { useCallback, useEffect, useRef, useState } from "react";
import s from "./Escaneo.module.css";

export interface PasoEscaneo {
  clave: string;
  titulo: string;
  ayuda: string;
}

/** Muestras seguidas sin movimiento para disparar (cada muestra son 200 ms). */
const MUESTRAS_QUIETO = 6;
/** Diferencia media por píxel por debajo de la cual consideramos que no hay movimiento. */
const UMBRAL_MOVIMIENTO = 7;
const ANCHO_MUESTRA = 64;
const ALTO_MUESTRA = 48;

type Fase = "iniciando" | "camara" | "revision" | "guardando" | "sin-camara";

function mensajeCamara(e: unknown): string {
  const nombre = e instanceof DOMException ? e.name : "";
  if (nombre === "NotAllowedError" || nombre === "SecurityError") return "No diste permiso para usar la cámara.";
  if (nombre === "NotFoundError" || nombre === "OverconstrainedError") return "No encontramos una cámara en este equipo.";
  if (nombre === "NotReadableError") return "Otra aplicación está usando la cámara.";
  return "No pudimos abrir la cámara.";
}

export default function Escaneo({ pasos, titulo, onToma, onCerrar, onSinCamara }: {
  pasos: PasoEscaneo[];
  /** Título de la barra, por ejemplo "Escaneo de Max". */
  titulo: string;
  /** Recibe cada foto tomada. Si lanza, el escaneo muestra el error y deja repetir. */
  onToma: (clave: string, archivo: File) => Promise<void> | void;
  /** Se llama al terminar el último paso o al salir. */
  onCerrar: () => void;
  /** Se llama cuando no hay cámara o el usuario no da permiso, para caer a la subida normal. */
  onSinCamara?: (motivo: string) => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const muestra = useRef<HTMLCanvasElement | null>(null);
  const previa = useRef<Uint8ClampedArray | null>(null);
  const quietas = useRef(0);
  const disparando = useRef(false);

  const [fase, setFase] = useState<Fase>("iniciando");
  const [indice, setIndice] = useState(0);
  const [cuenta, setCuenta] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tomada, setTomada] = useState<{ archivo: File; vista: string } | null>(null);

  const paso = pasos[indice];

  const soltarCamara = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  // Abre la cámara una vez, al montar.
  useEffect(() => {
    let vivo = true;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setFase("sin-camara");
        setError("Este navegador no permite usar la cámara dentro de la página.");
        onSinCamara?.("sin-soporte");
        return;
      }
      try {
        const m = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        if (!vivo) { m.getTracks().forEach((t) => t.stop()); return; }
        stream.current = m;
        if (video.current) { video.current.srcObject = m; await video.current.play().catch(() => {}); }
        setFase("camara");
      } catch (e) {
        if (!vivo) return;
        const msg = mensajeCamara(e);
        setFase("sin-camara");
        setError(msg);
        onSinCamara?.(msg);
      }
    })();
    return () => { vivo = false; soltarCamara(); };
  }, [onSinCamara, soltarCamara]);

  const capturar = useCallback(async () => {
    const v = video.current;
    if (!v || !v.videoWidth || disparando.current) return;
    disparando.current = true;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.92));
    disparando.current = false;
    if (!blob) { setError("No pudimos guardar la toma. Vuelve a intentarlo."); return; }
    const clave = pasos[indice]?.clave ?? "foto";
    const archivo = new File([blob], `${clave}.jpg`, { type: "image/jpeg" });
    setTomada({ archivo, vista: URL.createObjectURL(blob) });
    setCuenta(0);
    quietas.current = 0;
    previa.current = null;
    setFase("revision");
  }, [indice, pasos]);

  // Mide el movimiento entre cuadros mientras la cámara está en vista.
  useEffect(() => {
    if (fase !== "camara") return;
    if (!muestra.current) {
      muestra.current = document.createElement("canvas");
      muestra.current.width = ANCHO_MUESTRA;
      muestra.current.height = ALTO_MUESTRA;
    }
    const ctx = muestra.current.getContext("2d", { willReadFrequently: true })!;
    const t = setInterval(() => {
      const v = video.current;
      if (!v || !v.videoWidth) return;
      ctx.drawImage(v, 0, 0, ANCHO_MUESTRA, ALTO_MUESTRA);
      const actual = ctx.getImageData(0, 0, ANCHO_MUESTRA, ALTO_MUESTRA).data;
      const anterior = previa.current;
      previa.current = new Uint8ClampedArray(actual);
      if (!anterior) return;
      let suma = 0;
      for (let i = 0; i < actual.length; i += 4) suma += Math.abs(actual[i] - anterior[i]);
      const media = suma / (actual.length / 4);
      quietas.current = media < UMBRAL_MOVIMIENTO ? quietas.current + 1 : 0;
      setCuenta(Math.max(0, Math.ceil((MUESTRAS_QUIETO - quietas.current) / 2)));
      if (quietas.current >= MUESTRAS_QUIETO) { quietas.current = 0; void capturar(); }
    }, 200);
    return () => clearInterval(t);
  }, [fase, capturar]);

  useEffect(() => () => { if (tomada) URL.revokeObjectURL(tomada.vista); }, [tomada]);

  function repetir() {
    if (tomada) URL.revokeObjectURL(tomada.vista);
    setTomada(null);
    setError(null);
    previa.current = null;
    quietas.current = 0;
    setFase("camara");
  }

  async function usar() {
    if (!tomada || !paso) return;
    setFase("guardando");
    setError(null);
    try {
      await onToma(paso.clave, tomada.archivo);
      URL.revokeObjectURL(tomada.vista);
      setTomada(null);
      if (indice + 1 >= pasos.length) { soltarCamara(); onCerrar(); return; }
      setIndice(indice + 1);
      previa.current = null;
      quietas.current = 0;
      setFase("camara");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No pudimos guardar la foto.");
      setFase("revision");
    }
  }

  function salir() {
    soltarCamara();
    onCerrar();
  }

  if (fase === "sin-camara") {
    return (
      <div className={s.capa} role="dialog" aria-modal="true" aria-label={titulo}>
        <div className={s.aviso}>
          <h2>No pudimos usar la cámara</h2>
          <p>{error}</p>
          <p className={s.pie}>Puedes tomar las fotos con tu cámara y subirlas, como siempre.</p>
          <button className={s.principal} type="button" onClick={salir}>Subir fotos</button>
        </div>
      </div>
    );
  }

  return (
    <div className={s.capa} role="dialog" aria-modal="true" aria-label={titulo}>
      <div className={s.cabecera}>
        <span className={s.paso}>Toma {indice + 1} de {pasos.length}</span>
        <button className={s.cerrar} type="button" onClick={salir} aria-label="Salir del escaneo">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>

      <div className={s.progreso} aria-hidden="true">
        {pasos.map((p, i) => <span key={p.clave} className={i <= indice ? s.hecho : undefined} />)}
      </div>

      <div className={s.textos}>
        <h2>{paso?.titulo}</h2>
        <p>{paso?.ayuda}</p>
      </div>

      <div className={s.visor}>
        <video ref={video} className={s.video} playsInline muted autoPlay aria-label="Vista de la cámara" />
        {fase === "revision" && tomada && (
          // eslint-disable-next-line @next/next/no-img-element -- vista previa con object URL
          <img className={s.vista} src={tomada.vista} alt="La foto que acabas de tomar" />
        )}
        {fase !== "revision" && <div className={s.ovalo} aria-hidden="true" />}
      </div>

      {fase === "camara" && (
        <p className={s.estado}>{cuenta > 0 ? `Quieto así… ${cuenta}` : "Buscando el encuadre"}</p>
      )}
      {fase === "guardando" && <p className={s.estado}>Guardando la foto…</p>}
      {error && <p className={s.error} role="alert">{error}</p>}

      <div className={s.acciones}>
        {fase === "revision" ? (
          <>
            <button className={s.principal} type="button" onClick={usar}>Usar esta y seguir</button>
            <button className={s.secundario} type="button" onClick={repetir}>Repetir la toma</button>
          </>
        ) : (
          <>
            <button className={s.obturador} type="button" onClick={() => void capturar()} disabled={fase !== "camara"} aria-label="Tomar la foto ahora" />
            <span className={s.pie}>Dispara sola cuando deje de moverse. También puedes tocar el botón.</span>
          </>
        )}
      </div>
    </div>
  );
}
