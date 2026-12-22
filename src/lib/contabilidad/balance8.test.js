// Pruebas del balance de 8 columnas.
// Ejecutar: node src/lib/contabilidad/balance8.test.js
import assert from "node:assert/strict";
import { armarBalance8 } from "./balance8.js";

const cuentas = [
  { id: "cxc", codigo: "1", nombre: "CxC", tipo: "activo_corriente" },
  { id: "dep", codigo: "2", nombre: "Dep. acumulada", tipo: "activo_no_corriente" },
  { id: "rem", codigo: "3", nombre: "Remuneraciones por pagar", tipo: "pasivo_corriente" },
  { id: "ing", codigo: "4", nombre: "Ingresos", tipo: "ingreso" },
  { id: "cos", codigo: "5", nombre: "Costo", tipo: "costo" },
];
const saldos = (ing, cos) => ({
  cxc: { debe: 1000, haber: 0 }, dep: { debe: 0, haber: 100 }, rem: { debe: 50, haber: 0 },
  ing: { debe: 0, haber: ing }, cos: { debe: cos, haber: 0 },
});

// Pasivo con saldo deudor y activo con saldo acreedor entran al inventario
let b = armarBalance8(cuentas, saldos(1350, 400));
assert.equal(b.sumas.esfActivo, 1050);
assert.equal(b.sumas.esfPasivo, 100);
assert.equal(b.resultado, 950);
assert.ok(b.cuadra);
assert.equal(b.finales.esfActivo, b.finales.esfPasivo);
assert.equal(b.finales.erpLoss, b.finales.erpGain);

// Pérdida: va a Activo y a Ganancia
b = armarBalance8(cuentas, { cxc: { debe: 0, haber: 300 }, cos: { debe: 300, haber: 0 } });
assert.equal(b.resultado, -300);
assert.equal(b.ajuste.esfActivo, 300);
assert.equal(b.finales.erpLoss, b.finales.erpGain);
assert.equal(b.finales.esfActivo, b.finales.esfPasivo);

// Descuadre
b = armarBalance8(cuentas, { cxc: { debe: 10, haber: 0 } });
assert.equal(b.cuadra, false);
assert.equal(b.diferencia, 10);
console.log("balance8: todo bien");
