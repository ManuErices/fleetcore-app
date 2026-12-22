import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { paramsDe } from './parametros';
import { ModalCuaderno, Boton, Campo, Nota, IconoCerrar, IconoBajar, BarraProporcion } from '../finanzas/cuaderno';

// ─────────────────────────────────────────────────────────────
// CONSTANTES GLOBALES RRHH
// ─────────────────────────────────────────────────────────────
// El Ingreso Mínimo Mensual dejó de vivir acá: cambia por ley varias veces al
// año y el valor correcto depende del período que se liquida, no de la fecha en
// que se escribió la constante. La tabla de vigencias está en parametros.js.
//
// Estos dos nombres se conservan solo para no romper imports antiguos.
/** @deprecated usar paramsDe(periodo).imm */
export const IMM_2026 = paramsDe('2026-05').imm;
/** @deprecated usar paramsDe(periodo).imm */
export const IMM_2024 = paramsDe('2024-07').imm;

export const TASAS_AFP = {
  // Tasa total de cargo del trabajador = 10% obligatorio + comisión de la AFP.
  // Fuente: Superintendencia de Pensiones / Indicadores Previsionales Previred.
  // Revisar cada vez que la Superintendencia publique cambios de comisión.
  'Capital':   0.1144, // 10% + 1.44%
  'Cuprum':    0.1144, // 10% + 1.44%
  'Habitat':   0.1127, // 10% + 1.27% — Indicadores Previsionales Previred
  'Modelo':    0.1058, // 10% + 0.58%
  'PlanVital': 0.1116, // 10% + 1.16%
  'ProVida':   0.1145, // 10% + 1.45%
  'Uno':       0.1046, // 10% + 0.46% ← antes 0.0069, faltaba el 10% obligatorio
};

export const TASAS = {
  afp:         0.1057,
  salud:       0.07,
  // SIS: @deprecated — ahora es por período (parametros.js → tasaSIS), porque
  // cambia con cada licitación: 1,62% abr–jul 2026, 1,78% desde ago 2026. Se
  // deja solo como respaldo para código que todavía lo lea directo.
  sis:         0.0178,
  // AFC — Ley 19.728, tasas publicadas por la AFC:
  //   Indefinido:  trabajador 0,6% + empleador 2,4%
  //   Plazo fijo:  trabajador 0%   + empleador 3,0%
  // Antes ces_trab estaba en 0.009, que no corresponde a ninguna de las dos.
  ces_trab:    0.006,  // AFC trabajador contrato INDEFINIDO
  ces_trab_pf: 0.0,    // AFC trabajador contrato PLAZO FIJO / OBRA — no aporta
  ces_emp:     0.024,
  ces_pf_trab: 0.0,
  ces_pf_emp:  0.03,
  // Indefinido con más de 11 años en la relación laboral (Ley 19.728 art. 5):
  // el trabajador deja de cotizar y el empleador entera solo el 0,8% al Fondo
  // de Cesantía Solidario.
  ces_trab_11: 0.0,
  ces_emp_11:  0.008,
  mutual:      0.0348, // Mutual AT — tasa específica MPF Ingeniería Civil (3.48%)
};

// La UTM se reajusta todos los meses: una constante acá siempre va a estar
// vieja. Esta quedó en 64.085 (valor de 2024) mientras la de sept-2026 es
// 71.721, y con una UTM baja el sueldo equivale a más UTM de las que
// corresponde, así que el impuesto único salía sobrestimado.
/** @deprecated usar paramsDe(periodo).utm */
export const UTM_DEFAULT = paramsDe(null).utm;
export const TOPE_ANIOS_INDEMNIZACION = 11;
export const CAUSALES_CON_INDEMNIZACION = ['161'];

export const EMPRESAS = ['LifeMed','Intosim','Río Tinto','Global','Celenor','MPF Ingeniería Civil'];
// Gerencias reales de la organización — deben calzar exactamente con la columna
// "Gerencia 1" de la planilla de nómina, o los filtros y reportes por área quedan vacíos.
export const AREAS    = [
  'GERENCIA',
  'DPTO. DE OPERACIONES',
  'DPTO. MAQUINARIA',
  'DPTO. OFICINA TÉCNICA',
  'DPTO. ADMINISTRACIÓN Y RRHH',
  'DPTO. FINANZAS Y CONTABILIDAD',
  'DPTO. PREVENCIÓN DE RIESGOS Y MEDIO AMBIENTE',
];
export const AFPS     = ['Capital','Cuprum','Habitat','Modelo','PlanVital','ProVida','Uno'];
export const ISAPRES  = ['Banmédica','Colmena','Cruz Blanca','Esencial','Masvida','Nueva Masvida','Vida Tres'];
export const TIPOS_CONTRATO = ['Plazo fijo', 'Indefinido', 'Por obra o faena'];
// Ley 21.561: 44 hrs desde abril 2024, 42 desde abril 2026, 40 desde abril
// 2028. Las opciones de 44 y 45 se conservan porque hay contratos firmados con
// esas jornadas — el cálculo las topea al máximo legal del período sin
// necesidad de anexo, así que no hay que corregir contratos viejos a mano.
export const JORNADAS = ['Completa (40 hrs)','Completa (42 hrs)','Completa (44 hrs)','Completa (45 hrs)','Parcial (30 hrs)','Parcial (20 hrs)','Turno 7x7','Turno 14x14','Turno 4x3','Otro'];
export const CENTROS_COSTO = ['Obras','Administración Central','Oficina Técnica','Logística'];
export const TIPOS_PERIODO = ['mensual','quincenal','semanal','turno'];
export const MESES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];

export const CAUSALES_TERMINO = [
  { codigo:'159-1', label:'Art. 159 N°1 — Mutuo acuerdo' },
  { codigo:'159-2', label:'Art. 159 N°2 — Renuncia voluntaria' },
  { codigo:'159-3', label:'Art. 159 N°3 — Muerte del trabajador' },
  { codigo:'159-4', label:'Art. 159 N°4 — Vencimiento del plazo' },
  { codigo:'159-5', label:'Art. 159 N°5 — Conclusión de obra o faena' },
  { codigo:'159-6', label:'Art. 159 N°6 — Caso fortuito o fuerza mayor' },
  { codigo:'160-1', label:'Art. 160 N°1 — Falta de probidad' },
  { codigo:'160-3', label:'Art. 160 N°3 — Vías de hecho contra el empleador' },
  { codigo:'160-4', label:'Art. 160 N°4 — Injurias al empleador' },
  { codigo:'160-7', label:'Art. 160 N°7 — Incumplimiento grave obligaciones' },
  { codigo:'161',   label:'Art. 161 — Necesidades de la empresa' },
];

export const CAUSALES_SIN_INDEMNIZACION = ['160-1','160-3','160-4','160-7'];

export const COLORES_AREA = {
  'GERENCIA':                                     { bg:'#1F2B45', light:'#C9D6E6', text:'#1F2B45' },
  'DPTO. DE OPERACIONES':                         { bg:'#1F2B45', light:'#DCD6F0', text:'#1F2B45' },
  'DPTO. MAQUINARIA':                             { bg:'#C9665A', light:'#F7DCC4', text:'#C9665A' },
  'DPTO. OFICINA TÉCNICA':                        { bg:'#1F2B45', light:'#C9D6E6', text:'#1F2B45' },
  'DPTO. ADMINISTRACIÓN Y RRHH':                  { bg:'#A3302A', light:'#DCD6F0', text:'#A3302A' },
  'DPTO. FINANZAS Y CONTABILIDAD':                { bg:'#2F6B4F', light:'#CFE8D5', text:'#2F6B4F' },
  'DPTO. PREVENCIÓN DE RIESGOS Y MEDIO AMBIENTE': { bg:'#A3302A', light:'#F5CFCB', text:'#A3302A' },
};

// Tabla del Impuesto Único de Segunda Categoría (Art. 43 LIR), vigente desde
// 2020 por la Ley 21.210. Los dos tramos superiores estaban con la tabla
// anterior (35,5% entre 120 y 150 UTM y 40% desde 150): sobre 120 UTM
// tributables se retenía de más — unos $137.000 al mes a 200 UTM.
export const TRAMOS_IUT = [
  { desde:0,     hasta:13.5,     tasa:0,     rebaja:0     },
  { desde:13.5,  hasta:30,       tasa:0.04,  rebaja:0.54  },
  { desde:30,    hasta:50,       tasa:0.08,  rebaja:1.74  },
  { desde:50,    hasta:70,       tasa:0.135, rebaja:4.49  },
  { desde:70,    hasta:90,       tasa:0.23,  rebaja:11.14 },
  { desde:90,    hasta:120,      tasa:0.304, rebaja:17.80 },
  { desde:120,   hasta:310,      tasa:0.35,  rebaja:23.32 },
  { desde:310,   hasta:Infinity, tasa:0.40,  rebaja:38.82 },
];

export const TIPOS_ANEXO = [
  { value:'aumento_sueldo_base',    label:'Aumento de sueldo base'              },
  { value:'aumento_haberes',        label:'Aumento sueldo base + no imponibles' },
  { value:'aumento_sueldo',         label:'Aumento de sueldo (general)'         },
  { value:'cambio_cargo',           label:'Cambio de cargo'                     },
  { value:'cambio_jornada',         label:'Cambio de jornada'                   },
  { value:'cambio_lugar',           label:'Cambio de lugar de trabajo'          },
  { value:'cambio_empresa',         label:'Cambio de empresa'                   },
  { value:'prorroga',               label:'Prórroga de contrato'                },
  { value:'conversion_indefinido',  label:'Conversión a contrato indefinido'    },
  { value:'otros_bonos',            label:'Otros bonos/beneficios'              },
  { value:'otro',                   label:'Otro'                                },
];

export const ESTADOS_DIA = {
  trabajado:  { label:'Trabajado',   color:'#2F6B4F', bg:'#CFE8D5' },
  ausente:    { label:'Ausente',     color:'#A3302A', bg:'#F5CFCB' },
  feriado:    { label:'Feriado',     color:'#1F2B45', bg:'#C9D6E6' },
  vacaciones: { label:'Vacaciones',  color:'#1F2B45', bg:'#DCD6F0' },
  licencia:   { label:'Licencia',    color:'#C9665A', bg:'#F7DCC4' },
  permiso:    { label:'Permiso',     color:'#5F635B', bg:'#C9D6E6' },
};

// ── Ítems de pago personalizados ─────────────────────────────────────────────
// Clasificación de un haber/descuento con nombre libre. Es la fuente única de
// verdad: la usan el motor de cálculo, la carga masiva, el catálogo y el PDF.
// Los tres tipos son los únicos que el cálculo sabe tratar — no agregar un
// cuarto sin tocar `calcularLiquidacion`.
export const TIPOS_ITEM_PAGO = {
  imponible:   { id: 'imponible',   label: 'Haber imponible',    grupo: 'Imponible',    bg: '#DCD6F0', text: '#1F2B45' },
  noImponible: { id: 'noImponible', label: 'Haber no imponible', grupo: 'No imponible', bg: '#CFE8D5', text: '#2F6B4F' },
  descuento:   { id: 'descuento',   label: 'Descuento',          grupo: 'Descuento',    bg: '#F5CFCB', text: '#A3302A' },
};

/**
 * Normaliza el arreglo `items` de una liquidación.
 *
 * El nombre y el tipo viajan CONGELADOS dentro de la liquidación, no se leen
 * del catálogo al calcular: si mañana alguien renombra "Bono Nuevo Cobre" o lo
 * pasa de imponible a no imponible, las liquidaciones ya emitidas no cambian.
 * `itemId` queda solo para poder agrupar en reportes.
 */
export function normalizarItemsPago(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map(it => ({
      itemId:    it?.itemId || it?.id || '',
      nombre:    String(it?.nombre || '').trim() || 'Ítem sin nombre',
      tipo:      TIPOS_ITEM_PAGO[it?.tipo] ? it.tipo : 'imponible',
      monto:     Math.max(0, Math.round(Number(it?.monto) || 0)),
      prorratea: it?.prorratea === true,
    }))
    .filter(it => it.monto > 0);
}

// ── Bancos y cuentas — formato Pago Fácil del Banco de Chile ─────────────────
// Códigos tomados de la hoja "Tablas" de la plantilla oficial. El código de
// banco es obligatorio en la nómina, así que el banco del trabajador se elige
// de esta lista y no se escribe a mano: un nombre libre no se puede mapear.
export const BANCOS_CHILE = [
  { codigo: '001', nombre: 'Banco de Chile' },
  { codigo: '009', nombre: 'Banco Internacional' },
  { codigo: '012', nombre: 'Banco Estado' },
  { codigo: '014', nombre: 'ScotiaBank' },
  { codigo: '016', nombre: 'Banco de Credito e Inversiones' },
  { codigo: '028', nombre: 'Banco Bice' },
  { codigo: '031', nombre: 'HSBC' },
  { codigo: '037', nombre: 'Banco Santander' },
  { codigo: '039', nombre: 'Banco Itau' },
  { codigo: '041', nombre: 'JP Morgan Chase Bank N.A.' },
  { codigo: '049', nombre: 'Banco Security' },
  { codigo: '051', nombre: 'Banco Falabella' },
  { codigo: '053', nombre: 'Banco Ripley' },
  { codigo: '055', nombre: 'Banco Consorcio' },
  { codigo: '059', nombre: 'Banco BTG Pactual' },
  { codigo: '062', nombre: 'Tanner' },
  { codigo: '672', nombre: 'Coopeuch' },
  { codigo: '697', nombre: 'Inversiones La Polar' },
  { codigo: '729', nombre: 'Prepago los heroes' },
  { codigo: '730', nombre: 'Tenpo Prepago' },
  { codigo: '732', nombre: 'Caja Los Andes' },
  { codigo: '738', nombre: 'Global66' },
  { codigo: '741', nombre: 'CopecPay' },
  { codigo: '743', nombre: 'Prex' },
  { codigo: '746', nombre: 'Fintual' },
  { codigo: '747', nombre: 'Metromuv' },
  { codigo: '875', nombre: 'Mercado Pago' },
];

// Los tres códigos que acepta el archivo. "Cuenta RUT" no es un tipo aparte:
// es una cuenta vista de BancoEstado, y viaja como JUV.
export const TIPOS_CUENTA_BANCO = {
  'Cuenta Corriente': 'CTD',
  'Cuenta Vista':     'JUV',
  'Cuenta RUT':       'JUV',
  'Cuenta de Ahorro': 'AHB',
};

const _norm = (s) => String(s || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Reduce el nombre de una institución a su parte distintiva.
 *
 * El importador de nómina copia el texto del archivo de origen tal cual, así
 * que llegan razones sociales completas: "BANCO FALABELLA S.A.",
 * "MERCADO PAGO EMISORA S.A.". Comparar eso contra el catálogo por igualdad
 * exacta falla siempre, y la persona queda fuera del archivo de pago sin que
 * nadie entienda por qué.
 *
 * Se quita el "BANCO" inicial, la forma societaria del final y las palabras
 * que describen el giro en vez de identificar a la institución. "CHILE" NO se
 * toca: es lo único que distingue a Banco de Chile.
 */
function _clave(s) {
  let n = _norm(s);
  n = n.replace(/^BANCO(DE)?/, '');
  n = n.replace(/(SOCIEDAD)?EMISORA(DETARJETAS(DEPAGO)?)?/, '');
  n = n.replace(/(SPA|SAC|SA|NA|LTDA|LIMITADA)$/, '');
  return n;
}

/**
 * Resuelve el código de banco a partir de lo que traiga la ficha.
 * Acepta el código directo, el nombre exacto, la razón social completa, o un
 * nombre libre heredado ("BANCOESTADO", "BCI") — de ahí los alias.
 */
export function codigoBanco(valor) {
  if (!valor) return '';
  const v = String(valor).trim();
  if (/^\d{3}$/.test(v) && BANCOS_CHILE.some(b => b.codigo === v)) return v;

  const n = _norm(v);
  const exacto = BANCOS_CHILE.find(b => _norm(b.nombre) === n);
  if (exacto) return exacto.codigo;

  const ALIAS = {
    BANCOESTADO: '012', ESTADO: '012', BANCODELESTADO: '012',
    BCI: '016', CREDITOEINVERSIONES: '016',
    CHILE: '001', BANCOCHILE: '001', EDWARDS: '001', BANCOEDWARDS: '001',
    SANTANDER: '037', ITAU: '039', SCOTIABANK: '014', BICE: '028',
    SECURITY: '049', FALABELLA: '051', RIPLEY: '053', CONSORCIO: '055',
    COOPEUCH: '672', TENPO: '730', MERCADOPAGO: '875', PREX: '743',
    LOSANDES: '732', CAJALOSANDES: '732', GLOBAL66: '738', FINTUAL: '746',
  };
  if (ALIAS[n]) return ALIAS[n];

  // Razón social completa: se compara por la parte distintiva.
  const k = _clave(v);
  if (!k) return '';
  const porClave = BANCOS_CHILE.find(b => _clave(b.nombre) === k);
  if (porClave) return porClave.codigo;
  if (ALIAS[k]) return ALIAS[k];

  // Último recurso: el catálogo contenido en lo que llegó ("SCOTIABANK CHILE").
  // Se elige la coincidencia MÁS LARGA para que un nombre corto no le gane a
  // uno específico, y se exigen 4 caracteres para no enganchar por casualidad.
  const contenido = BANCOS_CHILE
    .map(b => ({ b, k: _clave(b.nombre) }))
    .filter(x => x.k.length >= 4 && k.includes(x.k))
    .sort((a, z) => z.k.length - a.k.length)[0];

  return contenido ? contenido.b.codigo : '';
}

export const nombreBanco = (codigo) =>
  BANCOS_CHILE.find(b => b.codigo === codigo)?.nombre || '';

export function codigoTipoCuenta(valor) {
  if (!valor) return '';
  const v = String(valor).trim().toUpperCase();
  if (['CTD', 'AHB', 'JUV'].includes(v)) return v;
  return TIPOS_CUENTA_BANCO[String(valor).trim()] || '';
}

// Campo de texto suelto: el mismo renglón subrayado de <Campo> del cuaderno,
// para los formularios que todavía arman su <input className={inp}>.
export const inp = 'w-full min-h-[40px] px-1 bg-transparent border-0 border-b-[1.5px] border-cuaderno-tinta/70 focus:outline-none focus:border-cuaderno-tinta text-cuaderno-tinta text-[17px] placeholder:text-cuaderno-grafito/60 disabled:opacity-60';

// ─────────────────────────────────────────────────────────────
// UTILIDADES
// ─────────────────────────────────────────────────────────────

/** Clave "YYYY-MM" para un objeto {anio, mes} */
export function mesAnioKey({ anio, mes }) {
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

/** Tasa de rotación mensual (%) */
export function calcularTasaRotacion(ingresos = 0, egresos = 0, dotacion = 1) {
  if (!dotacion) return 0;
  return Math.round(((ingresos + egresos) / 2 / dotacion) * 100 * 10) / 10;
}

/**
 * Genera array de los últimos N meses como { anio, mes, label, key }
 * ordenados de más antiguo a más reciente.
 */
export function ultimosMeses(n = 12) {
  const result = [];
  const hoy = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(hoy.getFullYear(), hoy.getMonth() - i, 1);
    const anio = String(d.getFullYear());
    const mes  = String(d.getMonth() + 1).padStart(2, '0');
    const MESES_CORTO = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
    result.push({
      anio, mes,
      label: `${MESES_CORTO[d.getMonth()]} ${anio}`,
      key:   `${anio}-${mes}`,
    });
  }
  return result;
}

/**
 * Exporta un array de filas a CSV y lo descarga.
 * @param {Array<Array>} filas  - [ [col1, col2, ...], ... ] incluyendo cabecera
 * @param {string} nombre       - nombre del archivo sin extensión
 */
export function exportarReporteCSV(filas, nombre = 'reporte') {
  const csv = filas.map(row =>
    row.map(cell => {
      const s = String(cell ?? '').replace(/"/g, '""');
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s}"` : s;
    }).join(',')
  ).join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `${nombre}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// ─────────────────────────────────────────────────────────────
// COMPONENTES UI COMPARTIDOS
// ─────────────────────────────────────────────────────────────


/**
 * Selector de trabajador con buscador, en modal.
 *
 * Reemplaza a las listas de chips que mostraban solo los primeros doce: con 60
 * personas, el que buscabas casi nunca estaba entre ellos y no había forma de
 * llegar al resto. Acá se buscan todos por nombre o RUT.
 *
 * `meta` permite que cada pantalla decida qué mostrar a la derecha de cada
 * nombre — cantidad de anexos, cotización del mes, lo que aplique — sin que
 * este componente tenga que saber de qué va la pantalla que lo usa.
 */
export function SelectorTrabajadorModal({
  isOpen, onClose, trabajadores = [], onSelect,
  titulo = 'Buscar trabajador', subtitulo, meta, vacio = 'Sin trabajadores',
}) {
  const [q, setQ] = useState('');

  useEffect(() => { if (isOpen) setQ(''); }, [isOpen]);

  const lista = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (trabajadores || [])
      .filter(x => !t || `${x.nombre} ${x.apellidoPaterno} ${x.apellidoMaterno} ${x.rut} ${x.cargo}`
        .toLowerCase().includes(t))
      .sort((a, b) => (a.apellidoPaterno || '').localeCompare(b.apellidoPaterno || ''));
  }, [trabajadores, q]);

  if (!isOpen) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={titulo} subtitle={subtitulo} maxWidth="max-w-xl">
      <div className="space-y-3">
        <Campo autoFocus aria-label="Buscar trabajador" placeholder="Nombre, RUT o cargo"
          value={q} onChange={e => setQ(e.target.value)} />

        <p className="m-0 text-[14px] text-cuaderno-grafito">
          {lista.length} de {trabajadores.length}
        </p>

        {/* Alto acotado: la lista completa haría del modal un scroll infinito y
            el buscador quedaría fuera de vista justo cuando se necesita. */}
        <div className="max-h-[52vh] overflow-y-auto border-t border-cuaderno-renglon divide-y divide-cuaderno-renglon">
          {lista.length === 0 ? (
            <p className="m-0 text-[17px] text-cuaderno-grafito text-center py-10">{vacio}</p>
          ) : lista.map(t => (
            <button key={t.id} type="button" onClick={() => { onSelect?.(t); onClose?.(); }}
              className="w-full flex items-center gap-3 px-2 py-2.5 hover:bg-cuaderno-papel text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-cuaderno-tinta/40">
              <Iniciales nombre={t.nombre} apellido={t.apellidoPaterno} />
              <div className="min-w-0 flex-1">
                <p className="m-0 text-[17px] leading-tight text-cuaderno-tinta truncate">
                  {t.nombre} {t.apellidoPaterno}
                </p>
                <p className="m-0 text-[14px] text-cuaderno-grafito truncate">{t.rut || '—'}</p>
              </div>
              {meta && <div className="flex-shrink-0">{meta(t)}</div>}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/**
 * Trazo de resaltador con un color cualquiera (hex). Para las fichas cuyo
 * color viene de datos (tipo de ítem de pago, grupo de haberes): en vez de una
 * píldora rellena, el texto queda subrayado con resaltador, como <Resaltado>.
 */
export function estiloResaltado(hex) {
  return { backgroundImage: `linear-gradient(transparent 28%, ${hex} 28%, ${hex} 72%, transparent 72%)` };
}
/** Opción de un grupo: la elegida lleva contorno de tinta y resaltador; las demás, solo texto. */
export function estiloOpcion(on, hex) {
  return on
    ? { ...estiloResaltado(hex), color: '#1F2B45', border: '1.5px solid #1F2B45' }
    : { color: '#5F635B', border: '1.5px solid transparent' };
}

/** Iniciales en un círculo a lápiz (en vez del avatar de color). */
export function Iniciales({ nombre = '', apellido = '', tamano = 'w-9 h-9 text-[15px]' }) {
  return (
    <span aria-hidden="true"
      className={`${tamano} rounded-full border-[1.5px] border-cuaderno-tinta/70 flex items-center justify-center flex-shrink-0 text-cuaderno-tinta`}>
      {(nombre?.[0] || '').toUpperCase()}{(apellido?.[0] || '').toUpperCase()}
    </span>
  );
}

/**
 * Modal de RRHH: la misma tarjeta índice de Finanzas y Contabilidad (papel
 * claro, doble línea roja bajo el título). Se conserva la firma de siempre
 * (isOpen, title, subtitle, maxWidth) para no tocar cada pantalla que lo usa.
 * No se cierra al hacer clic afuera: casi todos son formularios largos.
 */
export function Modal({ isOpen, onClose, title, subtitle, children, maxWidth = 'max-w-2xl', pie }) {
  useEffect(() => {
    if (isOpen) document.body.style.overflow = 'hidden';
    else        document.body.style.overflow = '';
    return () => { document.body.style.overflow = ''; };
  }, [isOpen]);
  if (!isOpen) return null;
  return (
    <ModalCuaderno titulo={title} subtitulo={subtitle} onClose={onClose} ancho={maxWidth} capa="z-50" pie={pie}>
      {children}
    </ModalCuaderno>
  );
}

/** Diálogo de confirmación de eliminación */
export function ConfirmDialog({ isOpen, onClose, onConfirm, nombre }) {
  if (!isOpen) return null;
  return (
    <ModalCuaderno titulo="¿Eliminar registro?" subtitulo={nombre} onClose={onClose} capa="z-[60]" ancho="max-w-sm"
      pie={
        <div className="flex gap-2">
          <Boton className="flex-1" onClick={onClose}>Cancelar</Boton>
          <Boton variante="primario" className="flex-1 !bg-cuaderno-roja !border-cuaderno-roja"
            onClick={() => { onConfirm?.(); onClose?.(); }}>
            Eliminar
          </Boton>
        </div>
      }>
      <Nota etiqueta="Ojo:">Esta acción no se puede deshacer.</Nota>
    </ModalCuaderno>
  );
}

/** Vista previa de un PDF en un iframe, con botón para guardarlo. */
export function PdfPreviewModal({ isOpen, onClose, url, filename }) {
  const iframeRef = useRef(null);

  useEffect(() => {
    if (isOpen) document.body.style.overflow = 'hidden';
    else        document.body.style.overflow = '';
    return () => { document.body.style.overflow = ''; };
  }, [isOpen]);

  if (!isOpen || !url) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-cuaderno-tinta/30 backdrop-blur-[2px] p-4">
      <div role="dialog" aria-modal="true" aria-label={filename}
        className="cuaderno bg-cuaderno-tarjeta border border-cuaderno-columna/70 rounded-md w-full max-w-4xl flex flex-col" style={{ height: '90vh' }}>
        <div className="flex items-center justify-between gap-3 px-5 py-2 border-b-[3px] border-double border-cuaderno-margen flex-shrink-0">
          <span className="text-[18px] text-cuaderno-tinta truncate">{filename}</span>
          <div className="flex items-center gap-2 flex-shrink-0">
            <Boton variante="primario" onClick={() => iframeRef.current?.contentWindow?.print()}>
              <IconoBajar tamano={14} /> Guardar PDF
            </Boton>
            <Boton variante="icono" aria-label="Cerrar" onClick={onClose}><IconoCerrar /></Boton>
          </div>
        </div>
        <iframe ref={iframeRef} src={url} className="flex-1 w-full rounded-b-md border-0 bg-white" title={filename} />
      </div>
    </div>
  );
}

// Colores de gráfico: solo tintas del cuaderno. Un color que llegue de afuera
// (los datos antiguos traen hex de la paleta violeta) se respeta si ya es del
// cuaderno; si no, se dibuja en tinta.
const TINTA = 'rgb(var(--cuaderno-tinta))';

/** Sparkline: trazo a pluma con el último punto hueco. */
export function Sparkline({ data = [], color = TINTA, height = 40, width = 120 }) {
  if (!data || data.length < 2) return <div style={{ height, width }} />;
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const range = max - min || 1;
  const pts = data.map((v, i) => [(i / (data.length - 1)) * width, height - ((v - min) / range) * height]);
  const [ux, uy] = pts.at(-1);
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible" aria-hidden="true">
      <polyline points={pts.map(p => p.join(',')).join(' ')} fill="none" stroke={color} strokeWidth={1.6}
        strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={ux} cy={uy} r={3} fill="rgb(var(--cuaderno-hoja))" stroke={color} strokeWidth={1.5} />
    </svg>
  );
}

/** Línea mini para reportes: trazo a pluma con un sombreado plano muy suave. */
export function LineaMini({ data = [], color = TINTA, height = 40 }) {
  const width = 200;
  if (!data || data.length < 2) return <div style={{ height, width }} />;
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const range = max - min || 1;
  const toX = i => (i / (data.length - 1)) * width;
  const toY = v => height - ((v - min) / range) * (height - 4) - 2;
  const pts = data.map((v, i) => `${toX(i)},${toY(v)}`).join(' ');
  const areaPath = `M0,${height} ` + data.map((v, i) => `L${toX(i)},${toY(v)}`).join(' ') + ` L${width},${height} Z`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="overflow-visible" aria-hidden="true">
      <path d={areaPath} fill="rgb(var(--cuaderno-lavanda))" fillOpacity={0.45} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.6}
        strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Anillo de proporciones con lápices pastel y contorno a pluma.
 * segments: [{ label, value, color }]
 */
export function DonutChart({ segments = [], size = 120, thickness = 22 }) {
  const total = segments.reduce((s, g) => s + (g.value || 0), 0) || 1;
  const r = (size - thickness) / 2;
  const cx = size / 2;
  const circ = 2 * Math.PI * r;
  let offset = 0;
  const arcs = segments.map((seg, i) => {
    const pct  = (seg.value || 0) / total;
    const dash = pct * circ;
    const gap  = circ - dash;
    const el = (
      <circle key={i} cx={cx} cy={cx} r={r}
        fill="none" stroke={seg.color || 'rgb(var(--cuaderno-lavanda))'} strokeWidth={thickness}
        strokeDasharray={`${dash} ${gap}`}
        strokeDashoffset={-offset}
        style={{ transform: 'rotate(-90deg)', transformOrigin: '50% 50%' }} />
    );
    offset += dash;
    return el;
  });
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle cx={cx} cy={cx} r={r} fill="none" stroke="rgb(var(--cuaderno-renglon))" strokeWidth={thickness} />
      {arcs}
      <circle cx={cx} cy={cx} r={r + thickness / 2} fill="none" stroke="rgb(var(--cuaderno-tinta))" strokeWidth={1} strokeOpacity={0.5} />
      <circle cx={cx} cy={cx} r={r - thickness / 2} fill="none" stroke="rgb(var(--cuaderno-tinta))" strokeWidth={1} strokeOpacity={0.5} />
    </svg>
  );
}

/**
 * Barra horizontal con etiqueta y valor, como un trazo de resaltador.
 * Props: label, sub, value, max, color (se ignora: va en lavanda), formatValue
 */
export function BarraH({ label, sub, value, valor, max = 1, formatValue, fmt }) {
  // Reportes la llamaba con valor/fmt y el componente esperaba value/formatValue:
  // las barras salían en cero. Acepta ambos nombres.
  value = value ?? valor ?? 0;
  formatValue = formatValue ?? fmt;
  const pct = Math.min(100, Math.round((value / (max || 1)) * 100));
  const display = formatValue ? formatValue(value) : value;
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0">
          <span className="text-[16px] text-cuaderno-tinta truncate block">{label}</span>
          {sub && <span className="text-[13px] text-cuaderno-grafito">{sub}</span>}
        </div>
        <span className="text-[16px] text-cuaderno-tinta flex-shrink-0">{display}</span>
      </div>
      <BarraProporcion pct={pct} />
    </div>
  );
}

/**
 * Cifra destacada: etiqueta en grafito y el número grande a pluma, sobre un
 * renglón. Props: label, valor, color (clase de texto), sub. `bg` se ignora:
 * en el cuaderno no hay tarjetas de color.
 */
export function KPICard({ label, valor, color = 'text-cuaderno-tinta', sub }) {
  return (
    <div className="bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-4 py-3">
      <p className="m-0 text-[15px] text-cuaderno-grafito">{label}</p>
      <p className={`m-0 text-[26px] leading-tight ${color}`}>{valor ?? '—'}</p>
      {sub && <p className="m-0 text-[13px] text-cuaderno-grafito">{sub}</p>}
    </div>
  );
}

// El plan de cuentas de remuneraciones (PLAN_CUENTAS_DEFAULT) se eliminó: no
// se guardaba ni lo usaba ningún informe. Las cuentas se configuran en
// Contabilidad → Libro Diario → Centralizar remuneraciones (config/centralizacion).


// ─── Geografía Chile ───────────────────────────────────────────────────────
export const REGIONES_COMUNAS = {
  "Arica y Parinacota": ["Arica", "Camarones", "Putre", "General Lagos"],
  "Tarapacá": ["Iquique", "Alto Hospicio", "Pozo Almonte", "Camiña", "Colchane", "Huara", "Pica"],
  "Antofagasta": ["Antofagasta", "Mejillones", "Sierra Gorda", "Taltal", "Calama", "Ollagüe", "San Pedro de Atacama", "Tocopilla", "María Elena"],
  "Atacama": ["Copiapó", "Caldera", "Tierra Amarilla", "Chañaral", "Diego de Almagro", "Vallenar", "Alto del Carmen", "Freirina", "Huasco"],
  "Coquimbo": ["La Serena", "Coquimbo", "Andacollo", "La Higuera", "Paiguano", "Vicuña", "Illapel", "Canela", "Los Vilos", "Salamanca", "Ovalle", "Combarbalá", "Monte Patria", "Punitaqui", "Río Hurtado"],
  "Valparaíso": ["Valparaíso", "Casablanca", "Concón", "Juan Fernández", "Puchuncaví", "Quintero", "Viña del Mar", "Isla de Pascua", "Los Andes", "Calle Larga", "Rinconada", "San Esteban", "La Ligua", "Cabildo", "Papudo", "Petorca", "Zapallar", "Quillota", "Calera", "Hijuelas", "La Cruz", "Nogales", "San Antonio", "Algarrobo", "Cartagena", "El Quisco", "El Tabo", "Santo Domingo", "San Felipe", "Catemu", "Llaillay", "Panquehue", "Putaendo", "Santa María", "Quilpué", "Limache", "Olmué", "Villa Alemana"],
  "Metropolitana de Santiago": ["Santiago", "Cerrillos", "Cerro Navia", "Conchalí", "El Bosque", "Estación Central", "Huechuraba", "Independencia", "La Cisterna", "La Florida", "La Granja", "La Pintana", "La Reina", "Las Condes", "Lo Barnechea", "Lo Espejo", "Lo Prado", "Macul", "Maipú", "Ñuñoa", "Pedro Aguirre Cerda", "Peñalolén", "Providencia", "Pudahuel", "Quilicura", "Quinta Normal", "Recoleta", "Renca", "San Joaquín", "San Miguel", "San Ramón", "Vitacura", "Puente Alto", "Pirque", "San José de Maipo", "Colina", "Lampa", "Tiltil", "San Bernardo", "Buin", "Calera de Tango", "Paine", "Melipilla", "Alhué", "Curacaví", "María Pinto", "San Pedro", "Talagante", "El Monte", "Isla de Maipo", "Padre Hurtado", "Peñaflor"],
  "O'Higgins": ["Rancagua", "Codegua", "Coinco", "Coltauco", "Doñihue", "Graneros", "Las Cabras", "Machalí", "Malloa", "Mostazal", "Olivar", "Peumo", "Pichidegua", "Quinta de Tilcoco", "Rengo", "Requínoa", "San Vicente", "Pichilemu", "La Estrella", "Litueche", "Marchihue", "Navidad", "Paredones", "San Fernando", "Chépica", "Chimbarongo", "Lolol", "Nancagua", "Palmilla", "Peralillo", "Placilla", "Pumanque", "Santa Cruz"],
  "Maule": ["Talca", "Constitución", "Curepto", "Empedrado", "Maule", "Pelarco", "Pencahue", "Río Claro", "San Clemente", "San Rafael", "Cauquenes", "Chanco", "Pelluhue", "Curicó", "Hualañé", "Licantén", "Molina", "Rauco", "Romeral", "Sagrada Familia", "Teno", "Vichuquén", "Linares", "Colbún", "Longaví", "Parral", "Retiro", "San Javier", "Villa Alegre", "Yerbas Buenas"],
  "Ñuble": ["Chillán", "Bulnes", "Chillán Viejo", "El Carmen", "Pemuco", "Pinto", "Quillón", "San Ignacio", "Yungay", "Coihueco", "Ñiquén", "San Carlos", "San Fabián", "San Nicolás", "Cobquecura", "Coelemu", "Ninhue", "Portezuelo", "Quirihue", "Ránquil", "Treguaco"],
  "Biobío": ["Concepción", "Coronel", "Chiguayante", "Florida", "Hualqui", "Lota", "Penco", "San Pedro de la Paz", "Santa Juana", "Talcahuano", "Tomé", "Hualpén", "Lebu", "Arauco", "Cañete", "Contulmo", "Curanilahue", "Los Álamos", "Tirúa", "Los Ángeles", "Antuco", "Cabrero", "Laja", "Mulchén", "Nacimiento", "Negrete", "Quilaco", "Quilleco", "San Rosendo", "Santa Bárbara", "Tucapel", "Yumbel", "Alto Biobío"],
  "La Araucanía": ["Temuco", "Carahue", "Cunco", "Curarrehue", "Freire", "Galvarino", "Gorbea", "Lautaro", "Loncoche", "Melipeuco", "Nueva Imperial", "Padre Las Casas", "Perquenco", "Pitrufquén", "Pucón", "Saavedra", "Teodoro Schmidt", "Toltén", "Vilcún", "Villarrica", "Cholchol", "Angol", "Collipulli", "Curacautín", "Ercilla", "Lonquimay", "Los Sauces", "Lumaco", "Purén", "Renaico", "Traiguén", "Victoria"],
  "Los Ríos": ["Valdivia", "Corral", "Futrono", "La Unión", "Lago Ranco", "Lanco", "Los Lagos", "Máfil", "Mariquina", "Paillaco", "Panguipulli", "Río Bueno"],
  "Los Lagos": ["Puerto Montt", "Calbuco", "Cochamó", "Fresia", "Frutillar", "Los Muermos", "Llanquihue", "Maullín", "Puerto Varas", "Castro", "Ancud", "Chonchi", "Curaco de Vélez", "Dalcahue", "Puqueldón", "Queilén", "Quellón", "Quémchi", "Quinchao", "Osorno", "Puerto Octay", "Purranque", "Puyehue", "Río Negro", "San Juan de la Costa", "San Pablo", "Chaitén", "Futaleufú", "Hualaihué", "Palena"],
  "Aysén": ["Coyhaique", "Lago Verde", "Aysén", "Cisnes", "Guaitecas", "Cochrane", "O'Higgins", "Tortel", "Chile Chico", "Río Ibáñez"],
  "Magallanes": ["Punta Arenas", "Laguna Blanca", "Río Verde", "San Gregorio", "Cabo de Hornos", "Antártica", "Porvenir", "Primavera", "Timaukel", "Natales", "Torres del Paine"],
};
export const REGIONES = Object.keys(REGIONES_COMUNAS);
