/**
 * balance8PDF.js — Dibujo del Balance de 8 columnas (A4 horizontal).
 * Las filas se dibujan y paginan a mano: así ningún título de sección queda
 * solo al pie de la hoja y los totales van siempre juntos con las firmas.
 */
import { armarBalance8, COLUMNAS_B8 } from "../../lib/contabilidad/balance8.js";

const TINTA  = [26, 28, 44];
const GRIS   = [92, 96, 112];
const LINEA  = [217, 219, 227];
const MARCA  = [61, 48, 123];
const FONDO  = [240, 239, 247];
const ROJO   = [176, 32, 32];

const M = 12;                 // margen
const FILA = 4.7;               // alto de fila
const ANCHO_CODIGO = 20;
const ANCHO_MONTO = 24.4;
const CABEZA_TABLA = 11.5;
const PIE = 12;
const ALTO_FIRMAS = 24;
const RAZON = 1.15;           // interlineado al centrar texto en la fila

const GRUPOS = ["Sumas", "Saldos", "Inventario", "Resultados"];
const TITULOS = ["Debe", "Haber", "Deudor", "Acreedor", "Activo", "Pasivo", "Pérdida", "Ganancia"];

const miles = (n) => Math.round(n).toLocaleString("es-CL").replace(/\u00a0/g, " ");

/**
 * Logo como PNG reducido, o null si no se puede leer (sin logo, o el servidor
 * no permite usarlo desde el navegador). El informe sale igual sin logo.
 */
export async function cargarLogo(url) {
  if (!url) return null;
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      const t = setTimeout(() => rej(new Error("logo: tiempo agotado")), 5000);
      i.crossOrigin = "anonymous";
      i.onload = () => { clearTimeout(t); res(i); };
      i.onerror = () => { clearTimeout(t); rej(new Error("logo")); };
      i.src = url;
    });
    const k = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement("canvas");
    cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
    const cx = cv.getContext("2d");
    cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height);
    cx.imageSmoothingQuality = "high";
    cx.drawImage(img, 0, 0, cv.width, cv.height);
    return { data: cv.toDataURL("image/png"), razon: cv.width / cv.height };
  } catch { return null; }
}

/** empresa: { nombre, rut, direccion, ciudad }; periodoTexto: "diciembre de 2026" */
export function dibujarBalance8(jsPDF, { cuentas, saldosMap, empresa, periodoTexto, emitido, logo }) {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const xMontos = W - M - ANCHO_MONTO * 8;
  const b8 = armarBalance8(cuentas, saldosMap);

  const letra = (tam, negrita, color) => {
    doc.setFont("helvetica", negrita ? "bold" : "normal"); doc.setFontSize(tam); doc.setTextColor(...color);
  };
  const linea = (y, color, grosor, x1 = M, x2 = W - M) => {
    doc.setDrawColor(...color); doc.setLineWidth(grosor); doc.line(x1, y, x2, y);
  };
  const recortar = (t, max) => {
    if (doc.getTextWidth(t) <= max) return t;
    let s = t; while (s && doc.getTextWidth(s + "…") > max) s = s.slice(0, -1);
    return s.trimEnd() + "…";
  };

  // ── Filas ──────────────────────────────────────────────────────────────────
  const filas = [];
  b8.secciones.forEach(s => {
    filas.push({ clase: "titulo", nombre: s.titulo });
    s.filas.forEach(f => filas.push({ clase: "cuenta", codigo: f.codigo, nombre: f.nombre, v: f }));
    if (s.filas.length > 1) filas.push({ clase: "subtotal", nombre: `Total ${s.titulo.toLowerCase()}`, v: s.subtotal });
  });
  const cierre = [
    { clase: "suma", nombre: "Sumas", v: b8.sumas },
    { clase: "suma", nombre: b8.resultado >= 0 ? "Utilidad" : "Pérdida", v: b8.ajuste },
    { clase: "final", nombre: b8.cuadra ? "Sumas iguales" : "Totales", v: b8.finales },
  ];

  // ── Paginación ─────────────────────────────────────────────────────────────
  const yTabla = (p) => (p === 0 ? 33 : 21);
  const caben = (p) => Math.floor((H - PIE - 2 - yTabla(p) - CABEZA_TABLA) / FILA);
  const altoCierre = cierre.length + Math.ceil((ALTO_FIRMAS + (b8.cuadra ? 0 : 6)) / FILA);
  const paginas = [];
  let resto = filas;
  while (resto.length) {
    const p = paginas.length, max = caben(p);
    // Todo lo que queda, más cierre y firmas, entra en esta hoja.
    if (resto.length + altoCierre <= max) { paginas.push(resto); resto = []; break; }
    // Si las filas caben pero el cierre no, se dejan algunas para acompañarlo.
    let n = Math.min(max, resto.length > max ? max : resto.length - 3);
    while (n > 1 && resto[n - 1].clase === "titulo") n--;                       // título sin cuentas
    if (n > 1 && resto[n]?.clase === "subtotal") n--;                           // subtotal suelto
    n = Math.max(1, n);
    paginas.push(resto.slice(0, n)); resto = resto.slice(n);
  }
  if (!paginas.length) paginas.push([]);

  // ── Piezas ─────────────────────────────────────────────────────────────────
  const encabezado = (p) => {
    if (p > 0) {
      letra(9, true, TINTA); doc.text(empresa.nombre, M, 13);
      letra(9, false, GRIS); doc.text(`Balance de ocho columnas, acumulado a ${periodoTexto}`, W - M, 13, { align: "right" });
      linea(16.5, MARCA, 0.5);
      return;
    }
    let x = M;
    if (logo) {
      const alto = Math.min(14, 40 / logo.razon), ancho = alto * logo.razon;
      doc.addImage(logo.data, "PNG", M, 10.5 + (14 - alto) / 2, ancho, alto);
      x = M + ancho + 5;
    }
    letra(14, true, TINTA); doc.text(empresa.nombre, x, 16);
    letra(8.5, false, GRIS);
    if (empresa.rut) doc.text(`RUT ${empresa.rut}`, x, 20.7);
    const dir = [empresa.direccion, empresa.ciudad].filter(Boolean).join(", ");
    if (dir) doc.text(recortar(dir, 120), x, empresa.rut ? 24.6 : 20.7);
    letra(14, true, MARCA); doc.text("Balance de ocho columnas", W - M, 16, { align: "right" });
    letra(8.5, false, GRIS);
    doc.text(`Acumulado a ${periodoTexto}`, W - M, 20.7, { align: "right" });
    doc.text("Cifras en pesos chilenos", W - M, 24.6, { align: "right" });
    linea(28.5, MARCA, 0.7);
  };

  const cabezaTabla = (y) => {
    doc.setFillColor(...MARCA); doc.rect(M, y, W - 2 * M, 6, "F");
    doc.setFillColor(...FONDO); doc.rect(M, y + 6, W - 2 * M, 5.5, "F");
    letra(8.5, true, [255, 255, 255]);
    GRUPOS.forEach((g, i) => doc.text(g, xMontos + ANCHO_MONTO * (2 * i + 1), y + 4.1, { align: "center" }));
    letra(8, true, TINTA);
    doc.text("Código", M + 1.5, y + 9.7);
    doc.text("Cuenta", M + ANCHO_CODIGO, y + 9.7);
    TITULOS.forEach((t, i) => doc.text(t, xMontos + ANCHO_MONTO * (i + 1) - 1.5, y + 9.7, { align: "right" }));
  };

  const fila = (f, y) => {
    const base = y + FILA / 2 + (8 * 0.3528 * RAZON) / 3.2;
    const final = f.clase === "final";
    const fuerte = f.clase !== "cuenta";
    if (final) { doc.setFillColor(...MARCA); doc.rect(M, y, W - 2 * M, FILA, "F"); }
    else if (f.clase === "suma") { doc.setFillColor(...FONDO); doc.rect(M, y, W - 2 * M, FILA, "F"); }
    const color = final ? [255, 255, 255] : f.clase === "titulo" ? MARCA : TINTA;
    if (f.clase === "titulo") {
      letra(8.5, true, color); doc.text(f.nombre, M + 1.5, base);
    } else {
      if (f.codigo) { letra(7.5, false, GRIS); doc.text(recortar(f.codigo, ANCHO_CODIGO - 3), M + 1.5, base); }
      letra(8, fuerte, color);
      const x = f.clase === "cuenta" || f.clase === "subtotal" ? M + ANCHO_CODIGO : M + 1.5;
      doc.text(recortar(f.nombre, xMontos - x - 2), x, base);
      COLUMNAS_B8.forEach((k, i) => {
        if (Math.round(f.v[k]) || final) doc.text(miles(f.v[k]), xMontos + ANCHO_MONTO * (i + 1) - 1.5, base, { align: "right" });
      });
    }
    if (f.clase === "subtotal") linea(y, GRIS, 0.2, xMontos);
    if (!final) linea(y + FILA, LINEA, 0.12);
  };

  const separadores = (y1, y2) => {
    doc.setDrawColor(...LINEA); doc.setLineWidth(0.25);
    for (let i = 0; i < 4; i++) doc.line(xMontos + ANCHO_MONTO * 2 * i, y1, xMontos + ANCHO_MONTO * 2 * i, y2);
  };

  // ── Dibujo ─────────────────────────────────────────────────────────────────
  paginas.forEach((lista, p) => {
    if (p > 0) doc.addPage();
    encabezado(p);
    const y0 = yTabla(p);
    cabezaTabla(y0);
    let y = y0 + CABEZA_TABLA;
    const inicio = y;
    lista.forEach(f => { fila(f, y); y += FILA; });
    separadores(inicio, y);

    if (p === paginas.length - 1) {
      linea(y, TINTA, 0.4);
      cierre.forEach(f => { fila(f, y); y += FILA; });
      if (!b8.cuadra) {
        letra(8.5, true, ROJO);
        doc.text(`El balance no cuadra: diferencia de ${miles(Math.abs(b8.diferencia))} entre debe y haber.`, M + 1.5, y + 5);
      }
      const yf = H - PIE - 9;
      ["Representante legal", "Contador"].forEach((quien, i) => {
        const cx = W / 2 + (i ? 55 : -55);
        linea(yf, TINTA, 0.25, cx - 33, cx + 33);
        letra(8.5, true, TINTA); doc.text(quien, cx, yf + 4, { align: "center" });
        letra(7.5, false, GRIS); doc.text("Nombre, RUT y firma", cx, yf + 7.4, { align: "center" });
      });
    }
    linea(H - PIE + 2, LINEA, 0.2);
    letra(7.5, false, GRIS);
    doc.text(`Emitido el ${emitido}`, M, H - PIE + 6);
    doc.text(`Página ${p + 1} de ${paginas.length}`, W - M, H - PIE + 6, { align: "right" });
  });
  return doc;
}
