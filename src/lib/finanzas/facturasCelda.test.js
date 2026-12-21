import { test } from "node:test";
import assert from "node:assert/strict";
import { limpiarFacturas, desgloseDe, documentoCelda } from "./facturasCelda.js";

test("limpia montos con puntos y quita líneas vacías", () => {
  assert.deepEqual(limpiarFacturas([{ monto: "120.000", documento: " 1532 " }, { monto: "" }, { monto: 0 }]),
    [{ monto: 120000, documento: "1532" }]);
});

test("egreso con dos facturas: valor negativo y desglose guardado", () => {
  assert.deepEqual(documentoCelda([{ monto: "371.000" }, { monto: "788.000", documento: "F-22" }], true),
    { valor: -1159000, facturas: [{ monto: 371000, documento: "" }, { monto: 788000, documento: "F-22" }] });
});

test("una sola factura sin documento no guarda desglose", () => {
  assert.deepEqual(documentoCelda([{ monto: "50.000" }], true), { valor: -50000 });
});

test("una sola factura con documento sí lo guarda", () => {
  assert.deepEqual(documentoCelda([{ monto: "50.000", documento: "88" }], false), { valor: 50000, facturas: [{ monto: 50000, documento: "88" }] });
});

test("todo vacío deja la celda en 0, no -0", () => {
  assert.ok(Object.is(documentoCelda([{ monto: "" }], true).valor, 0));
});

test("un desglose que no suma el valor se ignora", () => {
  const f = [{ monto: 100 }, { monto: 200 }];
  assert.deepEqual(desgloseDe(-300, f), [{ monto: 100, documento: "" }, { monto: 200, documento: "" }]);
  assert.equal(desgloseDe(-500, f), null);
  assert.equal(desgloseDe(0, f), null);
  assert.equal(desgloseDe(-300, undefined), null);
});
