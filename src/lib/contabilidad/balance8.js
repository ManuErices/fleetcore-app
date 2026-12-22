/**
 * src/lib/contabilidad/balance8.js — Balance de 8 columnas (puro, sin React).
 * Lo usan la pantalla (ContabilidadEstados) y el PDF (balance8PDF), para que
 * ambos muestren siempre lo mismo.
 */
const SECCIONES = [
  { id: "activo",     titulo: "Activos",                   tipos: ["activo_corriente", "activo_no_corriente", "iva_credito", "ppm", "impuesto_diferido"] },
  { id: "pasivo",     titulo: "Pasivos",                   tipos: ["pasivo_corriente", "pasivo_no_corriente", "iva_debito"] },
  { id: "patrimonio", titulo: "Patrimonio",                tipos: ["patrimonio"] },
  { id: "ingreso",    titulo: "Ingresos",                  tipos: ["ingreso"] },
  { id: "costo",      titulo: "Costos",                    tipos: ["costo"] },
  { id: "gasto_adm",  titulo: "Gastos de administración",  tipos: ["gasto_adm"] },
  { id: "gasto_fin",  titulo: "Gastos financieros",        tipos: ["gasto_fin"] },
  { id: "otro",       titulo: "Otros resultados",          tipos: ["otro_resultado"] },
];
const TIPOS_RESULTADO = ["ingreso", "costo", "gasto_adm", "gasto_fin", "otro_resultado"];

export const COLUMNAS_B8 = ["debe", "haber", "sDeudor", "sAcreedor", "esfActivo", "esfPasivo", "erpLoss", "erpGain"];

export const sumarB8 = (filas) =>
  Object.fromEntries(COLUMNAS_B8.map(k => [k, filas.reduce((s, f) => s + f[k], 0)]));

/**
 * Una fila por cuenta activa. La cuenta se clasifica por la naturaleza de su
 * SALDO, no por su tipo: saldo deudor va a Activo, acreedor a Pasivo. Si se
 * exigiera que coincidan, un pasivo con saldo deudor (o la depreciación
 * acumulada) no entraría en ninguna columna y el balance no cerraría.
 */
export function filasBalance8(cuentas, saldosMap) {
  return cuentas.filter(c => c.activa !== false).map(c => {
    const { debe = 0, haber = 0 } = saldosMap[c.id] || {};
    const sDeudor = Math.max(0, debe - haber);
    const sAcreedor = Math.max(0, haber - debe);
    const esRes = TIPOS_RESULTADO.includes(c.tipo);
    return {
      id: c.id, codigo: c.codigo || "", nombre: c.nombre || "", tipo: c.tipo,
      debe, haber, sDeudor, sAcreedor,
      esfActivo: esRes ? 0 : sDeudor,
      esfPasivo: esRes ? 0 : sAcreedor,
      erpLoss:   esRes ? sDeudor : 0,
      erpGain:   esRes ? sAcreedor : 0,
    };
  });
}

/** Filas con movimiento por sección, sumas, resultado y sumas iguales. */
export function armarBalance8(cuentas, saldosMap) {
  const filas = filasBalance8(cuentas, saldosMap).filter(f => f.debe > 0 || f.haber > 0);
  const conocidos = SECCIONES.flatMap(s => s.tipos);
  const secciones = [
    ...SECCIONES.map(s => ({ ...s, filas: filas.filter(f => s.tipos.includes(f.tipo)) })),
    { id: "sin_clasificar", titulo: "Sin clasificar", filas: filas.filter(f => !conocidos.includes(f.tipo)) },
  ].filter(s => s.filas.length).map(s => ({ ...s, subtotal: sumarB8(s.filas) }));

  const sumas = sumarB8(filas);
  const resultado = sumas.erpGain - sumas.erpLoss;     // > 0 utilidad, < 0 pérdida
  const u = Math.max(0, resultado), p = Math.max(0, -resultado);
  const ajuste = { ...sumarB8([]), esfActivo: p, esfPasivo: u, erpLoss: u, erpGain: p };
  const finales = Object.fromEntries(COLUMNAS_B8.map(k => [k, sumas[k] + ajuste[k]]));
  const diferencia = finales.debe - finales.haber;
  return { secciones, sumas, resultado, ajuste, finales, diferencia, cuadra: Math.abs(diferencia) < 1 };
}
