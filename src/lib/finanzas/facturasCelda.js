/**
 * src/lib/finanzas/facturasCelda.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Varias facturas de un mismo proveedor en la misma semana.
 *
 * La celda del flujo sigue siendo UN monto por cuenta y semana
 * (flujo_pagos/{cuentaId}-{lunes}.valor): con eso trabajan la proyección,
 * "La semana", las propuestas, el asistente y el cruce con el banco. El
 * desglose va en el mismo documento, en `facturas: [{ monto, documento }]`,
 * y solo lo usa la planilla para mostrar cada factura en su renglón.
 *
 * Reglas:
 *  · `valor` es siempre la suma de las facturas (con signo del flujo).
 *  · Quien escribe flujo_pagos sin `facturas` (setDoc sin merge: celda a mano,
 *    arrastre, propuesta aprobada, asistente) borra el desglose. Por si acaso,
 *    un desglose que no suma lo mismo que `valor` se ignora.
 *  · Se guarda desglose con 2 o más facturas, o con 1 si trae N° de documento.
 */

const enPesos = (v) => {
  if (typeof v === "number") return Math.round(Math.abs(v));
  const n = String(v ?? "").replace(/\D/g, "");
  return n ? parseInt(n, 10) : 0;
};

/** Limpia las líneas: montos en pesos positivos, documento recortado, sin vacías. */
export function limpiarFacturas(lineas = []) {
  return (lineas || [])
    .map(l => ({ monto: enPesos(l?.monto), documento: String(l?.documento ?? "").trim().slice(0, 40) }))
    .filter(l => l.monto > 0);
}

export const sumaFacturas = (lineas = []) => (lineas || []).reduce((s, l) => s + (Number(l?.monto) || 0), 0);

/** ¿Vale la pena guardar el desglose? */
export const conservarDesglose = (lineas) => lineas.length >= 2 || (lineas.length === 1 && !!lineas[0].documento);

/**
 * Desglose que se puede mostrar para una celda, o null. `valor` viene con el
 * signo del flujo (egresos negativos); las facturas, en positivo.
 */
export function desgloseDe(valor, facturas) {
  if (!Array.isArray(facturas) || !facturas.length || !valor) return null;
  const limpias = limpiarFacturas(facturas);
  if (!limpias.length || Math.abs(sumaFacturas(limpias) - Math.abs(valor)) >= 1) return null;
  return limpias;
}

/**
 * Lo que se escribe en flujo_pagos al guardar un desglose.
 * `esEgreso`: el valor se guarda negativo.
 */
export function documentoCelda(lineas, esEgreso) {
  const limpias = limpiarFacturas(lineas);
  const total = sumaFacturas(limpias);
  const valor = esEgreso && total ? -total : total;
  return conservarDesglose(limpias) ? { valor, facturas: limpias } : { valor };
}
