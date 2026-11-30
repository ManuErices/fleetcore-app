/**
 * src/lib/banco/nomina.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Arma la nómina de pagos en el formato de la plantilla "Pagos Masivos" del
 * Banco de Chile (la que acepta la carga de nóminas de proveedores), y lee
 * nóminas ya subidas (de esta plantilla o de la antigua "Pago Fácil") para
 * completar el maestro de proveedores. Puro: no toca Firestore.
 *
 * Reglas de la plantilla (hoja "Nómina de pagos masivos", ver su Instructivo):
 *  A Medio de pago*: número (1, 6, 7, 8; el banco lo lee como 01, 06…), según banco y tipo de cuenta:
 *      Banco de Chile → 01 cuenta corriente · 06 cuenta de ahorro
 *      otros bancos   → 07 cuenta corriente (y vista/RUT) · 08 cuenta de ahorro
 *  B RUT beneficiario*: sin puntos, sin guion y SIN dígito verificador
 *  C Dígito verificador*
 *  D Nombre beneficiario*: solo letras y números, máx. 60
 *  E Código banco*: 3 dígitos, de la lista del banco
 *  F Número cuenta*: máx. 20, letras y números
 *  G Monto pago*: solo la cifra
 *  H Descripción pago: solo letras y números, máx. 119
 *  I Mail de destino para aviso · J Mensaje: máx. 256
 * La versión anterior generaba la plantilla "Pago Fácil" (RUT con guion en
 * la columna A…) y el banco la rechazaba fila por fila.
 *  · Nombre de archivo solo con letras, números y espacios.
 * Y la práctica de MPF: los pagos de más de $5.000.000 van partidos en líneas
 * de $5.000.000 (así aparecen en las nóminas y en la cartola).
 */
import * as XLSX from "xlsx";
import { rutValido } from "./cartolas.js";

export const MAXIMO_POR_LINEA = 5_000_000;

export const ENCABEZADOS = [
  "MEDIO DE PAGO*", "RUT BENEFICIARIO*", "DÍGITO VERIFICADOR RUT BENEFICIARIO*", "NOMBRE BENEFICIARIO*",
  "CÓDIGO BANCO*", "NÚMERO CUENTA*", "MONTO PAGO*", "DESCRIPCIÓN PAGO", "MAIL DE DESTINO PARA AVISO", "MENSAJE",
];
export const HOJA_NOMINA = "Nómina de pagos masivos";

/** Bancos que admite la plantilla Pagos Masivos (hoja "Codigos Banco y Medios de Pago"). */
export const CODIGOS_PAGO_MASIVO = new Set([
  "001", "028", "055", "012", "017", "051", "009", "057", "053", "037", "049", "504", "016",
  "672", "741", "031", "039", "027", "697", "875", "729", "014", "732", "041", "730",
]);

/** Medio de pago (número) según banco y tipo de cuenta (CTD/AHB/JUV). */
export function medioPagoDe(codBanco, tipoCuenta) {
  if (codBanco === "001") return tipoCuenta === "AHB" ? 6 : 1;
  return tipoCuenta === "AHB" ? 8 : 7;
}

// Plantilla antigua "Pago Fácil": solo para leer nóminas ya subidas
export const ENCABEZADOS_PAGO_FACIL = [
  "Rut Beneficiario *", "Nombre Beneficiario*", "Cuenta beneficiario*", "Cod Banco *", "Monto*",
  "Tipo de Cuenta*", "Identificador ", "Descripcion del Pago", "Mail destinatario",
  "Campo Libre 1  (Glosa 1)", "Campo Libre 2 (Glosa 2)",
];

// ─── Bancos ───────────────────────────────────────────────────────────────────
// codigo: el de la plantilla. maestro: el nombre que usa el maestro de
// proveedores (src/lib/proveedores.js, BANCOS). patron: cómo reconocerlo en
// textos libres (certificados, fichas antiguas).
export const BANCOS_NOMINA = [
  { codigo: "001", nombre: "Banco de Chile",           maestro: "Banco de Chile",      patron: /banco de chile|^chile$|edwards|citi/ },
  { codigo: "009", nombre: "Banco Internacional",      maestro: "Banco Internacional", patron: /internacional/ },
  { codigo: "012", nombre: "Banco Estado",             maestro: "BancoEstado",         patron: /estado/ },
  { codigo: "014", nombre: "ScotiaBank",               maestro: "Scotiabank",          patron: /scotia/ },
  { codigo: "016", nombre: "Banco de Credito e Inversiones", maestro: "BCI",           patron: /\bbci\b|credito e inversiones|mach/ },
  { codigo: "028", nombre: "Banco Bice",               maestro: "Banco BICE",          patron: /bice/ },
  { codigo: "031", nombre: "HSBC",                     maestro: "",                    patron: /hsbc/ },
  { codigo: "037", nombre: "Banco Santander",          maestro: "Banco Santander",     patron: /santander/ },
  { codigo: "039", nombre: "Banco Itau",               maestro: "Itaú",                patron: /itau|corpbanca/ },
  { codigo: "041", nombre: "JP Morgan Chase Bank N.A.", maestro: "",                   patron: /morgan/ },
  { codigo: "049", nombre: "Banco Security",           maestro: "Banco Security",      patron: /security/ },
  { codigo: "051", nombre: "Banco Falabella",          maestro: "Banco Falabella",     patron: /falabella/ },
  { codigo: "053", nombre: "Banco Ripley",             maestro: "Banco Ripley",        patron: /ripley/ },
  { codigo: "055", nombre: "Banco Consorcio",          maestro: "Banco Consorcio",     patron: /consorcio/ },
  { codigo: "059", nombre: "Banco BTG Pactual",        maestro: "",                    patron: /btg/ },
  { codigo: "062", nombre: "Tanner",                   maestro: "",                    patron: /tanner/ },
  { codigo: "672", nombre: "Coopeuch",                 maestro: "Coopeuch",            patron: /coopeuch/ },
  { codigo: "697", nombre: "Inversiones La Polar",     maestro: "",                    patron: /polar/ },
  { codigo: "729", nombre: "Prepago los heroes",       maestro: "",                    patron: /heroes/ },
  { codigo: "730", nombre: "Tenpo Prepago",            maestro: "Tenpo",               patron: /tenpo/ },
  { codigo: "732", nombre: "Caja Los Andes",           maestro: "",                    patron: /los andes/ },
  { codigo: "738", nombre: "Global66",                 maestro: "",                    patron: /global ?66/ },
  { codigo: "741", nombre: "CopecPay",                 maestro: "",                    patron: /copec ?pay/ },
  { codigo: "743", nombre: "Prex",                     maestro: "",                    patron: /prex/ },
  { codigo: "746", nombre: "Fintual",                  maestro: "",                    patron: /fintual/ },
  { codigo: "747", nombre: "Metromuv",                 maestro: "",                    patron: /metromuv/ },
  { codigo: "875", nombre: "Mercado Pago",             maestro: "Mercado Pago",        patron: /mercado ?pago/ },
  { codigo: "017", nombre: "Banco do Brasil",          maestro: "",                    patron: /brasil/ },
  { codigo: "057", nombre: "Banco Paris",              maestro: "",                    patron: /\bparis\b/ },
  { codigo: "504", nombre: "BBVA",                     maestro: "",                    patron: /bbva|bilbao/ },
  { codigo: "027", nombre: "Itau Corpbanca",           maestro: "",                    patron: /^itau corpbanca$/ },
];

const sinTildes = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const plano = (s) => sinTildes(s).toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

/** Banco desde un nombre libre ("BCI MACHBANK", "Banco Santander") o un código ("37", "037"). */
export function bancoDe(texto) {
  const t = String(texto ?? "").trim();
  if (/^\d{1,3}$/.test(t)) return BANCOS_NOMINA.find(b => b.codigo === t.padStart(3, "0")) || null;
  const p = plano(t);
  if (!p) return null;
  return BANCOS_NOMINA.find(b => b.patron.test(p)) || null;
}

// ─── Tipos de cuenta ──────────────────────────────────────────────────────────
/** Código del banco (CTD/AHB/JUV) desde el tipo del maestro o un texto libre. */
export function tipoCuentaDe(texto) {
  const p = plano(texto);
  if (["ctd", "ahb", "juv"].includes(p)) return p.toUpperCase();
  if (/ahorro/.test(p)) return "AHB";
  if (/vista|rut|chequera|prepago|juv/.test(p)) return "JUV";
  if (/corriente|cte/.test(p)) return "CTD";
  return "";
}
/** Del código del banco al nombre que usa el maestro. */
export const tipoMaestroDe = (codigo) => ({ CTD: "Cuenta corriente", AHB: "Cuenta de ahorro", JUV: "Cuenta vista" }[codigo] || "");

// ─── Limpieza de campos ───────────────────────────────────────────────────────
/** Texto para la plantilla: sin tildes ni caracteres especiales, recortado. */
export function limpiar(texto, maximo) {
  const t = sinTildes(texto).replace(/[ñÑ]/g, m => (m === "ñ" ? "n" : "N"))
    .replace(/[^A-Za-z0-9 .,\-]/g, " ").replace(/\s+/g, " ").trim();
  return maximo ? t.slice(0, maximo).trim() : t;
}
/** Solo letras, números y espacios (la descripción del pago no admite más). */
export function soloAlfanumerico(texto, maximo) {
  const t = sinTildes(texto).replace(/[ñÑ]/g, m => (m === "ñ" ? "n" : "N"))
    .replace(/[^A-Za-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return maximo ? t.slice(0, maximo).trim() : t;
}
/** { cuerpo, dv } de un RUT: sin puntos ni guion, K mayúscula. */
export function partesRut(rut) {
  const s = String(rut ?? "").replace(/[^0-9kK]/g, "").toUpperCase();
  return s.length >= 2 ? { cuerpo: s.slice(0, -1).replace(/^0+/, ""), dv: s.slice(-1) } : { cuerpo: "", dv: "" };
}
/** RUT con guion (formato interno y de la plantilla antigua), K mayúscula. */
export function rutNomina(rut) {
  const s = String(rut ?? "").replace(/[^0-9kK]/g, "").toUpperCase();
  return s.length >= 2 ? `${s.slice(0, -1)}-${s.slice(-1)}` : "";
}
const soloDigitos = (s) => String(s ?? "").replace(/\D/g, "");
const emailOk = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s ?? "").trim());

/** Parte un monto en líneas de a lo más `maximo`. */
export function dividirMonto(monto, maximo = MAXIMO_POR_LINEA) {
  const m = Math.round(monto);
  if (!(m > 0)) return [];
  if (!maximo || m <= maximo) return [m];
  const partes = Array(Math.floor(m / maximo)).fill(maximo);
  if (m % maximo) partes.push(m % maximo);
  return partes;
}

// ─── Armar la nómina ──────────────────────────────────────────────────────────
/**
 * Datos de pago desde una ficha del maestro. Devuelve el beneficiario listo
 * para la plantilla y la lista de lo que falta para poder pagarle.
 */
export function beneficiarioDesdeFicha(ficha) {
  const t = ficha?.transferencia || {};
  const banco = bancoDe(t.banco);
  const b = {
    rut: rutNomina(t.rutTitular || ficha?.rut),
    nombre: limpiar(t.titular || ficha?.razonSocial, 50),
    cuenta: soloDigitos(t.numeroCuenta),
    codBanco: banco?.codigo || "",
    banco: banco?.nombre || t.banco || "",
    tipoCuenta: tipoCuentaDe(t.tipoCuenta),
    mail: emailOk(t.emailComprobante) ? t.emailComprobante.trim() : (emailOk(ficha?.contacto?.email) ? ficha.contacto.email.trim() : ""),
  };
  const faltan = [];
  if (!ficha) faltan.push("ficha del proveedor");
  else if (ficha.medioPago && ficha.medioPago !== "transferencia") {
    // Se paga por otro medio: no va a la nómina, y no falta nada más que decir.
    faltan.push(ficha.medioPago === "web" ? "se paga por portal web" : "se paga con cargo automático");
  } else {
    if (!b.rut || !rutValido(b.rut)) faltan.push("RUT válido");
    if (!b.cuenta) faltan.push("número de cuenta");
    if (!b.codBanco) faltan.push("banco");
    if (!b.tipoCuenta) faltan.push("tipo de cuenta");
  }
  return { beneficiario: b, faltan, listo: faltan.length === 0 };
}

/**
 * pagos: [{ beneficiario, monto, descripcion, glosa1, glosa2, identificador }]
 * Devuelve las líneas de la plantilla (montos ya partidos), el total y los
 * errores por pago. Un pago con errores no genera líneas.
 */
export function armarNomina(pagos, { maximoPorLinea = MAXIMO_POR_LINEA } = {}) {
  const lineas = [], errores = [];
  pagos.forEach((p, i) => {
    const b = p.beneficiario || {};
    const e = [];
    const cuenta = String(b.cuenta || "").replace(/[^A-Za-z0-9]/g, "");
    if (!b.rut || !rutValido(b.rut)) e.push("RUT inválido");
    if (!b.nombre) e.push("falta el nombre");
    if (!cuenta || cuenta.length > 20) e.push("número de cuenta inválido");
    if (!/^\d{3}$/.test(b.codBanco || "")) e.push("banco sin código");
    else if (!CODIGOS_PAGO_MASIVO.has(b.codBanco)) e.push("banco no admitido en la nómina del Banco de Chile");
    if (!["CTD", "AHB", "JUV"].includes(b.tipoCuenta)) e.push("tipo de cuenta");
    if (!(Math.round(p.monto) > 0)) e.push("monto");
    const tope = b.codBanco === "001" ? 99_999_999_999 : 9_999_999_999;
    if (Math.round(p.monto) > tope) e.push("monto sobre el máximo del banco");
    if (e.length) { errores.push({ indice: i, pago: p, errores: e }); return; }
    const { cuerpo, dv } = partesRut(b.rut);
    // La glosa libre va en Mensaje; la descripción solo admite letras y números
    const mensaje = limpiar([p.identificador, p.glosa1, p.glosa2].filter(Boolean).join(" "), 256);
    for (const parte of dividirMonto(p.monto, maximoPorLinea)) {
      lineas.push([
        // Nombre: el banco solo acepta letras, números y espacios (sin "S.A.", guiones…)
        medioPagoDe(b.codBanco, b.tipoCuenta), cuerpo, dv, soloAlfanumerico(b.nombre, 60), b.codBanco, cuenta,
        parte, soloAlfanumerico(p.descripcion || "", 119), (b.mail || "").slice(0, 100), mensaje,
      ]);
    }
  });
  return { lineas, errores, total: lineas.reduce((s, l) => s + l[6], 0) };
}

/**
 * El Excel de la nómina, listo para subir al banco (ArrayBuffer). Igual que
 * la plantilla: medio de pago como número (General); el resto como texto
 * (así Excel no borra los ceros del código de banco ni de la cuenta).
 */
export function archivoNomina(lineas) {
  const ws = XLSX.utils.aoa_to_sheet([ENCABEZADOS, ...lineas.map(l => l.map((v, c) => (c === 0 ? v : String(v ?? ""))))]);
  for (let r = 1; r <= lineas.length; r++) {
    for (let c = 0; c < ENCABEZADOS.length; c++) {
      const ref = XLSX.utils.encode_cell({ r, c });
      if (!ws[ref]) continue;
      // Medio de pago: número simple con formato General, exactamente como en
      // la plantilla del banco. Con formato "00" el archivo llevaba un código de
      // formato no estándar y el banco rechazaba la columna A.
      if (c === 0) { ws[ref].t = "n"; ws[ref].v = Number(ws[ref].v); delete ws[ref].z; }
      else { ws[ref].t = "s"; ws[ref].z = "@"; }
    }
  }
  ws["!cols"] = [18, 22, 20, 42, 16, 29, 25, 23, 23, 34].map(w => ({ wch: w }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, HOJA_NOMINA);
  return XLSX.write(wb, { bookType: "xlsx", type: "array" });
}

/** Nombre de archivo permitido por el banco: letras, números y espacios. */
export function nombreArchivoNomina(empresa, fecha = new Date()) {
  const f = `${fecha.getFullYear()} ${String(fecha.getMonth() + 1).padStart(2, "0")} ${String(fecha.getDate()).padStart(2, "0")}`;
  const e = limpiar(empresa || "", 30).replace(/[^A-Za-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
  return `Nomina ${e ? e + " " : ""}${f}.xlsx`;
}

// ─── Leer nóminas ya subidas (para completar el maestro) ─────────────────────
/**
 * Lee un Excel con el formato de la plantilla (por ejemplo, una nómina ya
 * subida) y devuelve un beneficiario por RUT y cuenta.
 */
export function leerNominaAnterior(arrayBuffer) {
  const libro = XLSX.read(arrayBuffer, { type: "array" });
  const nombreHoja = libro.SheetNames.find(n => plano(n).includes("nomina")) || libro.SheetNames[0];
  const filas = XLSX.utils.sheet_to_json(libro.Sheets[nombreHoja], { header: 1, raw: false, defval: "" });
  const iEnc = filas.findIndex(f => f.some(c => /rut beneficiario/i.test(String(c))));
  if (iEnc < 0) throw new Error("No parece una nómina del Banco de Chile: falta la columna «Rut Beneficiario».");
  const enc = filas[iEnc].map(c => plano(c));
  const col = (re) => enc.findIndex(c => re.test(c));
  // Plantilla Pagos Masivos (DV aparte, medio de pago) o la antigua Pago Fácil
  const masivos = col(/^digito verificador/) >= 0;
  const c = masivos
    ? { rut: col(/^rut beneficiario/), dv: col(/^digito verificador/), nombre: col(/^nombre/), cuenta: col(/^numero cuenta/),
        banco: col(/^codigo banco/), medio: col(/^medio de pago/), mail: col(/mail/) }
    : { rut: col(/^rut/), nombre: col(/^nombre/), cuenta: col(/^cuenta/), banco: col(/cod banco/), tipo: col(/tipo de cuenta/), mail: col(/mail/) };
  const vistos = new Map();
  for (const f of filas.slice(iEnc + 1)) {
    const rut = rutNomina(masivos ? `${f[c.rut]}${f[c.dv]}` : f[c.rut]);
    if (!rut || !rutValido(rut)) continue;
    const banco = bancoDe(f[c.banco]);
    const medio = masivos ? Number(String(f[c.medio]).replace(/\D/g, "")) : 0;
    const b = {
      rut, nombre: String(f[c.nombre] || "").trim(), cuenta: soloDigitos(f[c.cuenta]),
      codBanco: banco?.codigo || "", banco: banco?.maestro || banco?.nombre || "",
      tipoCuenta: masivos ? ([6, 8].includes(medio) ? "AHB" : [1, 7].includes(medio) ? "CTD" : "") : tipoCuentaDe(f[c.tipo]),
      mail: emailOk(f[c.mail]) ? String(f[c.mail]).trim() : "",
    };
    vistos.set(`${rut}|${b.cuenta}`, b);
  }
  return [...vistos.values()];
}

/** Beneficiarios desde un certificado de pago leído con certificados.js. */
export function beneficiariosDeCertificado(certificado) {
  const vistos = new Map();
  for (const p of certificado.pagos || []) {
    const rut = rutNomina(p.rut);
    if (!rut || !rutValido(rut)) continue;
    const banco = bancoDe(p.banco);
    vistos.set(`${rut}|${soloDigitos(p.cuenta)}`, {
      rut, nombre: p.nombre, cuenta: soloDigitos(p.cuenta),
      codBanco: banco?.codigo || "", banco: banco?.maestro || banco?.nombre || "",
      tipoCuenta: tipoCuentaDe(p.medio), mail: "",
    });
  }
  return [...vistos.values()];
}
