import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { db, firebaseConfig } from '../../lib/firebase';
import { useEmpresa } from '../../lib/useEmpresa';
import { fetchTrabajadores } from '../../lib/trabajadores';
import { collection, getDocs, addDoc, updateDoc, deleteDoc, doc, query, orderBy, serverTimestamp, setDoc } from 'firebase/firestore';
import { getAuth, createUserWithEmailAndPassword, signOut, setPersistence, inMemoryPersistence } from 'firebase/auth';
import { initializeApp, deleteApp } from 'firebase/app';
import * as Shared from './shared';
import * as Calc from './calculo';
import * as PDFs from './pdfs';
import * as Modals from './modals';
import ImportarNominaModal from './ImportarNominaModal';
import CargaMasivaModal from './CargaMasivaModal';
import ItemsPagoModal from './ItemsPagoModal';
import { useAnticipos, anticiposDe, totalAnticipos } from './anticipos';
import { useContextoPeriodo, extrasDelPeriodo, useIndicadoresPeriodo, esBorrador, clavePeriodoLiquidacion, snapshotCentroCosto } from './periodo';
import ReliquidacionModal from './ReliquidacionModal';
import { fueReliquidada, liquidacionesVigentes, ausenciasDePeriodo } from './calculo';
import { paramsDe } from './parametros';
import { lineaDePago } from './nominaBanco';
// Se usaba sin importar: pulsar "acuse de recibo" lanzaba ReferenceError.
import { registrarAcuseRecibo } from './acuse';
import { hoyISO, desdeISO } from '../../lib/fechas';

import { Cifra, Resaltado } from '../finanzas/cuaderno';
// Días de calendario (Chile) desde hoy hasta una fecha "AAAA-MM-DD": 0 = hoy,
// negativo = ya pasó. `new Date("AAAA-MM-DD")` es medianoche UTC (21:00 del
// día anterior en Chile), y los contratos aparecían vencidos un día antes.
function diasHasta(iso) {
  const d = desdeISO(iso), h = desdeISO(hoyISO());
  return d && h ? Math.round((d - h) / 86400000) : NaN;
}
const { inp, AREAS, AFPS, ISAPRES, TIPOS_CONTRATO, JORNADAS, CENTROS_COSTO,
  CAUSALES_TERMINO, TIPOS_PERIODO, MESES, IMM_2026, TASAS, TASAS_AFP,
  COLORES_AREA, UTM_DEFAULT, TRAMOS_IUT,
  Modal, ConfirmDialog, Sparkline, DonutChart, BarraH, LineaMini, KPICard,
  mesAnioKey, calcularTasaRotacion, ultimosMeses, exportarReporteCSV, PdfPreviewModal } = Shared;
const { diasEntre, alertaVencimiento, labelPeriodo, factorPeriodo,
  calcularLiquidacion, liquidacionDe, remDe, calcularAntiguedad, calcularFiniquito,
  calcularIUT, calcularRentaTributable, calcularLiquidacionConIUT,
  horasOrdinariasSemanales, exportarAsistenciaCSV, nombreTrabajador } = Calc;
const { generarPDFLiquidacion, generarPDFResumenNomina, generarTXTPrevired,
  generarCertificadoAnual, generarPDFReporte, generarPDFAsientos,
  generarAsientos, validarRutPrevired, generarPreviredAvanzado, generarArchivoPago,
  generarPDFContrato, generarPDFFiniquito, generarPDFAnexo } = PDFs;
const { TrabajadorModal, FichaTrabajador, ContratoModal, LiquidacionModal,
  FiniquitoModal, AnexoModal, HistorialModal, AsistenciaModal } = Modals;

function DashboardSection() {
  const { empresaId, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [mesRef, setMesRef] = useState(() => {
    const h = new Date();
    return `${h.getFullYear()}-${String(h.getMonth() + 1).padStart(2, '0')}`;
  });

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [tSnap, cSnap, rSnap, fSnap] = await Promise.all([
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        getDocs(collection(db, 'empresas', empresaId, 'remuneraciones')),
        getDocs(collection(db, 'empresas', empresaId, 'finiquitos')),
      ]);
      const trabajadores = tSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      const contratos = cSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      const remuneraciones = rSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      const finiquitos = fSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      setData({ trabajadores, contratos, remuneraciones, finiquitos });
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  if (loading) return (
    <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
    </div>
  );
  if (!data) return null;

  const { trabajadores, contratos, remuneraciones, finiquitos } = data;
  const hoy = new Date();
  const fmt = n => `$${(n || 0).toLocaleString('es-CL')}`;
  const fmtK = n => n >= 1000000 ? `$${(n / 1000000).toFixed(1)}M` : n >= 1000 ? `$${(n / 1000).toFixed(0)}K` : fmt(n);

  // ── KPIs principales ──
  const activos = trabajadores.filter(t => t.estado === 'activo');
  const inactivos = trabajadores.filter(t => t.estado === 'inactivo');
  const finiquitados = trabajadores.filter(t => t.estado === 'finiquitado');

  // Nómina mes de referencia
  const [anioRef, mesNumRef] = mesRef.split('-');
  // Solo las vigentes: una liquidación reemplazada por una reliquidación ya no
  // cuenta para la masa salarial ni el costo del mes.
  const remMes = liquidacionesVigentes(remuneraciones).filter(r => r.anio === anioRef && r.mes === mesNumRef);
  const masaSalarialBruta = remMes.reduce((s, r) => {
    const c = contratos.find(c => c.id === r.contratoId);
    if (!c) return s;
    const calc = liquidacionDe(trabajadores.find(t => t.id === r.trabajadorId), c, r);
    return s + calc.imponible + calc.noImponible;
  }, 0);
  const masaSalarialLiquida = remMes.reduce((s, r) => {
    const c = contratos.find(c => c.id === r.contratoId);
    if (!c) return s;
    const calc = liquidacionDe(trabajadores.find(t => t.id === r.trabajadorId), c, r);
    return s + calc.liquido;
  }, 0);
  const costoCotizaciones = remMes.reduce((s, r) => {
    const c = contratos.find(c => c.id === r.contratoId);
    if (!c) return s;
    const calc = liquidacionDe(trabajadores.find(t => t.id === r.trabajadorId), c, r);
    return s + calc.totalDescuentos + calc.cesEmpM + calc.sisEmpM;
  }, 0);
  const costoTotalEmpresa = masaSalarialBruta + costoCotizaciones;

  // ── Peso de lo no imponible ──
  //
  // Colación, movilización y viáticos no cotizan ni tributan (Art. 41 CT), así
  // que cada peso que pasa por ahí en vez de por el sueldo imponible ahorra
  // cotizaciones del empleador y baja el impuesto del trabajador. Saber qué
  // proporción de la nómina va por ese carril es lo que permite decidir si
  // queda espacio — y la pantalla no lo mostraba en ninguna parte.
  //
  // El ahorro es una estimación deliberadamente conservadora: solo las
  // cotizaciones de cargo del empleador (cesantía + SIS + mutual) sobre el
  // monto no imponible. No incluye el menor impuesto del trabajador, que
  // depende de su tramo. Los montos tienen que ser razonables y respaldados:
  // el SII los recalifica como renta si no lo son.
  const totalNoImponible = remMes.reduce((s, r) => {
    const c = contratos.find(x => x.id === r.contratoId);
    if (!c) return s;
    const calc = liquidacionDe(trabajadores.find(t => t.id === r.trabajadorId), c, r);
    return s + (calc.noImponible || 0);
  }, 0);

  const ahorroEstimado = remMes.reduce((s, r) => {
    const c = contratos.find(x => x.id === r.contratoId);
    if (!c) return s;
    const calc = liquidacionDe(trabajadores.find(t => t.id === r.trabajadorId), c, r);
    const base = calc.noImponible || 0;
    if (!base || !calc.imponible) return s;
    // Tasa efectiva de cargo empleador sobre la base imponible de esa persona
    const tasaEmpleador = ((calc.cesEmpM || 0) + (calc.sisEmpM || 0) + (calc.mutualM || 0)) / calc.imponible;
    return s + Math.round(base * tasaEmpleador);
  }, 0);

  const pctNoImponible = masaSalarialBruta
    ? Math.round((totalNoImponible / masaSalarialBruta) * 100) : 0;

  // ── Alertas críticas ──
  const alertas = [];

  // Contratos por vencer
  const vigentes = contratos.filter(c => c.estado === 'vigente' && c.fechaFin);
  vigentes.forEach(c => {
    const diasRestantes = diasHasta(c.fechaFin);
    const t = trabajadores.find(t => t.id === c.trabajadorId);
    const nombre = t ? `${t.nombre} ${t.apellidoPaterno}` : 'Trabajador';
    if (diasRestantes < 0) {
      alertas.push({ tipo: 'rojo', icono: '', texto: `Contrato VENCIDO: ${nombre} — venció hace ${Math.abs(diasRestantes)} días`, cat: 'Contrato' });
    } else if (diasRestantes <= 15) {
      alertas.push({ tipo: 'rojo', icono: '', texto: `${nombre} — vence en ${diasRestantes} día${diasRestantes !== 1 ? 's' : ''}`, cat: 'Contrato urgente' });
    } else if (diasRestantes <= 30) {
      alertas.push({ tipo: 'naranjo', icono: '', texto: `${nombre} — vence en ${diasRestantes} días`, cat: 'Contrato 30 días' });
    } else if (diasRestantes <= 60) {
      alertas.push({ tipo: 'amarillo', icono: '', texto: `${nombre} — vence en ${diasRestantes} días`, cat: 'Contrato 60 días' });
    }
  });

  // Finiquitos sin ratificar
  const sinRatificar = finiquitos.filter(f => f.estadoFirma !== 'ratificado');
  sinRatificar.forEach(f => {
    const t = trabajadores.find(t => t.id === f.trabajadorId);
    const nombre = t ? `${t.nombre} ${t.apellidoPaterno}` : 'Trabajador';
    alertas.push({ tipo: 'naranjo', icono: '', texto: `Finiquito sin ratificar: ${nombre}`, cat: 'Finiquito' });
  });

  // Liquidaciones pendientes pago mes actual
  const liqPendientes = remMes.filter(r => r.estado === 'pendiente');
  if (liqPendientes.length > 0) {
    alertas.push({ tipo: 'amarillo', icono: '', texto: `${liqPendientes.length} liquidación${liqPendientes.length !== 1 ? 'es' : ''} pendiente${liqPendientes.length !== 1 ? 's' : ''} de pago en ${MESES[parseInt(mesNumRef) - 1]} ${anioRef}`, cat: 'Remuneración' });
  }

  // Cumpleaños esta semana
  const inicioSemana = new Date(hoy); inicioSemana.setDate(hoy.getDate() - hoy.getDay());
  const finSemana = new Date(inicioSemana); finSemana.setDate(inicioSemana.getDate() + 6);
  activos.forEach(t => {
    if (!t.fechaNacimiento) return;
    const fn = desdeISO(t.fechaNacimiento);
    if (!fn) return;
    const esté = new Date(hoy.getFullYear(), fn.getMonth(), fn.getDate());
    if (esté >= inicioSemana && esté <= finSemana) {
      alertas.push({ tipo: 'verde', icono: '', texto: `Cumpleaños: ${t.nombre} ${t.apellidoPaterno} — ${esté.toLocaleDateString('es-CL')}`, cat: 'Evento' });
    }
  });

  // Aniversarios laborales este mes
  activos.forEach(t => {
    const c = contratos.find(c => c.trabajadorId === t.id && c.estado === 'vigente');
    if (!c?.fechaInicio) return;
    const fi = desdeISO(c.fechaInicio);
    if (!fi) return;
    if (fi.getMonth() === hoy.getMonth() && fi.getFullYear() < hoy.getFullYear()) {
      const anios = hoy.getFullYear() - fi.getFullYear();
      alertas.push({ tipo: 'verde', icono: '', texto: `Aniversario: ${t.nombre} ${t.apellidoPaterno} — ${anios} año${anios !== 1 ? 's' : ''} este mes`, cat: 'Evento' });
    }
  });

  // Ordenar: rojos primero
  const prioAlerta = { rojo: 0, naranjo: 1, amarillo: 2, verde: 3 };
  alertas.sort((a, b) => prioAlerta[a.tipo] - prioAlerta[b.tipo]);

  // ── Distribución por empresa ──
  const coloresEmpresas = ['#1F2B45', '#1F2B45', '#1F2B45', '#2F6B4F', '#C9665A', '#A3302A'];
  const distEmpresa = EMPRESAS.map((emp, i) => ({
    label: emp,
    value: activos.filter(t => t.empresa === emp).length,
    color: coloresEmpresas[i % coloresEmpresas.length],
  })).filter(e => e.value > 0);

  // ── Distribución por área ──
  const distArea = AREAS.map((area, i) => ({
    label: area,
    value: activos.filter(t => t.area === area).length,
    color: coloresEmpresas[i % coloresEmpresas.length],
  })).filter(a => a.value > 0);

  // ── Evolución nómina 6 meses ──
  const evolucion = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(hoy.getFullYear(), hoy.getMonth() - (5 - i), 1);
    const anio = String(d.getFullYear());
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const rems = remuneraciones.filter(r => r.anio === anio && r.mes === mes);
    const total = rems.reduce((s, r) => {
      const c = contratos.find(c => c.id === r.contratoId);
      if (!c) return s;
      return s + (liquidacionDe(trabajadores.find(t => t.id === r.trabajadorId), c, r).liquido || 0);
    }, 0);
    return { label: MESES[d.getMonth()].slice(0, 3), value: total };
  });

  // ── Próximos vencimientos (30 días) ──
  const proximosVenc = vigentes
    .map(c => {
      const dias = diasHasta(c.fechaFin);
      const t = trabajadores.find(t => t.id === c.trabajadorId);
      return { ...c, diasRestantes: dias, _trabajador: t };
    })
    .filter(c => c.diasRestantes <= 90)
    .sort((a, b) => a.diasRestantes - b.diasRestantes)
    .slice(0, 8);

  // ── Colores de alerta ──
  const bgAlerta = { rojo: 'bg-cuaderno-rosa/60 border-cuaderno-columna', naranjo: 'bg-cuaderno-durazno/60 border-cuaderno-columna', amarillo: 'bg-cuaderno-durazno/60 border-cuaderno-columna', verde: 'bg-cuaderno-menta/60 border-cuaderno-columna' };
  const txtAlerta = { rojo: 'text-cuaderno-roja', naranjo: 'text-cuaderno-margen', amarillo: 'text-cuaderno-margen', verde: 'text-cuaderno-verde' };
  const badgeAlerta = { rojo: 'bg-cuaderno-rosa text-cuaderno-roja', naranjo: 'bg-cuaderno-durazno text-cuaderno-margen', amarillo: 'bg-cuaderno-durazno text-cuaderno-margen', verde: 'bg-cuaderno-menta text-cuaderno-verde' };

  return (
    <div className="space-y-6 pb-6">

      {/* ── Selector mes referencia ── */}
      <div className="flex items-center justify-between">
        <p className="text-[16px] text-cuaderno-grafito">Período de referencia para nómina</p>
        <input type="month" className="px-3 py-1.5 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja "
          value={mesRef} onChange={e => setMesRef(e.target.value)} />
      </div>

      {/* ── KPIs fila 1 — Dotación ── */}
      <div>
        <p className="text-[14px] text-cuaderno-grafito mb-3">Dotación</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: 'Total trabajadores', value: trabajadores.length, color: 'text-cuaderno-tinta', bg: 'bg-cuaderno-papel', dot: 'bg-cuaderno-tinta' },
            { label: 'Activos', value: activos.length, color: 'text-cuaderno-verde', bg: 'bg-cuaderno-menta/60', dot: 'bg-cuaderno-verde' },
            { label: 'Inactivos', value: inactivos.length, color: 'text-cuaderno-grafito', bg: 'bg-cuaderno-papel', dot: 'bg-cuaderno-separador' },
            { label: 'Finiquitados', value: finiquitados.length, color: 'text-cuaderno-roja', bg: 'bg-cuaderno-rosa/60', dot: 'bg-cuaderno-rosa' },
          ].map(({ label, value, color, bg, dot }) => (
            <div key={label} className={`${bg} border border-cuaderno-columna rounded-md px-5 py-4 `}>
              <div className="flex items-center gap-2 mb-1">
                <div className={`w-2 h-2 rounded-full ${dot}`} />
                <p className="text-[14px] text-cuaderno-grafito ">{label}</p>
              </div>
              <p className={`text-[32px] ${color}`}>{value}</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── KPIs fila 2 — Nómina ── */}
      <div>
        <p className="text-[14px] text-cuaderno-grafito mb-3">Nómina — {MESES[parseInt(mesNumRef) - 1]} {anioRef} <span className="normal-case ">({remMes.length} liquidaciones)</span></p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: 'Masa salarial bruta', value: masaSalarialBruta, color: 'text-cuaderno-tinta' },
            { label: 'Total cotizaciones', value: costoCotizaciones, color: 'text-cuaderno-roja' },
            { label: 'Total líquido pagado', value: masaSalarialLiquida, color: 'text-cuaderno-verde' },
            { label: 'Costo total empresa', value: costoTotalEmpresa, color: 'text-cuaderno-tinta' },
          ].map(({ label, value, color }) => (
            <div key={label} className="rounded-md px-5 py-4" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
              <p className="text-[14px] text-cuaderno-grafito ">{label}</p>
              <p className={`text-[24px] ${color} mt-1`}>{fmtK(value)}</p>
              <p className="text-[14px] text-cuaderno-grafito mt-0.5"><Cifra valor={value} escala="pesos" color="heredar" vacio="0" /></p>
            </div>
          ))}
        </div>

        {/* Peso de lo no imponible sobre la nómina del mes */}
        <div className="mt-4 rounded-md px-5 py-4" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
          <div className="flex items-baseline justify-between gap-3 flex-wrap">
            <div>
              <p className="text-[14px] text-cuaderno-grafito ">
                Haberes no imponibles (Art. 41 CT)
              </p>
              <p className="text-[24px] text-cuaderno-tinta mt-1">
                <Cifra valor={totalNoImponible} escala="pesos" color="heredar" vacio="0" /> <span className="text-[18px] text-cuaderno-grafito ">· {pctNoImponible}% de la masa</span>
              </p>
            </div>
            <div className="text-right">
              <p className="text-[14px] text-cuaderno-grafito ">Ahorro estimado en cotizaciones</p>
              <p className="text-[22px] text-cuaderno-verde mt-1"><Cifra valor={ahorroEstimado} escala="pesos" color="heredar" vacio="0" /></p>
            </div>
          </div>
          <div className="mt-3 h-2 rounded-full bg-cuaderno-papel overflow-hidden">
            <div className="h-full bg-cuaderno-tinta" style={{ width: `${Math.min(100, pctNoImponible)}%` }} />
          </div>
          <p className="text-[14px] text-cuaderno-grafito mt-2 leading-snug">
            Colación, movilización y viáticos no cotizan ni tributan. El ahorro estimado son solo las
            cotizaciones de cargo del empleador sobre ese monto; no incluye el menor impuesto del
            trabajador. Tienen que ser montos razonables y respaldados: el SII los recalifica como
            renta si no lo son.
          </p>
        </div>
      </div>

      {/* ── Fila central — Alertas + Vencimientos ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">

        {/* Alertas */}
        <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
          <div className="bg-cuaderno-hoja border-b border-cuaderno-columna px-5 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <svg className="w-4 h-4 text-cuaderno-margen" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" /></svg>
              <h3 className="text-[16px] text-cuaderno-tinta">Alertas</h3>
            </div>
            {alertas.length > 0 && (
              <span className="bg-cuaderno-roja text-cuaderno-hoja text-[13px] px-2 py-0.5 rounded-full">{alertas.length}</span>
            )}
          </div>
          <div className="divide-y divide-cuaderno-renglon max-h-80 overflow-y-auto">
            {alertas.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-cuaderno-grafito">
                <span className="text-[28px] mb-2"></span>
                <p className="text-[16px] ">Sin alertas pendientes</p>
              </div>
            ) : alertas.map((a, i) => (
              <div key={i} className={`flex items-start gap-3 px-4 py-3 border-l-4 ${bgAlerta[a.tipo]}`} style={{ borderLeftColor: a.tipo === 'rojo' ? '#A3302A' : a.tipo === 'naranjo' ? '#C9665A' : a.tipo === 'amarillo' ? '#C9665A' : '#2F6B4F' }}>
                <span className="text-[18px] flex-shrink-0 mt-0.5">{a.icono}</span>
                <div className="flex-1 min-w-0">
                  <p className={`text-[14px] ${txtAlerta[a.tipo]}`}>{a.texto}</p>
                </div>
                <span className={`text-[13px] px-1.5 py-0.5 rounded-full flex-shrink-0 ${badgeAlerta[a.tipo]}`}>{a.cat}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Próximos vencimientos */}
        <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
          <div className="bg-cuaderno-hoja border-b border-cuaderno-columna px-5 py-3 flex items-center gap-2">
            <svg className="w-4 h-4 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
            <h3 className="text-[16px] text-cuaderno-tinta">Vencimientos próximos <span className="text-cuaderno-grafito font-normal text-[14px]">(90 días)</span></h3>
          </div>
          <div className="divide-y divide-cuaderno-renglon max-h-80 overflow-y-auto">
            {proximosVenc.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-cuaderno-grafito">
                <span className="text-[28px] mb-2"></span>
                <p className="text-[16px] ">Sin vencimientos en 90 días</p>
              </div>
            ) : proximosVenc.map(c => {
              const urgente = c.diasRestantes <= 0;
              const pronto = c.diasRestantes <= 15;
              const nombre = c._trabajador ? `${c._trabajador.nombre} ${c._trabajador.apellidoPaterno}` : '—';
              return (
                <div key={c.id} className="flex items-center gap-3 px-4 py-3 hover:bg-cuaderno-papel/60">
                  <div className={`w-2 h-2 rounded-full flex-shrink-0 ${urgente ? 'bg-cuaderno-roja' : pronto ? 'bg-cuaderno-tinta' : c.diasRestantes <= 30 ? 'bg-cuaderno-durazno' : 'bg-cuaderno-separador'}`} />
                  <div className="flex-1 min-w-0">
                    <p className="text-[16px] text-cuaderno-tinta truncate">{nombre}</p>
                    <p className="text-[14px] text-cuaderno-grafito">{c.tipoContrato} · {c.cargo || 'Sin cargo'}</p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className={`text-[14px] ${urgente ? 'text-cuaderno-roja' : pronto ? 'text-cuaderno-margen' : c.diasRestantes <= 30 ? 'text-cuaderno-margen' : 'text-cuaderno-grafito'}`}>
                      {urgente ? `Venció` : `${c.diasRestantes}d`}
                    </p>
                    <p className="text-[13px] text-cuaderno-grafito">{c.fechaFin}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── Fila inferior — Gráfico nómina + Distribución empresa + Área ── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">

        {/* Evolución nómina 6 meses */}
        <div className="lg:col-span-1 bg-cuaderno-hoja rounded-md border border-cuaderno-renglon p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <p className="text-[14px] text-cuaderno-grafito ">Evolución nómina</p>
              <p className="text-[16px] text-cuaderno-tinta mt-0.5">Últimos 6 meses</p>
            </div>
            <Sparkline data={evolucion.map(e => e.value)} />
          </div>
          <div className="space-y-2">
            {evolucion.map((e, i) => {
              const max = Math.max(...evolucion.map(x => x.value), 1);
              const pct = max ? (e.value / max) * 100 : 0;
              const esCurrent = i === evolucion.length - 1;
              return (
                <div key={e.label} className="flex items-center gap-3">
                  <span className="text-[14px] text-cuaderno-grafito w-8 flex-shrink-0">{e.label}</span>
                  <div className="flex-1 bg-cuaderno-papel rounded-full h-2 overflow-hidden">
                    <div className={`h-full rounded-full transition-all ${esCurrent ? 'bg-cuaderno-hoja ' : 'bg-cuaderno-separador'}`}
                      style={{ width: `${pct}%` }} />
                  </div>
                  <span className={`text-[14px] w-14 text-right flex-shrink-0 ${esCurrent ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito'}`}>{fmtK(e.value)}</span>
                </div>
              );
            })}
          </div>
          {evolucion.every(e => e.value === 0) && (
            <p className="text-[14px] text-cuaderno-grafito text-center mt-3">Sin liquidaciones registradas aún</p>
          )}
        </div>

        {/* Distribución empresa */}
        <div className="rounded-md p-5" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
          <p className="text-[14px] text-cuaderno-grafito mb-1">Por empresa</p>
          <p className="text-[16px] text-cuaderno-tinta mb-4">Activos ({activos.length})</p>
          {distEmpresa.length === 0 ? (
            <p className="text-[14px] text-cuaderno-grafito text-center py-6">Sin trabajadores activos</p>
          ) : (
            <div className="flex gap-4 items-center">
              <DonutChart segments={distEmpresa} />
              <div className="flex-1 space-y-2 min-w-0">
                {distEmpresa.map(e => (
                  <div key={e.label} className="flex items-center gap-2">
                    <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: e.color }} />
                    <span className="text-[14px] text-cuaderno-tinta truncate flex-1">{e.label}</span>
                    <span className="text-[14px] text-cuaderno-tinta flex-shrink-0">{e.value}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Distribución área */}
        <div className="rounded-md p-5" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
          <p className="text-[14px] text-cuaderno-grafito mb-1">Por área</p>
          <p className="text-[16px] text-cuaderno-tinta mb-4">Distribución activos</p>
          {distArea.length === 0 ? (
            <p className="text-[14px] text-cuaderno-grafito text-center py-6">Sin datos de área</p>
          ) : (
            <div className="space-y-2.5">
              {distArea.sort((a, b) => b.value - a.value).map(a => {
                const pct = Math.round((a.value / activos.length) * 100);
                return (
                  <div key={a.label}>
                    <div className="flex justify-between mb-1">
                      <span className="text-[14px] text-cuaderno-tinta">{a.label}</span>
                      <span className="text-[14px] text-cuaderno-tinta">{a.value} <span className="text-cuaderno-grafito font-normal">({pct}%)</span></span>
                    </div>
                    <div className="h-1.5 bg-cuaderno-papel rounded-full overflow-hidden">
                      <div className="h-full rounded-full" style={{ width: `${pct}%`, background: a.color }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* ── Fila resumen estados contratos + finiquitos ── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {/* Contratos */}
        <div className="rounded-md p-5" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
          <p className="text-[14px] text-cuaderno-grafito mb-3">Contratos</p>
          {[
            ['Vigentes', contratos.filter(c => c.estado === 'vigente').length, 'text-cuaderno-verde', 'bg-cuaderno-menta'],
            ['Por vencer', vigentes.filter(c => { const d = diasHasta(c.fechaFin); return d <= 30 && d >= 0; }).length, 'text-cuaderno-margen', 'bg-cuaderno-durazno'],
            ['Terminados', contratos.filter(c => c.estado === 'terminado').length, 'text-cuaderno-grafito', 'bg-cuaderno-papel'],
          ].map(([l, v, tc, bg]) => (
            <div key={l} className="flex items-center justify-between py-1.5">
              <span className="text-[16px] text-cuaderno-tinta">{l}</span>
              <span className={`text-[16px] px-2.5 py-0.5 rounded-full ${bg} ${tc}`}>{v}</span>
            </div>
          ))}
        </div>

        {/* Liquidaciones */}
        <div className="rounded-md p-5" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
          <p className="text-[14px] text-cuaderno-grafito mb-3">Liquidaciones mes actual</p>
          {[
            ['Procesadas', remMes.length, 'text-cuaderno-tinta', 'bg-cuaderno-papel'],
            ['Pagadas', remMes.filter(r => r.estado === 'pagado').length, 'text-cuaderno-verde', 'bg-cuaderno-menta'],
            ['Pendientes', liqPendientes.length, liqPendientes.length > 0 ? 'text-cuaderno-margen' : 'text-cuaderno-grafito', liqPendientes.length > 0 ? 'bg-cuaderno-durazno' : 'bg-cuaderno-papel'],
          ].map(([l, v, tc, bg]) => (
            <div key={l} className="flex items-center justify-between py-1.5">
              <span className="text-[16px] text-cuaderno-tinta">{l}</span>
              <span className={`text-[16px] px-2.5 py-0.5 rounded-full ${bg} ${tc}`}>{v}</span>
            </div>
          ))}
        </div>

        {/* Finiquitos */}
        <div className="rounded-md p-5" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
          <p className="text-[14px] text-cuaderno-grafito mb-3">Finiquitos</p>
          {[
            ['Total', finiquitos.length, 'text-cuaderno-tinta', 'bg-cuaderno-papel'],
            ['Ratificados', finiquitos.filter(f => f.estadoFirma === 'ratificado').length, 'text-cuaderno-verde', 'bg-cuaderno-menta'],
            ['Sin ratif.', sinRatificar.length, sinRatificar.length > 0 ? 'text-cuaderno-margen' : 'text-cuaderno-grafito', sinRatificar.length > 0 ? 'bg-cuaderno-durazno' : 'bg-cuaderno-papel'],
          ].map(([l, v, tc, bg]) => (
            <div key={l} className="flex items-center justify-between py-1.5">
              <span className="text-[16px] text-cuaderno-tinta">{l}</span>
              <span className={`text-[16px] px-2.5 py-0.5 rounded-full ${bg} ${tc}`}>{v}</span>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
}

function TrabajadoresSection() {
  const navigate = useNavigate();
  const { empresaId, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [data, setData] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [editData, setEditData] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [historial, setHistorial] = useState(null);
  const [hContratos, setHContratos] = useState([]);
  const [hAnexos, setHAnexos] = useState([]);
  const [hLiquidaciones, setHLiquidaciones] = useState([]);
  const [hFiniquitos, setHFiniquitos] = useState([]);
  const [busqueda, setBusqueda] = useState('');
  const [filtroArea, setFiltroArea] = useState('');
  const [filtroEmpresa, setFiltroEmpresa] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('activo');
  const [importar, setImportar] = useState(false);
  const [pagina, setPagina] = useState(1);
  const [pdfPreview, setPdfPreview] = useState(null);
  const POR_PAGINA = 10;

  // Cargar datos relacionados cuando se abre el historial
  const openHistorial = useCallback(async (trabajador) => {
    setHistorial(trabajador);
    if (!empresaId || !trabajador) return;
    try {
      const [cSnap, aSnap, rSnap, fSnap] = await Promise.all([
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        getDocs(collection(db, 'empresas', empresaId, 'anexos')),
        getDocs(collection(db, 'empresas', empresaId, 'remuneraciones')),
        getDocs(collection(db, 'empresas', empresaId, 'finiquitos')),
      ]);
      setHContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setHAnexos(aSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setHLiquidaciones(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setHFiniquitos(fSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (e) { console.error(e); }
  }, [empresaId]);

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      // Sin orderBy('apellidoPaterno'): ese orderBy deja fuera a cualquier ficha
      // sin ese campo (las creadas desde combustible o el importador), y esos
      // trabajadores parecían borrados. Se ordena en memoria.
      const [trabajadores, cSnap] = await Promise.all([
        fetchTrabajadores(empresaId),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
      ]);
      setData(trabajadores);
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (e) { console.error('Error cargando trabajadores:', e); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  // Compute expiry alerts for a worker row
  function getAlertas(row) {
    const alerts = [];
    const hoy = new Date();
    const contrato = contratos.find(c => c.trabajadorId === row.id && c.estado === 'vigente');
    if (!contrato) {
      const alguno = contratos.some(c => c.trabajadorId === row.id);
      alerts.push({ nivel: alguno ? 'amber' : 'red', texto: alguno ? 'Sin contrato vigente' : 'Sin contrato registrado' });
    } else if (contrato.fechaFin) {
      const dias = diasHasta(contrato.fechaFin);
      if (dias < 0) alerts.push({ nivel: 'red', texto: `Contrato vencido hace ${Math.abs(dias)} día${Math.abs(dias) !== 1 ? 's' : ''}` });
      else if (dias <= 15) alerts.push({ nivel: 'red', texto: `Contrato vence en ${dias} día${dias !== 1 ? 's' : ''}` });
      else if (dias <= 30) alerts.push({ nivel: 'amber', texto: `Contrato vence en ${dias} días` });
      else if (dias <= 60) alerts.push({ nivel: 'yellow', texto: `Contrato vence en ${dias} días` });
    }
    if (!row.portalUid) alerts.push({ nivel: 'gray', texto: 'Sin cuenta de portal' });
    return alerts;
  }

  const openNew = () => { setEditData(null); setModal(true); };
  const openEdit = (row) => { setEditData(row); setModal(true); };

  const handleDelete = async () => {
    try { await deleteDoc(doc(db, 'empresas', empresaId, 'trabajadores', confirm.id)); load(); }
    catch (e) { alert('Error: ' + e.message); }
    setConfirm(null);
  };

  const filtrados = data.filter(r => {
    const q = busqueda.toLowerCase();
    const full = `${r.nombre} ${r.apellidoPaterno} ${r.apellidoMaterno || ''}`.toLowerCase();
    return (
      (!q || full.includes(q) || r.rut?.includes(busqueda) || r.cargo?.toLowerCase().includes(q)) &&
      (!filtroArea || r.area === filtroArea) &&
      (!filtroEmpresa || r.empresa === filtroEmpresa) &&
      (!filtroEstado || r.estado === filtroEstado)
    );
  });

  const totalPag = Math.ceil(filtrados.length / POR_PAGINA);
  const paginados = filtrados.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  const stats = [
    { label: 'Total trabajadores', value: data.length, color: 'text-cuaderno-tinta', bg: 'bg-cuaderno-hoja border-cuaderno-renglon' },
    { label: 'Activos', value: data.filter(d => d.estado === 'activo').length, color: 'text-cuaderno-verde', bg: 'bg-cuaderno-hoja border-cuaderno-renglon' },
    { label: 'Inactivos', value: data.filter(d => d.estado === 'inactivo').length, color: 'text-cuaderno-grafito', bg: 'bg-cuaderno-hoja border-cuaderno-renglon' },
    { label: 'Finiquitados', value: data.filter(d => d.estado === 'finiquitado').length, color: 'text-cuaderno-roja', bg: 'bg-cuaderno-hoja border-cuaderno-renglon' },
  ];

  const estadoBadge = {
    activo: 'bg-cuaderno-menta text-cuaderno-verde',
    inactivo: 'bg-cuaderno-papel text-cuaderno-grafito',
    finiquitado: 'bg-cuaderno-rosa text-cuaderno-roja',
  };

  return (
    <>
      {/* Stats — estilo números grandes igual al dashboard */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        {stats.map(({ label, value, color, bg }) => (
          <div key={label} className={`${bg} border rounded-md px-5 py-4 `}>
            <p className="text-[14px] text-cuaderno-grafito ">{label}</p>
            <p className={`text-[32px] ${color} mt-1`}>{value}</p>
          </div>
        ))}
      </div>

      {/* Card principal con tabla */}
      <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>

        {/* Header con gradiente — igual a ReporteWorkFleet */}
        <div className="px-5 py-4 flex items-center justify-between" style={{ background: "#F5F8EF" }}>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-cuaderno-hoja rounded-md flex items-center justify-center flex-shrink-0">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            </div>
            <div>
              <h2 className="text-[18px] text-cuaderno-tinta flex items-center gap-2">
                Nómina de Personal
                <span className="text-[14px] text-cuaderno-tinta px-2">{filtrados.length}</span>
              </h2>
              <p className="text-[14px] text-cuaderno-grafito mt-0.5">Gestión de trabajadores registrados</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setImportar(true)} className="flex items-center gap-1.5 px-3.5 py-2 text-[16px] rounded-md transition-all active:scale-95" style={{ background: "transparent", color: "#1F2B45", border: "1px solid #A9C29C" }}>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
              </svg>
              Importar
            </button>
            <button onClick={openNew} className="flex items-center gap-1.5 px-4 py-2 text-[16px] rounded-md transition-all active:scale-95" style={{ background: "transparent", color: "#1F2B45", border: "1px solid #A9C29C" }}>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              Nuevo Trabajador
            </button>
          </div>
        </div>

        {/* Filtros */}
        <div className="px-5 py-3 border-b flex flex-wrap gap-2" style={{ borderColor: "rgba(31,43,69,0.05)", background: "rgba(220,214,240,0.8)" }}>
          <div className="relative flex-1 min-w-[160px]">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" />
            </svg>
            <input
              className="w-full pl-9 pr-4 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja transition-colors"
              placeholder="Buscar nombre, RUT, cargo..."
              value={busqueda} onChange={e => { setBusqueda(e.target.value); setPagina(1); }}
            />
          </div>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta transition-colors" value={filtroArea} onChange={e => { setFiltroArea(e.target.value); setPagina(1); }}>
            <option value="">Todas las áreas</option>
            {AREAS.map(a => <option key={a}>{a}</option>)}
          </select>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta transition-colors" value={filtroEmpresa} onChange={e => { setFiltroEmpresa(e.target.value); setPagina(1); }}>
            <option value="">Todas las empresas</option>
            {EMPRESAS.map(e => <option key={e}>{e}</option>)}
          </select>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta transition-colors" value={filtroEstado} onChange={e => { setFiltroEstado(e.target.value); setPagina(1); }}>
            <option value="">Todos los estados</option>
            <option value="activo">Activos</option>
            <option value="inactivo">Inactivos</option>
            <option value="finiquitado">Finiquitados</option>
          </select>
        </div>

        {/* Tabla */}
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-8 h-8 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
          </div>
        ) : paginados.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-cuaderno-grafito">
            <div className="w-14 h-14 rounded-md flex items-center justify-center mb-3" style={{ background: "rgba(31,43,69,0.06)", border: "1px solid rgba(31,43,69,0.1)" }}>
              <svg className="w-7 h-7 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            </div>
            <p className=" text-[16px]">{busqueda || filtroArea || filtroEmpresa ? 'Sin resultados para estos filtros' : 'No hay trabajadores registrados'}</p>
            {!busqueda && !filtroArea && !filtroEmpresa && (
              <div className="mt-3 flex items-center justify-center gap-4">
                <button onClick={() => setImportar(true)} className="text-[16px] text-cuaderno-tinta hover:underline">Importar desde Excel</button>
                <span className="text-cuaderno-columna">·</span>
                <button onClick={openNew} className="text-[16px] text-cuaderno-grafito hover:underline">Agregar uno a mano</button>
              </div>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px]">
              <thead>
                <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                  {['Trabajador', 'RUT', 'Área', 'Empresa', 'Cargo', 'F. Ingreso', 'Estado', 'Acciones'].map(h => (
                    <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-cuaderno-renglon">
                {paginados.map(row => {
                  const nombre = `${row.nombre} ${row.apellidoPaterno}`.trim();
                  const ini = `${row.nombre?.[0] || ''}${row.apellidoPaterno?.[0] || ''}`.toUpperCase();
                  const alertas = getAlertas(row);
                  const tieneAlerta = alertas.some(a => a.nivel === 'red' || a.nivel === 'amber');
                  return (
                    <tr key={row.id} className="group transition-colors" onMouseEnter={e => e.currentTarget.style.background = "#DCD6F0"} onMouseLeave={e => e.currentTarget.style.background = ""}>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="relative flex items-center gap-3">
                          {/* Avatar con indicador de alerta */}
                          <div className="relative flex-shrink-0">
                            <button
                              onClick={() => navigate(`/rrhh/trabajadores/${row.id}`)}
                              className="w-8 h-8 rounded-md flex items-center justify-center text-cuaderno-tinta text-[14px]"
                              style={{ background: "#F5F8EF", boxShadow: "none" }}>
                              {ini}
                            </button>
                            {tieneAlerta && (
                              <div className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-cuaderno-roja border-2 border-cuaderno-columna" />
                            )}
                          </div>
                          <button
                            onClick={() => navigate(`/rrhh/trabajadores/${row.id}`)}
                            className=" text-cuaderno-tinta text-[16px] hover:text-cuaderno-tinta transition-colors text-left">
                            {nombre}
                          </button>
                          {/* Tooltip de alertas */}
                          {alertas.length > 0 && (
                            <div className="absolute left-0 top-full mt-1 z-50 w-64 rounded-md border border-cuaderno-renglon bg-cuaderno-hoja opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-150 pointer-events-none"
                              style={{ boxShadow: "none" }}>
                              <div className="px-3 py-2 border-b border-cuaderno-renglon">
                                <p className="text-[13px] text-cuaderno-grafito ">{nombre}</p>
                              </div>
                              <div className="divide-y divide-cuaderno-renglon">
                                {alertas.map((a, i) => {
                                  const colors = {
                                    red: 'text-cuaderno-roja bg-cuaderno-rosa/60',
                                    amber: 'text-cuaderno-margen bg-cuaderno-durazno/60',
                                    yellow: 'text-cuaderno-margen bg-cuaderno-durazno/60',
                                    gray: 'text-cuaderno-grafito bg-cuaderno-papel',
                                  };
                                  const dots = { red: 'bg-cuaderno-roja', amber: 'bg-cuaderno-durazno', yellow: 'bg-cuaderno-durazno', gray: 'bg-cuaderno-separador' };
                                  return (
                                    <div key={i} className={`flex items-start gap-2 px-3 py-2 ${colors[a.nivel]}`}>
                                      <div className={`w-2 h-2 rounded-full mt-0.5 flex-shrink-0 ${dots[a.nivel]}`} />
                                      <p className="text-[14px] leading-tight break-words">{a.texto}</p>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-grafito whitespace-nowrap">{row.rut || '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta whitespace-nowrap">{row.area || '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta whitespace-nowrap max-w-[140px] truncate">{row.empresa || '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-grafito whitespace-nowrap max-w-[130px] truncate">{row.cargo || '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-grafito whitespace-nowrap">{row.fechaIngreso || '—'}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[13px] ${estadoBadge[row.estado || 'activo']}`}>
                          {row.estado || 'activo'}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          <button onClick={() => openHistorial(row)} className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors" title="Ver historial completo">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                          </button>
                          {(() => {
                            const c = contratos.find(x => x.trabajadorId === row.id && x.estado === 'vigente');
                            return (
                              <button
                                disabled={!c}
                                onClick={() => c && setPdfPreview({ url: generarPDFContrato(c, row, { preview: true }), filename: `Contrato — ${nombre}` })}
                                className={`p-1.5 rounded-md transition-colors ${c ? 'bg-cuaderno-menta/60 hover:bg-cuaderno-menta text-cuaderno-verde' : 'bg-cuaderno-papel text-cuaderno-columna cursor-not-allowed'}`}
                                title={c ? 'Previsualizar contrato PDF' : 'Sin contrato vigente'}
                              >
                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                              </button>
                            );
                          })()}
                          <button onClick={() => openEdit(row)} className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors" title="Editar">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                          </button>
                          <button onClick={() => setConfirm(row)} className="p-1.5 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-colors" title="Eliminar">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Paginación */}
        {totalPag > 1 && (
          <div className="px-5 py-3 border-t border-cuaderno-renglon flex items-center justify-between bg-cuaderno-papel/40">
            <p className="text-[14px] text-cuaderno-grafito ">
              Mostrando {(pagina - 1) * POR_PAGINA + 1}–{Math.min(pagina * POR_PAGINA, filtrados.length)} de <strong>{filtrados.length}</strong>
            </p>
            <div className="flex gap-1">
              <button disabled={pagina === 1} onClick={() => setPagina(p => p - 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md transition-all">← Ant</button>
              <button disabled={pagina === totalPag} onClick={() => setPagina(p => p + 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md transition-all">Sig →</button>
            </div>
          </div>
        )}
      </div>

      <TrabajadorModal isOpen={modal} onClose={() => setModal(false)} editData={editData} onSaved={load} />
      <ImportarNominaModal isOpen={importar} onClose={() => setImportar(false)} onImported={load} />
      <ConfirmDialog isOpen={!!confirm} onClose={() => setConfirm(null)} onConfirm={handleDelete} nombre={confirm ? `${confirm.nombre} ${confirm.apellidoPaterno}` : ''} />
      <HistorialModal isOpen={!!historial} onClose={() => setHistorial(null)}
        trabajador={historial} contratos={hContratos} anexos={hAnexos}
        liquidaciones={hLiquidaciones} finiquitos={hFiniquitos} />
      <PdfPreviewModal isOpen={!!pdfPreview} onClose={() => { if (pdfPreview?.url) URL.revokeObjectURL(pdfPreview.url); setPdfPreview(null); }} url={pdfPreview?.url} filename={pdfPreview?.filename} />
    </>
  );
}

function ContratosSection() {
  const navigate = useNavigate();
  const [contratos, setContratos] = useState([]);
  const { empresaId } = useEmpresa();
  const [trabajadores, setTrabajadores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [editData, setEditData] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busqueda, setBusqueda] = useState('');
  const [filtroTipo, setFiltroTipo] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('vigente');
  const [pagina, setPagina] = useState(1);
  const [pdfPreview, setPdfPreview] = useState(null);
  const POR_PAGINA = 10;

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [cSnap, tSnap] = await Promise.all([
        getDocs(query(collection(db, 'empresas', empresaId, 'contratos'), orderBy('createdAt', 'desc'))),
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
      ]);
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setTrabajadores(tSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch { setContratos([]); setTrabajadores([]); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  const openNew = () => { setEditData(null); setModal(true); };
  const openEdit = (row) => { setEditData(row); setModal(true); };

  const handleDelete = async () => {
    try { await deleteDoc(doc(db, 'empresas', empresaId, 'contratos', confirm.id)); load(); }
    catch (e) { alert('Error: ' + e.message); }
    setConfirm(null);
  };

  // Enriquecer contratos con datos del trabajador
  const contratosEnriquecidos = contratos.map(c => {
    const t = trabajadores.find(t => t.id === c.trabajadorId);
    return { ...c, _trabajador: t };
  });

  // Filtros
  const filtrados = contratosEnriquecidos.filter(c => {
    const q = busqueda.toLowerCase();
    const full = `${c._trabajador?.nombre || ''} ${c._trabajador?.apellidoPaterno || ''} ${c._trabajador?.rut || ''}`.toLowerCase();
    return (
      (!q || full.includes(q) || c.cargo?.toLowerCase().includes(q)) &&
      (!filtroTipo || c.tipoContrato === filtroTipo) &&
      (!filtroEstado || c.estado === filtroEstado)
    );
  });

  const totalPag = Math.ceil(filtrados.length / POR_PAGINA);
  const paginados = filtrados.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  // Stats
  const hoy = hoyISO();

  const esPlazoFijo = (c) => String(c.tipoContrato || '').toLowerCase().includes('plazo');

  // Los que vencen dentro de 30 días, con nombre y días — no solo el conteo.
  const porVencerLista = contratos
    .filter(c => c.fechaFin && c.estado === 'vigente')
    .map(c => ({ ...c, _dias: diasEntre(hoy, c.fechaFin) }))
    .filter(c => c._dias >= 0 && c._dias <= 30)
    .sort((a, b) => a._dias - b._dias);
  const porVencer = porVencerLista.length;

  const vencidos = contratos.filter(c => c.estado === 'vigente' && c.fechaFin && diasEntre(hoy, c.fechaFin) < 0);

  // Art. 159 N°4: la SEGUNDA renovación de un plazo fijo convierte el contrato
  // en indefinido. Quien ya acumula dos plazos fijos con el mismo empleador
  // está en ese borde: renovarlo otra vez es contratar indefinido, se firme lo
  // que se firme. Es la única decisión real de esta pantalla, y antes estaba
  // escondida en una línea de texto del banner.
  const enBordeIndefinido = porVencerLista.filter(c => {
    const suyos = contratos.filter(x => x.trabajadorId === c.trabajadorId && esPlazoFijo(x));
    return esPlazoFijo(c) && suyos.length >= 2;
  });

  const stats = [
    { label: 'Vigentes', value: contratos.filter(c => c.estado === 'vigente').length, color: 'text-cuaderno-verde',
      hint: `${contratos.length} en total, ${contratos.filter(c => c.estado === 'terminado' || c.estado === 'vencido').length} cerrados` },
    { label: 'Vencidos sin cerrar', value: vencidos.length,
      color: vencidos.length > 0 ? 'text-cuaderno-roja' : 'text-cuaderno-grafito',
      hint: vencidos.length > 0
        ? 'Siguen vigentes en el sistema pero su plazo ya pasó'
        : 'Ninguno con el plazo pasado' },
    { label: 'Vencen en 30 días', value: porVencer, color: porVencer > 0 ? 'text-cuaderno-margen' : 'text-cuaderno-grafito',
      hint: porVencer > 0 ? `El más próximo, en ${porVencerLista[0]._dias} día${porVencerLista[0]._dias === 1 ? '' : 's'}` : 'Nada por renovar este mes' },
    { label: 'Pasan a indefinido si se renuevan', value: enBordeIndefinido.length,
      color: enBordeIndefinido.length > 0 ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito',
      hint: 'Art. 159 N°4 — segunda renovación de plazo fijo' },
  ];

  const estadoBadge = {
    vigente: 'bg-cuaderno-menta text-cuaderno-verde',
    vencido: 'bg-cuaderno-rosa text-cuaderno-roja',
    terminado: 'bg-cuaderno-papel text-cuaderno-grafito',
  };

  const tipoBadge = {
    'Indefinido': 'bg-cuaderno-papel text-cuaderno-tinta',
    'Plazo Fijo': 'bg-cuaderno-durazno text-cuaderno-margen',
    'Plazo fijo': 'bg-cuaderno-durazno text-cuaderno-margen',
    'Obra o Faena': 'bg-cuaderno-durazno text-cuaderno-margen',
    'Por obra o faena': 'bg-cuaderno-durazno text-cuaderno-margen',
  };

  return (
    <>
      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        {stats.map(({ label, value, color, hint }) => (
          <div key={label} className="rounded-md px-5 py-4" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
            <p className="text-[14px] text-cuaderno-grafito ">{label}</p>
            <p className={`text-[32px] ${color} mt-1`}>{value}</p>
            {hint && <p className="text-[14px] text-cuaderno-grafito mt-1 leading-snug">{hint}</p>}
          </div>
        ))}
      </div>

      {/* Alertas de vencimiento próximo */}
      {porVencer > 0 && (
        <div className="flex items-start gap-3 bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-5 py-4 mb-5">
          <svg className="w-5 h-5 text-cuaderno-margen mt-0.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <div className="min-w-0 flex-1">
            <p className="text-[16px] text-cuaderno-margen">{porVencer} contrato{porVencer > 1 ? 's' : ''} vence{porVencer > 1 ? 'n' : ''} en los próximos 30 días</p>
            {/* Antes el banner solo decía cuántos. Con el nombre y los días a la
                vista se puede decidir sin abrir la tabla, y cada chip lleva a la
                ficha del trabajador, que es donde se renueva o se finiquita. */}
            <div className="flex flex-wrap gap-1.5 mt-2">
              {porVencerLista.slice(0, 10).map(c => {
                const t = c._trabajador;
                const borde = enBordeIndefinido.some(x => x.id === c.id);
                return (
                  <button key={c.id}
                    onClick={() => t?.id && navigate(`/rrhh/trabajadores/${t.id}`)}
                    title={borde
                      ? 'Ya acumula dos plazos fijos: renovarlo de nuevo lo convierte en indefinido (Art. 159 N°4 CT)'
                      : 'Abrir la ficha del trabajador'}
                    className={`text-[14px] px-2 py-1 rounded-md border transition-colors ${
                      borde
                        ? 'bg-cuaderno-papel border-cuaderno-columna text-cuaderno-tinta hover:bg-cuaderno-lavanda'
                        : 'bg-cuaderno-hoja border-cuaderno-columna text-cuaderno-margen hover:bg-cuaderno-durazno'
                    }`}>
                    {nombreTrabajador(t) || 'Sin ficha'} · {c._dias}d{borde ? ' · pasa a indefinido' : ''}
                  </button>
                );
              })}
              {porVencerLista.length > 10 && (
                <span className="text-[14px] text-cuaderno-margen px-2 py-1">
                  y {porVencerLista.length - 10} más
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Tabla */}
      <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
        {/* Header */}
        <div className="px-5 py-4 flex items-center justify-between" style={{ background: "#F5F8EF" }}>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-cuaderno-hoja rounded-md flex items-center justify-center flex-shrink-0">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </div>
            <div>
              <h2 className="text-[18px] text-cuaderno-tinta flex items-center gap-2">
                Contratos
                <span className="text-[14px] text-cuaderno-tinta px-2">{filtrados.length}</span>
              </h2>
              <p className="text-[14px] text-cuaderno-grafito mt-0.5">Código del Trabajo · Art. 10, 159, 161, 163</p>
            </div>
          </div>
          <button onClick={openNew} className="flex items-center gap-1.5 px-4 py-2 text-[16px] rounded-md transition-all active:scale-95" style={{ background: "transparent", color: "#1F2B45", border: "1px solid #A9C29C" }}>
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
            Nuevo Contrato
          </button>
        </div>

        {/* Filtros */}
        <div className="px-5 py-3 border-b flex flex-wrap gap-2" style={{ borderColor: "rgba(31,43,69,0.05)", background: "rgba(220,214,240,0.8)" }}>
          <div className="relative flex-1 min-w-[160px]">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" />
            </svg>
            <input className="w-full pl-9 pr-4 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja transition-colors" placeholder="Buscar trabajador, RUT, cargo..." value={busqueda} onChange={e => { setBusqueda(e.target.value); setPagina(1); }} />
          </div>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta transition-colors" value={filtroTipo} onChange={e => { setFiltroTipo(e.target.value); setPagina(1); }}>
            <option value="">Todos los tipos</option>
            {TIPOS_CONTRATO.map(t => <option key={t}>{t}</option>)}
          </select>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta transition-colors" value={filtroEstado} onChange={e => { setFiltroEstado(e.target.value); setPagina(1); }}>
            <option value="">Todos los estados</option>
            <option value="vigente">Vigentes</option>
            <option value="vencido">Vencidos</option>
            <option value="terminado">Terminados</option>
          </select>
        </div>

        {/* Tabla */}
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-8 h-8 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
          </div>
        ) : paginados.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-cuaderno-grafito">
            <div className="w-14 h-14 rounded-md flex items-center justify-center mb-3" style={{ background: "rgba(31,43,69,0.06)", border: "1px solid rgba(31,43,69,0.1)" }}>
              <svg className="w-7 h-7 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
            </div>
            <p className=" text-[16px]">{busqueda || filtroTipo || filtroEstado ? 'Sin resultados' : 'No hay contratos registrados'}</p>
            {!busqueda && !filtroTipo && !filtroEstado && (
              <button onClick={openNew} className="mt-3 text-[16px] text-cuaderno-tinta hover:underline">+ Crear el primero</button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[850px]">
              <thead>
                <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                  {['Trabajador', 'Tipo', 'F. Inicio', 'F. Término', 'Cargo', 'Sueldo Base', 'Estado', 'Acciones'].map(h => (
                    <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-cuaderno-renglon">
                {paginados.map(row => {
                  const t = row._trabajador;
                  const nombre = t ? `${t.nombre} ${t.apellidoPaterno}` : 'Trabajador eliminado';
                  const ini = t ? `${t.nombre?.[0] || ''}${t.apellidoPaterno?.[0] || ''}` : '?';
                  const alerta = alertaVencimiento(row.fechaFin);
                  return (
                    <tr key={row.id} className="transition-colors" style={{}} onMouseEnter={e => e.currentTarget.style.background = "#DCD6F0"} onMouseLeave={e => e.currentTarget.style.background = ""}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-md flex items-center justify-center text-cuaderno-tinta text-[14px] flex-shrink-0" style={{ background: "#F5F8EF", boxShadow: "none" }}>{ini}</div>
                          <div>
                            <p className=" text-cuaderno-tinta text-[16px]">{nombre}</p>
                            {t && <p className="text-[14px] text-cuaderno-grafito">{t.rut}</p>}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[13px] ${tipoBadge[row.tipoContrato] || 'bg-cuaderno-papel text-cuaderno-grafito'}`}>
                          {row.tipoContrato || '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{row.fechaInicio || '—'}</td>
                      <td className="px-4 py-3">
                        {row.fechaFin ? (
                          <div>
                            <p className="text-[16px] text-cuaderno-tinta">{row.fechaFin}</p>
                            {alerta && (
                              <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[13px] border mt-0.5 ${alerta.color}`}>
                                {alerta.texto}
                              </span>
                            )}
                          </div>
                        ) : <span className="text-cuaderno-grafito text-[16px]">Indefinido</span>}
                      </td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-grafito max-w-[120px] truncate">{row.cargo || '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">
                        {row.sueldoBase ? `$${parseInt(row.sueldoBase).toLocaleString('es-CL')}` : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[13px] ${estadoBadge[row.estado || 'vigente']}`}>
                          {row.estado || 'vigente'}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          <button onClick={() => setPdfPreview({ url: generarPDFContrato(row, row._trabajador, { preview: true }), filename: `Contrato — ${nombre}` })} className="p-1.5 bg-cuaderno-menta/60 hover:bg-cuaderno-menta text-cuaderno-verde rounded-md transition-colors" title="Previsualizar contrato PDF">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                          </button>
                          <button onClick={() => openEdit(row)} className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors" title="Editar">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                          </button>
                          <button onClick={() => setConfirm(row)} className="p-1.5 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-colors" title="Eliminar">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Paginación */}
        {totalPag > 1 && (
          <div className="px-5 py-3 border-t border-cuaderno-renglon flex items-center justify-between bg-cuaderno-papel/40">
            <p className="text-[14px] text-cuaderno-grafito ">
              Mostrando {(pagina - 1) * POR_PAGINA + 1}–{Math.min(pagina * POR_PAGINA, filtrados.length)} de <strong>{filtrados.length}</strong>
            </p>
            <div className="flex gap-1">
              <button disabled={pagina === 1} onClick={() => setPagina(p => p - 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md transition-all">← Ant</button>
              <button disabled={pagina === totalPag} onClick={() => setPagina(p => p + 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md transition-all">Sig →</button>
            </div>
          </div>
        )}
      </div>

      <ContratoModal isOpen={modal} onClose={() => setModal(false)} editData={editData} trabajadores={trabajadores} onSaved={load} />
      {confirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={() => setConfirm(null)} />
          <div className="relative bg-cuaderno-hoja rounded-md p-6 max-w-sm w-full">
            <div className="w-12 h-12 rounded-md flex items-center justify-center mx-auto mb-3" style={{ background: "rgba(163,48,42,0.1)", border: "1px solid rgba(163,48,42,0.2)" }}>
              <svg className="w-6 h-6 text-cuaderno-roja" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
            </div>
            <h3 className="text-[18px] text-cuaderno-tinta text-center">¿Eliminar contrato?</h3>
            <p className="text-[16px] text-cuaderno-grafito text-center mt-1 mb-5">Esta acción no se puede deshacer.</p>
            <div className="flex gap-3">
              <button onClick={() => setConfirm(null)} className="flex-1 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta rounded-md text-[16px]">Cancelar</button>
              <button onClick={handleDelete} className="flex-1 py-2.5 text-cuaderno-tinta rounded-md text-[16px]" style={{ background: "#F5F8EF", boxShadow: "none" }}>Eliminar</button>
            </div>
          </div>
        </div>
      )}
      <PdfPreviewModal isOpen={!!pdfPreview} onClose={() => { if (pdfPreview?.url) URL.revokeObjectURL(pdfPreview.url); setPdfPreview(null); }} url={pdfPreview?.url} filename={pdfPreview?.filename} />
    </>
  );
}

function RemuneracionesSection() {
  const { empresaId, empresa, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [liquidaciones, setLiquidaciones] = useState([]);
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [ausencias, setAusencias] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generando, setGenerando] = useState(false);
  const [resultadoGen, setResultadoGen] = useState(null);
  const [modal, setModal] = useState(false);
  const [editData, setEditData] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [filtroMes, setFiltroMes] = useState(String(new Date().getMonth() + 1).padStart(2, '0'));
  const [filtroAnio, setFiltroAnio] = useState(String(new Date().getFullYear()));
  const [filtroEmpresa, setFiltroEmpresa] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [cargaMasiva, setCargaMasiva] = useState(false);
  const [itemsPago, setItemsPago] = useState(false);
  // Contexto único del período (anticipos + licencias + ausencias). Antes la
  // tabla y el PDF no consideraban licencias y el pago no consideraba
  // ausencias: el líquido del PDF y el transferido podían diferir.
  const ctx = useContextoPeriodo(empresaId);
  const { anticipos } = ctx;
  const ind = useIndicadoresPeriodo(empresaId, filtroMes, filtroAnio);
  const [reliq, setReliq] = useState(null);   // { original } | { editData }
  const [aprobando, setAprobando] = useState(false);

  // Suma de anticipos del período de un trabajador, o undefined si no tiene
  // ninguno registrado — en ese caso el motor respeta el campo manual legado.
  const anticiposDelPeriodo = useCallback((trabajadorId, mes, anio) =>
    anticiposDe(anticipos, trabajadorId, mes, anio).length
      ? totalAnticipos(anticipos, trabajadorId, mes, anio)
      : undefined,
    [anticipos]);

  // Ausencias del trabajador recortadas al período. Devuelve undefined cuando
  // no hay ninguna, igual que los anticipos: así el motor no sobrescribe nada.
  const ausenciasDelPeriodo = useCallback((trabajadorId, mes, anio) => {
    const suyas = ausencias.filter(a => a.trabajadorId === trabajadorId);
    if (!suyas.length) return undefined;
    const delMes = ausenciasDePeriodo(suyas, mes, anio);
    return delMes.length ? delMes : undefined;
  }, [ausencias]);
  const [pagina, setPagina] = useState(1);
  const POR_PAGINA = 10;

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [lSnap, tSnap, cSnap, aSnap] = await Promise.all([
        getDocs(query(collection(db, 'empresas', empresaId, 'remuneraciones'), orderBy('createdAt', 'desc'))),
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        // Las ausencias entran al cálculo: los permisos sin goce y las faltas
        // injustificadas descuentan días. Antes se registraban en Asistencia y
        // la liquidación no se enteraba.
        getDocs(collection(db, 'empresas', empresaId, 'ausencias')).catch(() => ({ docs: [] })),
      ]);
      setAusencias((aSnap.docs || []).map(d => ({ id: d.id, ...d.data() })));
      setLiquidaciones(lSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setTrabajadores(tSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch { setLiquidaciones([]); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  const openNew = () => { setEditData(null); setModal(true); };
  const openEdit = (row) => { setEditData(row); setModal(true); };

  const handleDelete = async () => {
    try { await deleteDoc(doc(db, 'empresas', empresaId, 'remuneraciones', confirm.id)); load(); }
    catch (e) { alert('Error: ' + e.message); }
    setConfirm(null);
  };

  // Acuse de recibo desde el panel admin (p.ej. entrega en papel firmada).
  const [acuseBusy, setAcuseBusy] = useState(null);
  const marcarAcuse = async (row) => {
    if (row.acuseRecibo?.aceptado) return;
    if (!window.confirm('¿Marcar esta liquidación como recibida conforme por el trabajador?')) return;
    setAcuseBusy(row.id);
    try {
      const u = getAuth().currentUser;
      const acuse = await registrarAcuseRecibo(empresaId, row, {
        origen: 'admin', uid: u?.uid, nombre: u?.displayName || u?.email || 'Admin',
      });
      if (acuse) setLiquidaciones(prev => prev.map(l => l.id === row.id ? { ...l, acuseRecibo: acuse } : l));
    } catch (e) { alert('No se pudo registrar el acuse: ' + e.message); }
    finally { setAcuseBusy(null); }
  };

  // ── Generación masiva de nómina ──
  const generarNominaMasiva = async () => {
    if (!filtroMes || !filtroAnio) { alert('Selecciona mes y año antes de generar la nómina.'); return; }
    const mesLabel = MESES[parseInt(filtroMes) - 1];
    if (!window.confirm(`¿Generar borradores de liquidación para ${mesLabel} ${filtroAnio}?\n\nSolo se crearán para trabajadores activos con contrato vigente que aún no tengan liquidación en este período.`)) return;

    setGenerando(true); setResultadoGen(null);
    let creados = 0, omitidos = 0, errores = 0;

    // Trabajadores activos con un contrato que TOQUE el período. Antes bastaba
    // con `estado === 'vigente'`, así que un plazo fijo vencido que nadie
    // había cerrado seguía generando liquidación de mes completo.
    const primeroMes = `${filtroAnio}-${filtroMes}-01`;
    const ultimoMes  = `${filtroAnio}-${filtroMes}-${String(new Date(parseInt(filtroAnio), parseInt(filtroMes), 0).getDate()).padStart(2, '0')}`;
    // También los finiquitados cuyo término cae en este mes (o después): al
    // guardar el finiquito la ficha pasa a 'finiquitado' y el último mes se
    // quedaba sin liquidación, aunque los días trabajados se deben pagar y
    // declarar (LRE, Previred). El término sale del finiquito vigente o, si no
    // hay, del contrato; el motor prorratea los días hasta esa fecha.
    let finiquitos = [];
    try {
      finiquitos = (await getDocs(collection(db, 'empresas', empresaId, 'finiquitos'))).docs
        .map(d => ({ id: d.id, ...d.data() })).filter(f => f.estado !== 'anulado');
    } catch { finiquitos = []; }
    const terminoDe = (t) => {
      const fechas = [
        ...finiquitos.filter(f => f.trabajadorId === t.id).map(f => f.fechaTermino),
        ...contratos.filter(c => c.trabajadorId === t.id).map(c => c.fechaFin),
        t.fechaTermino,
      ].filter(Boolean).map(f => String(f).slice(0, 10)).sort();
      return fechas.length ? fechas[fechas.length - 1] : '';
    };
    const activos = trabajadores.filter(t => {
      const estado = t.estado || 'activo';
      if (estado === 'activo') return true;
      if (estado !== 'finiquitado') return false;
      const termino = terminoDe(t);
      return !!termino && termino >= primeroMes;
    });
    const tocaPeriodo = (c) =>
      (!c.fechaInicio || c.fechaInicio <= ultimoMes) &&
      (!c.fechaFin || c.fechaFin >= primeroMes);
    let sinContrato = 0;

    for (const trab of activos) {
      try {
        const candidatos = contratos.filter(c => c.trabajadorId === trab.id && tocaPeriodo(c));
        const contratoDoc = candidatos.find(c => c.estado === 'vigente') || candidatos[0];
        if (!contratoDoc) { omitidos++; sinContrato++; continue; }
        // Sueldo y bonos vigentes en ESTE mes según los anexos aplicados.
        const contrato = Calc.contratoAlPeriodo(contratoDoc, filtroMes, filtroAnio);

        // Verificar si ya existe liquidación para este período
        // Misma clave que el modal (mes con o sin cero a la izquierda, período
        // mensual), contra las liquidaciones vigentes.
        const clave = clavePeriodoLiquidacion({ trabajadorId: trab.id, mes: filtroMes, anio: filtroAnio, tipoPeriodo: 'mensual' });
        const yaExiste = liquidacionesVigentes(liquidaciones).some(l => clavePeriodoLiquidacion(l) === clave);
        if (yaExiste) { omitidos++; continue; }

        // Crear borrador con datos base del contrato
        const borrador = {
          // Centro de costo y obra del mes (copia): ver snapshotCentroCosto.
          ...snapshotCentroCosto(trab),
          // Término dentro del mes (finiquito) que el contrato no refleja: se
          // fija en la liquidación para que el motor pague solo los días hasta
          // el término (la liquidación manda sobre el contrato en remDe).
          ...(() => {
            const termino = (trab.estado === 'finiquitado') ? terminoDe(trab) : '';
            return termino && termino <= ultimoMes && (!contrato.fechaFin || contrato.fechaFin > termino)
              ? { fechaFin: termino } : {};
          })(),
          trabajadorId: trab.id,
          contratoId: contrato.id,
          mes: filtroMes,
          anio: filtroAnio,
          tipoPeriodo: 'mensual',
          // Haberes desde contrato
          sueldoBase: contrato.sueldoBase || '0',
          bonoColacion: contrato.bonoColacion || '0',
          bonoMovilizacion: contrato.bonoMovilizacion || '0',
          bonoProduccion: contrato.bonoProduccion || '0',
          viaticos: contrato.viaticos || '0',
          horasExtra: '0',
          valorHoraExtra: contrato.valorHoraExtra || '0',
          otrosImponibles: '0',
          otrosNoImponibles: '0',
          // SIN diasTrabajados: así el motor los calcula desde las fechas del
          // contrato (ingresos y egresos a mitad de mes) y descuenta licencias
          // y ausencias registradas. Escribir '30' anulaba todo eso.
          // SIN anticipo: los anticipos salen de su propia colección.
          descuentoAdicional: '0',
          glosaDescuento: '',
          glosaAnticipo: '',
          estado: 'borrador',
          observaciones: 'Generado automáticamente — revisar antes de aprobar',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        await addDoc(collection(db, 'empresas', empresaId, 'remuneraciones'), borrador);
        creados++;
      } catch (e) { errores++; console.error(e); }
    }

    setResultadoGen({ creados, omitidos, errores, sinContrato });
    setGenerando(false);
    load(); // Recargar tabla
  };

  // ── Aprobar borradores del período ──
  // Los borradores no se pagan ni se declaran: primero alguien los revisa.
  // Esto los pasa a 'pendiente' (listos para pagar) de una vez.
  const aprobarBorradores = async () => {
    const lista = borradoresPeriodo;
    if (!lista.length) return;
    if (!window.confirm(`¿Aprobar ${lista.length} borrador${lista.length > 1 ? 'es' : ''} de ${MESES[parseInt(filtroMes) - 1]} ${filtroAnio}?\n\nQuedan como "Pendiente" y entran a la nómina de pago, Previred y el libro de remuneraciones. Revisa antes los casos especiales del mes.`)) return;
    setAprobando(true);
    try {
      await Promise.all(lista.map(l => updateDoc(doc(db, 'empresas', empresaId, 'remuneraciones', l.id), {
        estado: 'pendiente',
        // Se congelan los parámetros con que se aprobó, como hace el modal.
        ...(l._calc?.parametros ? { parametros: l._calc.parametros } : {}),
        aprobadoEn: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      })));
      load();
    } catch (e) { alert('No se pudieron aprobar todos: ' + e.message); }
    setAprobando(false);
  };
  const enriquecidas = liquidaciones.map(l => {
    const trabajador = trabajadores.find(t => t.id === l.trabajadorId);
    const contrato = contratos.find(c => c.id === l.contratoId);
    const extras = extrasDelPeriodo(ctx, l.trabajadorId, l.mes, l.anio, { trabajador, contrato });
    const calc = contrato ? liquidacionDe(trabajador, contrato, l, extras) : null;
    return {
      ...l, _trabajador: trabajador, _contrato: contrato, _calc: calc,
      _extras: extras,
      _anticipoReg: extras.anticiposRegistrados, _ausenciaReg: extras.ausenciasRegistradas,
      // Una liquidación reemplazada sigue en la tabla como registro de lo que
      // se transfirió, pero marcada: ya no es la cifra vigente del mes.
      _reemplazada: fueReliquidada(l, liquidaciones),
      _esReliq: l.tipo === 'reliquidacion',
    };
  });

  const filtradas = enriquecidas.filter(l => {
    const q = busqueda.toLowerCase();
    const nombre = `${l._trabajador?.nombre || ''} ${l._trabajador?.apellidoPaterno || ''}`.toLowerCase();
    return (
      (!filtroMes || l.mes === filtroMes) &&
      (!filtroAnio || l.anio === filtroAnio) &&
      (!filtroEmpresa || l._contrato?.empresa === filtroEmpresa) &&
      (!q || nombre.includes(q) || l._trabajador?.rut?.includes(busqueda))
    );
  });

  const totalPag = Math.ceil(filtradas.length / POR_PAGINA);
  const paginadas = filtradas.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  // Stats del período filtrado
  const totalImponible = filtradas.reduce((s, l) => s + (l._calc?.imponible || 0), 0);
  const totalLiquido = filtradas.reduce((s, l) => s + (l._calc?.liquidoFinal || 0), 0);
  const borradoresPeriodo = filtradas.filter(l => esBorrador(l) && !l._reemplazada);
  const totalDescuentos = filtradas.reduce((s, l) => s + (l._calc?.totalDescuentos || 0), 0);
  const pendientes = filtradas.filter(l => l.estado === 'pendiente').length;

  const stats = [
    { label: 'Liquidaciones', value: filtradas.length, color: 'text-cuaderno-tinta', mono: false },
    { label: 'Total imponible', value: `$${totalImponible.toLocaleString('es-CL')}`, color: 'text-cuaderno-tinta', mono: true },
    { label: 'Total cotizaciones', value: `$${totalDescuentos.toLocaleString('es-CL')}`, color: 'text-cuaderno-roja', mono: true },
    { label: 'Total líquido', value: `$${totalLiquido.toLocaleString('es-CL')}`, color: 'text-cuaderno-verde', mono: true },
  ];

  // Previred: el archivo de 105 campos vive en su propia sección, con
  // validación previa. Antes este botón llamaba a una función que no existía
  // (`generarTXTPrevired` no se exporta desde pdfs.jsx) y fallaba al hacer clic.
  const navigatePrevired = useNavigate();
  const exportarPrevired = () => navigatePrevired('/rrhh/previred_avanzado');

  // Export Excel simple (CSV)
  const exportarExcel = () => {
    const header = 'RUT;TRABAJADOR;MES;AÑO;EMPRESA;CARGO;SUELDO BASE;BASE IMPONIBLE;AFP;SALUD;SIS;CESANTIA;TOTAL DESC.;NO IMPONIBLE;LIQUIDO;ESTADO\n';
    const rows = filtradas.map(l => {
      const c = l._calc;
      return [
        l._trabajador?.rut || '',
        `${l._trabajador?.apellidoPaterno || ''} ${l._trabajador?.nombre || ''}`,
        MESES[parseInt(l.mes) - 1] || l.mes, l.anio,
        l._contrato?.empresa || '',
        l._contrato?.cargo || '',
        c?.base || 0, c?.imponible || 0,
        c?.afpM || 0, c?.salM || 0, c?.sisM || 0, c?.cesM || 0,
        c?.totalDescuentos || 0, c?.noImponible || 0, c?.liquidoFinal || 0,
        l.estado || 'pendiente',
      ].join(';');
    }).join('\n');
    const blob = new Blob(['\uFEFF' + header + rows], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `Nomina_${filtroAnio}_${MESES[parseInt(filtroMes) - 1] || filtroMes}.csv`;
    a.click(); URL.revokeObjectURL(url);
  };

  return (
    <>
      {/* Stats del período */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        {stats.map(({ label, value, color, mono }) => (
          <div key={label} className="rounded-md px-5 py-4" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
            <p className="text-[14px] text-cuaderno-grafito ">{label}</p>
            <p className={`${mono ? 'text-[24px]' : 'text-[32px]'} ${color} mt-1 leading-tight`}>{value}</p>
          </div>
        ))}
      </div>

      {/* Banner resultado generación masiva */}
      {resultadoGen && (
        <div className={`flex items-center justify-between gap-3 rounded-md px-5 py-3 mb-3 border ${resultadoGen.errores > 0 ? 'bg-cuaderno-durazno/60 border-cuaderno-columna' : 'bg-cuaderno-menta/60 border-cuaderno-columna'}`}>
          <div className="flex items-center gap-3">
            <span className="text-[22px]">{resultadoGen.errores > 0 ? '' : ''}</span>
            <div>
              <p className="text-[16px] text-cuaderno-tinta">Nómina generada — {MESES[parseInt(filtroMes) - 1]} {filtroAnio}</p>
              <p className="text-[14px] text-cuaderno-grafito mt-0.5">
                <span className="text-cuaderno-verde ">{resultadoGen.creados} borradores creados</span>
                {resultadoGen.omitidos > 0 && <span className="ml-2 text-cuaderno-grafito">{resultadoGen.omitidos} omitidos ({resultadoGen.omitidos - (resultadoGen.sinContrato || 0)} ya existían · {resultadoGen.sinContrato || 0} sin contrato en el período)</span>}
                {resultadoGen.errores > 0 && <span className="ml-2 text-cuaderno-roja ">{resultadoGen.errores} errores</span>}
              </p>
            </div>
          </div>
          <button onClick={() => setResultadoGen(null)} className="text-cuaderno-grafito hover:text-cuaderno-tinta text-[20px]">×</button>
        </div>
      )}

      {/* Indicadores del período: si no se pudieron cargar, el impuesto y los
          topes se están calculando con valores de respaldo y hay que saberlo. */}
      {!ind.cargando && (!ind.utmCargada || !ind.ufFinCargada) && (
        <div className="flex items-start gap-3 bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-5 py-3 mb-3">
          <span className="text-[20px]"></span>
          <div>
            <p className="text-[16px] text-cuaderno-roja">
              {MESES[parseInt(filtroMes) - 1]} {filtroAnio}: {!ind.utmCargada ? 'UTM' : ''}{!ind.utmCargada && !ind.ufFinCargada ? ' y ' : ''}{!ind.ufFinCargada ? 'UF de fin de mes' : ''} sin cargar
            </p>
            <p className="text-[14px] text-cuaderno-roja mt-0.5 leading-snug">
              El impuesto único y los topes imponibles se están calculando con valores de respaldo. No pagues
              ni declares este período hasta que se carguen (se intentan traer solos desde mindicador.cl; si
              el mes aún no termina, la UF del último día puede no estar publicada todavía).
            </p>
          </div>
        </div>
      )}

      {/* Borradores por aprobar */}
      {borradoresPeriodo.length > 0 && (
        <div className="flex items-center justify-between gap-3 bg-cuaderno-papel border border-cuaderno-renglon rounded-md px-5 py-3 mb-3">
          <p className="text-[16px] text-cuaderno-tinta">
            <strong>{borradoresPeriodo.length} borrador{borradoresPeriodo.length > 1 ? 'es' : ''}</strong> sin aprobar.
            <span className="text-cuaderno-grafito"> No entran a la nómina de pago, Previred ni el libro hasta aprobarlos.</span>
          </p>
          <button onClick={aprobarBorradores} disabled={aprobando}
            className="px-4 py-2 rounded-md text-[14px] bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja disabled:opacity-40 whitespace-nowrap">
            {aprobando ? 'Aprobando…' : 'Aprobar borradores'}
          </button>
        </div>
      )}

      {/* Alerta pendientes */}
      {pendientes > 0 && (
        <div className="flex items-center gap-3 bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-5 py-3 mb-5">
          <svg className="w-5 h-5 text-cuaderno-margen flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <p className="text-[16px] text-cuaderno-margen">{pendientes} liquidación{pendientes > 1 ? 'es' : ''} pendiente{pendientes > 1 ? 's' : ''} de pago en el período seleccionado</p>
        </div>
      )}

      {/* Tabla */}
      <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>

        {/* Header */}
        <div className="px-5 py-4 flex items-center justify-between" style={{ background: "#F5F8EF" }}>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-cuaderno-hoja rounded-md flex items-center justify-center flex-shrink-0">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
            </div>
            <div>
              <h2 className="text-[18px] text-cuaderno-tinta flex items-center gap-2">
                Liquidaciones de Sueldo
                <span className="text-[14px] text-cuaderno-tinta px-2">{filtradas.length}</span>
              </h2>
              <p className="text-[14px] text-cuaderno-grafito mt-0.5">Art. 54 CT · Previred · Cotizaciones previsionales</p>
            </div>
          </div>
          <button onClick={() => setItemsPago(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 text-[16px] rounded-md transition-all active:scale-95"
            style={{ background: "transparent", color: "#1F2B45", border: "1px solid #A9C29C" }}>
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M7 7h.01M7 3h5a1.99 1.99 0 011.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.99 1.99 0 013 12V7a4 4 0 014-4z" /></svg>
            Ítems de pago
          </button>
          <button onClick={() => setCargaMasiva(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 text-[16px] rounded-md transition-all active:scale-95"
            style={{ background: "transparent", color: "#1F2B45", border: "1px solid #A9C29C" }}>
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 10h16M4 14h10M4 18h10" /></svg>
            Carga masiva
          </button>
          <button onClick={openNew} className="flex items-center gap-1.5 px-4 py-2 text-[16px] rounded-md transition-all active:scale-95" style={{ background: "transparent", color: "#1F2B45", border: "1px solid #A9C29C" }}>
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
            Nueva Liquidación
          </button>
          <button onClick={generarNominaMasiva} disabled={generando}
            className="flex items-center gap-1.5 px-4 py-2 text-[16px] rounded-md transition-all active:scale-95 disabled:opacity-50"
            style={{ background: "rgba(47,107,79,0.2)", color: "#2F6B4F", border: "1px solid rgba(47,107,79,0.3)" }}>
            {generando
              ? <><span className="w-3.5 h-3.5 rounded-full border-2 border-cuaderno-tinta border-t-cuaderno-tinta animate-spin inline-block" /> Generando…</>
              : <><svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" /></svg> Generar Nómina</>
            }
          </button>
        </div>

        {/* Filtros + exportar */}
        <div className="px-5 py-3 border-b border-cuaderno-renglon flex flex-wrap gap-2 items-center bg-cuaderno-papel/50">
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta" value={filtroMes} onChange={e => { setFiltroMes(e.target.value); setPagina(1); }}>
            <option value="">Todos los meses</option>
            {MESES.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
          </select>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta" value={filtroAnio} onChange={e => { setFiltroAnio(e.target.value); setPagina(1); }}>
            {[2023, 2024, 2025, 2026].map(y => <option key={y}>{y}</option>)}
          </select>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta" value={filtroEmpresa} onChange={e => { setFiltroEmpresa(e.target.value); setPagina(1); }}>
            <option value="">Todas las empresas</option>
            {EMPRESAS.map(e => <option key={e}>{e}</option>)}
          </select>
          <div className="relative flex-1 min-w-[140px]">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /></svg>
            <input className="w-full pl-9 pr-4 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" placeholder="Buscar trabajador..." value={busqueda} onChange={e => { setBusqueda(e.target.value); setPagina(1); }} />
          </div>
          {/* Botones exportar */}
          <div className="flex gap-1.5 ml-auto">
            <button onClick={exportarPrevired} className="flex items-center gap-1.5 px-3 py-2 bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja text-[14px] rounded-md transition-colors">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
              Previred
            </button>
            <button onClick={() => generarPDFResumenNomina(filtradas.filter(l => l._calc), `${MESES[parseInt(filtroMes) - 1] || 'Todos'} ${filtroAnio}`)} className="flex items-center gap-1.5 px-3 py-2 bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja text-[14px] rounded-md transition-colors">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
              PDF Nómina
            </button>
            <button onClick={exportarExcel} className="flex items-center gap-1.5 px-3 py-2 bg-cuaderno-verde hover:bg-cuaderno-verde text-cuaderno-hoja text-[14px] rounded-md transition-colors">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
              Excel Nómina
            </button>
          </div>
        </div>

        {/* Tabla */}
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-8 h-8 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
          </div>
        ) : paginadas.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-cuaderno-grafito">
            <div className="w-14 h-14 rounded-md flex items-center justify-center mb-3" style={{ background: "rgba(31,43,69,0.06)", border: "1px solid rgba(31,43,69,0.1)" }}>
              <svg className="w-7 h-7 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" /></svg>
            </div>
            <p className=" text-[16px]">No hay liquidaciones para este período</p>
            <button onClick={openNew} className="mt-3 text-[16px] text-cuaderno-tinta hover:underline">+ Crear liquidación</button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px]">
              <thead>
                <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                  {['Trabajador', 'Período', 'Imponible', 'AFP', 'Salud', 'SIS+Ces.', 'No Imp.', 'Líquido', 'Estado', 'Acciones'].map(h => (
                    <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-cuaderno-renglon">
                {paginadas.map(row => {
                  const c = row._calc;
                  const ini = `${row._trabajador?.nombre?.[0] || ''}${row._trabajador?.apellidoPaterno?.[0] || ''}`;
                  const nombre = nombreTrabajador(row._trabajador) || '—';

                  // Dos avisos que antes solo se podían descubrir abriendo el
                  // PDF o el Archivo de Pago:
                  //   · AFP no reconocida → el motor aplica 11,37% por defecto
                  //     y el descuento queda mal. Es el caso de las fichas
                  //     importadas sin AFP.
                  //   · Sin datos bancarios → la persona queda fuera de la
                  //     nómina, así que nunca se marca como pagada y la
                  //     liquidación se queda en borrador para siempre.
                  const afpDudosa = c && !c.afpResuelta && !c.esPensionado;
                  const faltaBanco = row.estado !== 'pagado'
                    ? (lineaDePago({ trabajador: row._trabajador, monto: 1 }).faltan || null)
                    : null;
                  return (
                    <tr key={row.id} className="transition-colors" style={{}} onMouseEnter={e => e.currentTarget.style.background = "#DCD6F0"} onMouseLeave={e => e.currentTarget.style.background = ""}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-md flex items-center justify-center text-cuaderno-tinta text-[14px] flex-shrink-0" style={{ background: "#F5F8EF", boxShadow: "none" }}>{ini}</div>
                          <div>
                            <p className=" text-cuaderno-tinta text-[16px]">{nombre}</p>
                            {afpDudosa ? (
                              <p className="text-[14px] text-cuaderno-margen"
                                title="La ficha no tiene una AFP reconocida, así que se está aplicando la tasa por defecto de 11,37%. Corrige la AFP en la ficha del trabajador y vuelve a emitir.">
                                AFP sin definir — 11,37% por defecto
                              </p>
                            ) : (
                              <p className="text-[14px] text-cuaderno-grafito">{row._trabajador?.afp || '—'}</p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{labelPeriodo(row)}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{c ? `$${c.imponible.toLocaleString('es-CL')}` : '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-roja">-{c ? `$${c.afpM.toLocaleString('es-CL')}` : '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-roja">-{c ? `$${c.salM.toLocaleString('es-CL')}` : '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-roja">-{c ? `$${(c.sisM + c.cesM).toLocaleString('es-CL')}` : '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{c && c.noImponible ? `$${c.noImponible.toLocaleString('es-CL')}` : '—'}</td>
                      <td className="px-4 py-3">
                        {c ? (() => {
                          // UTM del período liquidado. Con UTM_DEFAULT, una
                          // liquidación de un mes pasado calculaba el impuesto
                          // con la UTM de hoy y el líquido de la tabla no
                          // coincidía con el del PDF ni con el transferido.
                          // El IUT ya viene del motor, con la UTM efectiva del
                          // documento: es el mismo número del PDF y del pago.
                          const liqReal = c.liquidoFinal;
                          return <span className=" text-cuaderno-verde text-[16px]">${liqReal.toLocaleString('es-CL')}</span>;
                        })() : <span>—</span>}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1 items-start">
                          <span className={`inline-flex px-2 py-0.5 rounded-full text-[13px] ${row.estado === 'pagado' ? 'bg-cuaderno-menta text-cuaderno-verde' :
                            row.estado === 'borrador' ? 'bg-cuaderno-papel text-cuaderno-grafito' :
                              'bg-cuaderno-durazno text-cuaderno-margen'
                            }`}>
                            {row.estado === 'pagado' ? 'Pagado' : row.estado === 'borrador' ? 'Borrador' : 'Pendiente'}
                          </span>
                          {faltaBanco && (
                            <span className="inline-flex px-2 text-[13px] text-cuaderno-margen resaltado resaltado-durazno"
                              title={`Queda fuera de la nómina bancaria porque falta: ${faltaBanco.join(', ')}. Por eso no se marca como pagada. Completa los datos en la ficha del trabajador.`}>
                              Falta {faltaBanco[0]}
                            </span>
                          )}
                          {row._reemplazada && (
                            <span className="inline-flex px-2 text-[13px] text-cuaderno-grafito"
                              title="Reemplazada por una reliquidación: no cuenta en los totales del mes">
                              Reliquidada
                            </span>
                          )}
                          {row._esReliq && (
                            <span className="inline-flex px-2 text-[13px] text-cuaderno-tinta resaltado resaltado-lavanda">
                              Reliquidación
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          <button onClick={() => generarPDFLiquidacion(row, row._trabajador, row._contrato, { empresa, ...row._extras })} className="p-1.5 bg-cuaderno-menta/60 hover:bg-cuaderno-menta text-cuaderno-verde rounded-md transition-colors" title="Descargar liquidación PDF">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                          </button>
                          <button onClick={() => openEdit(row)} className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors" title="Editar">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                          </button>
                          {/* Reliquidar: solo sobre un mes ya pagado que no
                              haya sido reliquidado antes. Una reliquidación no
                              se reliquida — se corrige encima de ella. */}
                          {row.estado === 'pagado' && !row._reemplazada && !row._esReliq && (
                            <button onClick={() => setReliq({ original: row })}
                              className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors"
                              title="Reliquidar este período">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                            </button>
                          )}
                          {row._esReliq && row.estado !== 'pagado' && (
                            <button onClick={() => setReliq({ editData: row })}
                              className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors"
                              title="Editar reliquidación">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                            </button>
                          )}
                          <button onClick={() => setConfirm(row)} className="p-1.5 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-colors" title="Eliminar">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Paginación */}
        {totalPag > 1 && (
          <div className="px-5 py-3 border-t border-cuaderno-renglon flex items-center justify-between bg-cuaderno-papel/40">
            <p className="text-[14px] text-cuaderno-grafito ">
              Mostrando {(pagina - 1) * POR_PAGINA + 1}–{Math.min(pagina * POR_PAGINA, filtradas.length)} de <strong>{filtradas.length}</strong>
            </p>
            <div className="flex gap-1">
              <button disabled={pagina === 1} onClick={() => setPagina(p => p - 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md transition-all">← Ant</button>
              <button disabled={pagina === totalPag} onClick={() => setPagina(p => p + 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md transition-all">Sig →</button>
            </div>
          </div>
        )}
      </div>

      <LiquidacionModal isOpen={modal} onClose={() => setModal(false)} editData={editData} trabajadores={trabajadores} contratos={contratos} onSaved={load} />
      <ItemsPagoModal isOpen={itemsPago} onClose={() => setItemsPago(false)} />
      <ReliquidacionModal
        isOpen={!!reliq}
        onClose={() => setReliq(null)}
        original={reliq?.original}
        editData={reliq?.editData}
        trabajador={(reliq?.original || reliq?.editData)?._trabajador}
        contrato={(reliq?.original || reliq?.editData)?._contrato}
        anticiposRegistrados={(reliq?.original || reliq?.editData)?._extras?.anticiposRegistrados}
        licenciasRegistradas={(reliq?.original || reliq?.editData)?._extras?.licenciasRegistradas}
        ausenciasRegistradas={(reliq?.original || reliq?.editData)?._extras?.ausenciasRegistradas}
        onSaved={load}
      />
      <CargaMasivaModal
        isOpen={cargaMasiva}
        onClose={() => setCargaMasiva(false)}
        trabajadores={trabajadores}
        contratos={contratos}
        liquidaciones={liquidaciones}
        mes={filtroMes}
        anio={filtroAnio}
        onSaved={load}
      />
      {confirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={() => setConfirm(null)} />
          <div className="relative bg-cuaderno-hoja rounded-md p-6 max-w-sm w-full">
            <div className="w-12 h-12 rounded-md flex items-center justify-center mx-auto mb-3" style={{ background: "rgba(163,48,42,0.1)", border: "1px solid rgba(163,48,42,0.2)" }}>
              <svg className="w-6 h-6 text-cuaderno-roja" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
            </div>
            <h3 className="text-[18px] text-cuaderno-tinta text-center">¿Eliminar liquidación?</h3>
            <p className="text-[16px] text-cuaderno-grafito text-center mt-1 mb-5">Esta acción no se puede deshacer.</p>
            <div className="flex gap-3">
              <button onClick={() => setConfirm(null)} className="flex-1 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta rounded-md text-[16px]">Cancelar</button>
              <button onClick={handleDelete} className="flex-1 py-2.5 text-cuaderno-tinta rounded-md text-[16px]" style={{ background: "#F5F8EF", boxShadow: "none" }}>Eliminar</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function FiniquitosSection() {
  const { empresaId } = useEmpresa();
  const [finiquitos, setFiniquitos] = useState([]);
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [remuneraciones, setRemuneraciones] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [editData, setEditData] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busqueda, setBusqueda] = useState('');
  const [filtroCausal, setFiltroCausal] = useState('');
  const [filtroEstado, setFiltroEstado] = useState('');
  const [pagina, setPagina] = useState(1);
  const POR_PAGINA = 10;

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [fSnap, tSnap, cSnap, rSnap] = await Promise.all([
        getDocs(query(collection(db, 'empresas', empresaId, 'finiquitos'), orderBy('createdAt', 'desc'))),
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        getDocs(collection(db, 'empresas', empresaId, 'remuneraciones')),
      ]);
      setFiniquitos(fSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setTrabajadores(tSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setRemuneraciones(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch { setFiniquitos([]); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  const handleDelete = async () => {
    try { await deleteDoc(doc(db, 'empresas', empresaId, 'finiquitos', confirm.id)); load(); }
    catch (e) { alert('Error: ' + e.message); }
    setConfirm(null);
  };

  const enriquecidos = finiquitos.map(f => {
    const trabajador = trabajadores.find(t => t.id === f.trabajadorId);
    const contrato = contratos.find(c => c.id === f.contratoId);
    const calc = f.fechaTermino && f.ultimaRemuneracion
      ? calcularFiniquito(f, contrato, trabajador) : null;
    return { ...f, _trabajador: trabajador, _contrato: contrato, _calc: calc };
  });

  const filtrados = enriquecidos.filter(f => {
    const q = busqueda.toLowerCase();
    const nombre = `${f._trabajador?.nombre || ''} ${f._trabajador?.apellidoPaterno || ''}`.toLowerCase();
    return (
      (!q || nombre.includes(q) || f._trabajador?.rut?.includes(busqueda)) &&
      (!filtroCausal || f.causal === filtroCausal) &&
      (!filtroEstado || f.estadoFirma === filtroEstado)
    );
  });

  const totalPag = Math.ceil(filtrados.length / POR_PAGINA);
  const paginados = filtrados.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  const totalPagado = enriquecidos.reduce((s, f) => s + (f._calc?.totalFiniquito || 0), 0);
  // Ya no es un KPI, pero sigue alimentando la alerta de abajo: un finiquito
  // sin ratificar ante ministro de fe es exigible de vuelta por el trabajador
  // (Art. 177 CT), así que avisar sí corresponde — ocupar un KPI permanente, no.
  const pendientesFirma = finiquitos.filter(f => f.estadoFirma === 'pendiente').length;

  // ── KPIs orientados a decisión ──
  //
  // Antes eran "Pendientes firma" y "Ratificados": dos contadores de trámite
  // que no cambian ninguna decisión y que la mayor parte del tiempo están en
  // cero. Lo que sí sirve es cuánto está costando la salida de gente y si la
  // cosa se está acelerando, porque eso es lo que se mira antes de aprobar la
  // próxima desvinculación.
  const mesDe = (f) => String(f.fechaTermino || '').slice(0, 7);
  const hoy = new Date();
  const keyMes = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const mesActual   = keyMes(hoy);
  const mesAnterior = keyMes(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1));

  const delMes      = enriquecidos.filter(f => mesDe(f) === mesActual);
  const delAnterior = enriquecidos.filter(f => mesDe(f) === mesAnterior);
  const costo = (lista) => lista.reduce((s, f) => s + (f._calc?.totalFiniquito || 0), 0);

  // El Art. 161 —necesidades de la empresa— es el único que obliga a pagar
  // indemnización por años de servicio, así que es el que encarece la salida.
  // Separarlo del resto dice dónde se va la plata.
  const porNecesidades = delMes.filter(f => String(f.causal || '').startsWith('161'));
  const costoNec = costo(porNecesidades);

  const variacion = delAnterior.length
    ? Math.round(((delMes.length - delAnterior.length) / delAnterior.length) * 100)
    : null;

  const stats = [
    {
      label: `Salidas este mes`,
      value: delMes.length,
      color: delMes.length > delAnterior.length ? 'text-cuaderno-roja' : 'text-cuaderno-tinta',
      mono: false,
      hint: variacion === null
        ? `${delAnterior.length} el mes anterior`
        : `${variacion >= 0 ? '+' : ''}${variacion}% vs mes anterior (${delAnterior.length})`,
    },
    {
      label: 'Costo del mes',
      value: `$${costo(delMes).toLocaleString('es-CL')}`,
      color: 'text-cuaderno-tinta', mono: true,
      hint: `$${costo(delAnterior).toLocaleString('es-CL')} el mes anterior`,
    },
    {
      label: 'Por necesidades (Art. 161)',
      value: porNecesidades.length,
      color: porNecesidades.length > 0 ? 'text-cuaderno-margen' : 'text-cuaderno-grafito',
      mono: false,
      hint: costoNec > 0
        ? `$${costoNec.toLocaleString('es-CL')} en indemnizaciones`
        : 'sin indemnización por años de servicio',
    },
    {
      label: 'Total pagado histórico',
      value: `$${totalPagado.toLocaleString('es-CL')}`,
      color: 'text-cuaderno-tinta', mono: true,
      hint: `${finiquitos.length} finiquito${finiquitos.length === 1 ? '' : 's'} en total`,
    },
  ];

  const estadoFirmaBadge = {
    pendiente: 'bg-cuaderno-durazno text-cuaderno-margen',
    firmado: 'bg-cuaderno-papel text-cuaderno-tinta',
    ratificado: 'bg-cuaderno-menta text-cuaderno-verde',
  };

  const causalCorta = (cod) => {
    const m = { '159-1': 'Mutuo acuerdo', '159-2': 'Renuncia', '159-4': 'Vto. plazo', '159-5': 'Fin obra', '161': 'Nec. empresa' };
    return m[cod] || cod;
  };

  return (
    <>
      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        {stats.map(({ label, value, color, mono, hint }) => (
          <div key={label} className="rounded-md px-5 py-4" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
            <p className="text-[14px] text-cuaderno-grafito ">{label}</p>
            <p className={`${mono ? 'text-[24px]' : 'text-[32px]'} ${color} mt-1 leading-tight`}>{value}</p>
            {/* Un número solo no dice si está bien o mal. La comparación sí. */}
            {hint && <p className="text-[14px] text-cuaderno-grafito mt-1 leading-snug">{hint}</p>}
          </div>
        ))}
      </div>

      {/* Alerta pendientes */}
      {pendientesFirma > 0 && (
        <div className="flex items-start gap-3 bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-5 py-4 mb-5">
          <svg className="w-5 h-5 text-cuaderno-margen mt-0.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
          <div>
            <p className="text-[16px] text-cuaderno-margen">{pendientesFirma} finiquito{pendientesFirma > 1 ? 's' : ''} pendiente{pendientesFirma > 1 ? 's' : ''} de firma y/o ratificación</p>
            <p className="text-[14px] text-cuaderno-margen mt-0.5">Art. 177 CT: sin ratificación ante ministro de fe, el finiquito no extingue las acciones del trabajador.</p>
          </div>
        </div>
      )}

      {/* Tabla */}
      <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
        <div className="px-5 py-4 flex items-center justify-between" style={{ background: "#F5F8EF" }}>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-cuaderno-hoja rounded-md flex items-center justify-center flex-shrink-0">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            </div>
            <div>
              <h2 className="text-[18px] text-cuaderno-tinta flex items-center gap-2">
                Finiquitos
                <span className="text-[14px] text-cuaderno-tinta px-2">{filtrados.length}</span>
              </h2>
              <p className="text-[14px] text-cuaderno-grafito mt-0.5">Art. 159–163 · Art. 177 CT · Ratificación ministro de fe</p>
            </div>
          </div>
          <button onClick={() => { setEditData(null); setModal(true); }} className="flex items-center gap-1.5 px-4 py-2 text-[16px] rounded-md transition-all active:scale-95" style={{ background: "transparent", color: "#1F2B45", border: "1px solid #A9C29C" }}>
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
            Nuevo Finiquito
          </button>
        </div>

        {/* Filtros */}
        <div className="px-5 py-3 border-b flex flex-wrap gap-2" style={{ borderColor: "rgba(31,43,69,0.05)", background: "rgba(220,214,240,0.8)" }}>
          <div className="relative flex-1 min-w-[150px]">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /></svg>
            <input className="w-full pl-9 pr-4 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" placeholder="Buscar trabajador..." value={busqueda} onChange={e => { setBusqueda(e.target.value); setPagina(1); }} />
          </div>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta" value={filtroCausal} onChange={e => { setFiltroCausal(e.target.value); setPagina(1); }}>
            <option value="">Todas las causales</option>
            {CAUSALES_TERMINO.map(c => <option key={c.codigo} value={c.codigo}>{c.label.split('—')[1]?.trim() || c.label}</option>)}
          </select>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta" value={filtroEstado} onChange={e => { setFiltroEstado(e.target.value); setPagina(1); }}>
            <option value="">Todos los estados</option>
            <option value="pendiente">Pendiente</option>
            <option value="firmado">Firmado</option>
            <option value="ratificado">Ratificado</option>
          </select>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-8 h-8 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
          </div>
        ) : paginados.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-cuaderno-grafito">
            <div className="w-14 h-14 rounded-md flex items-center justify-center mb-3" style={{ background: "rgba(31,43,69,0.06)", border: "1px solid rgba(31,43,69,0.1)" }}>
              <svg className="w-7 h-7 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
            </div>
            <p className=" text-[16px]">No hay finiquitos{busqueda || filtroCausal || filtroEstado ? ' para estos filtros' : ''}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[850px]">
              <thead>
                <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                  {['Trabajador', 'Causal', 'F. Término', 'Antigüedad', 'Feriado', 'Indemnización', 'Total', 'Estado', 'Acciones'].map(h => (
                    <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-cuaderno-renglon">
                {paginados.map(row => {
                  const ini = `${row._trabajador?.nombre?.[0] || ''}${row._trabajador?.apellidoPaterno?.[0] || ''}`;
                  const nombre = `${row._trabajador?.nombre || ''} ${row._trabajador?.apellidoPaterno || ''}`.trim() || '—';
                  const c = row._calc;
                  return (
                    <tr key={row.id} className="transition-colors" style={{}} onMouseEnter={e => e.currentTarget.style.background = "#DCD6F0"} onMouseLeave={e => e.currentTarget.style.background = ""}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-md bg-cuaderno-tinta flex items-center justify-center text-cuaderno-hoja text-[14px] flex-shrink-0">{ini}</div>
                          <div>
                            <p className=" text-cuaderno-tinta text-[16px]">{nombre}</p>
                            <p className="text-[14px] text-cuaderno-grafito">{row._trabajador?.rut || '—'}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-[14px] text-cuaderno-tinta px-2">{causalCorta(row.causal)}</span>
                      </td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{row.fechaTermino || '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{c ? `${c.anios}a ${c.meses}m` : '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{c ? `$${c.totalFeriado.toLocaleString('es-CL')}` : '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{c && (c.tieneIndemnizacion || c.tieneIndemObra) ? `$${(c.indemMonto + (c.indemObraMonto || 0)).toLocaleString('es-CL')}` : <span className="text-cuaderno-grafito font-normal">—</span>}</td>
                      <td className="px-4 py-3"><span className=" text-cuaderno-verde text-[16px]">{c ? `$${c.totalFiniquito.toLocaleString('es-CL')}` : '—'}</span></td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1 items-start">
                          <span className={`inline-flex px-2 py-0.5 rounded-full text-[13px] ${estadoFirmaBadge[row.estadoFirma || 'pendiente']}`}>
                            {row.estadoFirma || 'pendiente'}
                          </span>
                          {row.estado && (
                            <span className={`text-[13px] ${row.estado === 'anulado' ? 'text-cuaderno-roja line-through' : 'text-cuaderno-grafito'}`}>
                              {row.estado}
                            </span>
                          )}
                          {row.evidenciaFirma?.url && (
                            <a href={row.evidenciaFirma.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] text-cuaderno-tinta hover:underline" title={`Evidencia ${row.evidenciaFirma.tipo === 'dt' ? 'DT' : 'notaría'}`}>
                              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
                              Evidencia
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          <button onClick={() => generarPDFFiniquito(row, row._trabajador, row._contrato)} className="p-1.5 bg-cuaderno-menta/60 hover:bg-cuaderno-menta text-cuaderno-verde rounded-md transition-colors" title="Descargar PDF finiquito">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                          </button>
                          <button onClick={() => { setEditData(row); setModal(true); }} className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors" title="Editar">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                          </button>
                          <button onClick={() => setConfirm(row)} className="p-1.5 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-colors" title="Eliminar">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {totalPag > 1 && (
          <div className="px-5 py-3 border-t border-cuaderno-renglon flex items-center justify-between bg-cuaderno-papel/40">
            <p className="text-[14px] text-cuaderno-grafito ">Mostrando {(pagina - 1) * POR_PAGINA + 1}–{Math.min(pagina * POR_PAGINA, filtrados.length)} de <strong>{filtrados.length}</strong></p>
            <div className="flex gap-1">
              <button disabled={pagina === 1} onClick={() => setPagina(p => p - 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md transition-all">← Ant</button>
              <button disabled={pagina === totalPag} onClick={() => setPagina(p => p + 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md transition-all">Sig →</button>
            </div>
          </div>
        )}
      </div>

      <FiniquitoModal isOpen={modal} onClose={() => setModal(false)} editData={editData} trabajadores={trabajadores} contratos={contratos} remuneraciones={remuneraciones} finiquitos={finiquitos} onSaved={load} />
      {confirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={() => setConfirm(null)} />
          <div className="relative bg-cuaderno-hoja rounded-md p-6 max-w-sm w-full">
            <div className="w-12 h-12 rounded-md flex items-center justify-center mx-auto mb-3" style={{ background: "rgba(163,48,42,0.1)", border: "1px solid rgba(163,48,42,0.2)" }}>
              <svg className="w-6 h-6 text-cuaderno-roja" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
            </div>
            <h3 className="text-[18px] text-cuaderno-tinta text-center">¿Eliminar finiquito?</h3>
            <p className="text-[16px] text-cuaderno-grafito text-center mt-1 mb-5">Esta acción no se puede deshacer.</p>
            <div className="flex gap-3">
              <button onClick={() => setConfirm(null)} className="flex-1 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta rounded-md text-[16px]">Cancelar</button>
              <button onClick={handleDelete} className="flex-1 py-2.5 text-cuaderno-tinta rounded-md text-[16px]" style={{ background: "#F5F8EF", boxShadow: "none" }}>Eliminar</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
// ═══════════════════════════════════════════════════════
// PANEL PORTAL TRABAJADORES — Crear cuentas Firebase Auth
// ═══════════════════════════════════════════════════════
function PortalTrabajadoresPanel({ trabajadores }) {
  const { empresaId } = useEmpresa();
  const [resultados, setResultados] = useState([]); // [{ nombre, rut, email, estado: 'ok'|'existe'|'error', msg }]
  const [procesando, setProcesando] = useState(false);
  const [progreso, setProgreso] = useState(0);
  const [seleccion, setSeleccion] = useState([]); // ids de trabajadores seleccionados
  const [busqueda, setBusqueda] = useState('');
  const [mostrarLog, setMostrarLog] = useState(false);

  function rutToEmail(rut) {
    return rut.replace(/[^0-9kK]/gi, '').toLowerCase() + '@trabajador.app';
  }
  function rutToPass(rut) {
    return rut.replace(/[^0-9kK]/gi, '').toLowerCase();
  }

  const activosFiltrados = trabajadores
    .filter(t => t.estado === 'activo' || !t.estado)
    .filter(t => {
      const q = busqueda.toLowerCase();
      return !q || `${t.nombre} ${t.apellidoPaterno} ${t.rut || ''}`.toLowerCase().includes(q);
    });

  const todosSeleccionados = activosFiltrados.length > 0 &&
    activosFiltrados.every(t => seleccion.includes(t.id));

  function toggleTodos() {
    if (todosSeleccionados) {
      setSeleccion(s => s.filter(id => !activosFiltrados.find(t => t.id === id)));
    } else {
      setSeleccion(s => [...new Set([...s, ...activosFiltrados.map(t => t.id)])]);
    }
  }

  function toggleUno(id) {
    setSeleccion(s => s.includes(id) ? s.filter(x => x !== id) : [...s, id]);
  }

  async function crearCuentas() {
    if (!seleccion.length) { alert('Selecciona al menos un trabajador.'); return; }
    if (!window.confirm(`¿Crear cuentas de portal para ${seleccion.length} trabajador(es)? La contraseña inicial será el RUT sin puntos ni guión.`)) return;

    setProcesando(true);
    setMostrarLog(true);
    setResultados([]);
    setProgreso(0);

    const trabajadoresSeleccionados = trabajadores.filter(t => seleccion.includes(t.id));
    const logs = [];

    for (let i = 0; i < trabajadoresSeleccionados.length; i++) {
      const t = trabajadoresSeleccionados[i];
      const nombre = `${t.nombre} ${t.apellidoPaterno}`.trim();
      const email = rutToEmail(t.rut || '');
      const pass = rutToPass(t.rut || '');

      if (!t.rut || pass.length < 4) {
        logs.push({ nombre, rut: t.rut || '—', email, estado: 'error', msg: 'RUT inválido o muy corto' });
        setResultados([...logs]);
        setProgreso(Math.round(((i + 1) / trabajadoresSeleccionados.length) * 100));
        continue;
      }

      // Crear la cuenta en una app secundaria de Firebase para no
      // pisar la sesión del admin (createUserWithEmailAndPassword
      // inicia sesión automáticamente con la cuenta recién creada).
      const secondaryApp = initializeApp(firebaseConfig, `worker-account-${Date.now()}-${i}`);
      const secondaryAuth = getAuth(secondaryApp);
      await setPersistence(secondaryAuth, inMemoryPersistence);

      try {
        // Crear cuenta en Firebase Auth (app secundaria)
        const cred = await createUserWithEmailAndPassword(secondaryAuth, email, pass);
        const uid = cred.user.uid;
        await signOut(secondaryAuth);

        // 1. Crear perfil en /users/{uid} con rol 'trabajador' (lo usan las reglas
        //    de Firestore para validar acceso del portal a su propia data)
        await setDoc(doc(db, 'users', uid), {
          empresaId,
          role: 'trabajador',
          email,
          nombre,
          createdAt: serverTimestamp(),
        });
        // 2. Vincular uid al documento del trabajador
        await updateDoc(doc(db, 'empresas', empresaId, 'trabajadores', t.id), { portalUid: uid, portalEmail: email });
        // 3. Escribir índice uid→firestoreId para que el portal pueda leer el perfil
        //    (las reglas no permiten query sobre toda la colección desde el trabajador)
        await setDoc(doc(db, 'empresas', empresaId, 'trabajadores_portal', uid), {
          trabajadorDocId: t.id,
          rut: t.rut || '',
          email,
        });

        logs.push({ nombre, rut: t.rut, email, estado: 'ok', msg: `UID: ${uid.slice(0, 8)}...` });
      } catch (err) {
        if (err.code === 'auth/email-already-in-use') {
          logs.push({ nombre, rut: t.rut, email, estado: 'existe', msg: 'Cuenta ya existe' });
        } else {
          logs.push({ nombre, rut: t.rut, email, estado: 'error', msg: err.message });
        }
      } finally {
        await deleteApp(secondaryApp).catch(() => { });
      }

      setResultados([...logs]);
      setProgreso(Math.round(((i + 1) / trabajadoresSeleccionados.length) * 100));
      // Pequeña pausa para no saturar Firebase Auth
      await new Promise(r => setTimeout(r, 300));
    }

    setProcesando(false);
    setSeleccion([]);
  }

  const countOk = resultados.filter(r => r.estado === 'ok').length;
  const countExiste = resultados.filter(r => r.estado === 'existe').length;
  const countError = resultados.filter(r => r.estado === 'error').length;

  const estadoBadge = {
    ok: 'background:#CFE8D5;color:#2F6B4F',
    existe: 'background:#F7DCC4;color:#C9665A',
    error: 'background:#F5CFCB;color:#A3302A',
  };
  const estadoLabel = { ok: '✓ Creada', existe: '↩ Ya existe', error: '✗ Error' };

  return (
    <div style={{ padding: '0 0 24px' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ fontSize: 15, fontWeight: 400, color: '#1F2B45' }}>
            Portal Trabajadores
          </h3>
          <p style={{ fontSize: 15, color: '#5F635B', marginTop: 3, lineHeight: 1.5 }}>
            Crea cuentas de acceso al portal para que los trabajadores puedan marcar asistencia.<br />
            <span style={{ fontSize: 14 }}>Contraseña inicial = RUT sin puntos ni guión</span>
          </p>
        </div>
        {seleccion.length > 0 && !procesando && (
          <button
            onClick={crearCuentas}
            style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '10px 18px',
              background: '#F5F8EF',
              color: '#1F2B45', border: 'none', borderRadius: 10, fontWeight: 400,
              fontSize: 16, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2" /><circle cx="9" cy="7" r="4" /><line x1="19" y1="8" x2="19" y2="14" /><line x1="22" y1="11" x2="16" y2="11" /></svg>
            Crear {seleccion.length} cuenta{seleccion.length > 1 ? 's' : ''}
          </button>
        )}
      </div>

      {/* Barra de progreso */}
      {procesando && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, fontSize: 15, color: '#5F635B' }}>
            <span>Creando cuentas...</span>
            <span>{progreso}%</span>
          </div>
          <div style={{ height: 6, background: '#D6E1CE', borderRadius: 99, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${progreso}%`, background: '#F5F8EF', transition: 'width 0.3s', borderRadius: 99 }} />
          </div>
        </div>
      )}

      {/* Búsqueda */}
      <div style={{ position: 'relative', marginBottom: 12 }}>
        <svg style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#1F2B45' }} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /></svg>
        <input
          style={{ width: '100%', paddingLeft: 32, paddingRight: 12, paddingTop: 8, paddingBottom: 8, border: '1.5px solid #D6E1CE', borderRadius: 8, fontSize: 16, outline: 'none' }}
          placeholder="Buscar trabajador..."
          value={busqueda}
          onChange={e => setBusqueda(e.target.value)}
        />
      </div>

      {/* Tabla de selección */}
      <div style={{ border: '1px solid #D6E1CE', borderRadius: 12, overflow: 'hidden', marginBottom: 16 }}>
        {/* Cabecera */}
        <div style={{ display: 'grid', gridTemplateColumns: '36px 1fr 140px 80px', padding: '8px 14px', borderBottom: '1.5px solid #1F2B45' }}>
          <input type="checkbox" checked={todosSeleccionados} onChange={toggleTodos} style={{ cursor: 'pointer' }} />
          <span style={{ fontSize: 13, fontWeight: 400, textTransform: 'none', color: '#1F2B45' }}>Trabajador</span>
          <span style={{ fontSize: 13, fontWeight: 400, textTransform: 'none', color: '#1F2B45' }}>Email portal</span>
          <span style={{ fontSize: 13, fontWeight: 400, textTransform: 'none', color: '#1F2B45', textAlign: 'center' }}>Estado</span>
        </div>

        {activosFiltrados.length === 0 ? (
          <div style={{ padding: '24px', textAlign: 'center', color: '#1F2B45', fontSize: 16 }}>
            No hay trabajadores activos
          </div>
        ) : activosFiltrados.map(t => {
          const email = t.rut ? rutToEmail(t.rut) : '—';
          const tieneCta = !!t.portalUid;
          const nombre = `${t.nombre} ${t.apellidoPaterno}`.trim();
          const ini = `${t.nombre?.[0] || ''}${t.apellidoPaterno?.[0] || ''}`.toUpperCase();
          return (
            <div key={t.id}
              style={{
                display: 'grid', gridTemplateColumns: '36px 1fr 140px 80px',
                padding: '10px 14px', borderBottom: '1px solid #DCD6F0',
                alignItems: 'center', cursor: 'pointer',
                background: seleccion.includes(t.id) ? '#DCD6F0' : 'white',
                transition: 'background 0.1s',
              }}
              onClick={() => toggleUno(t.id)}
            >
              <input type="checkbox" checked={seleccion.includes(t.id)} onChange={() => toggleUno(t.id)}
                onClick={e => e.stopPropagation()} style={{ cursor: 'pointer' }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{
                  width: 28, height: 28, borderRadius: 8, flexShrink: 0,
                  background: '#F5F8EF',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: 'white', fontSize: 13, fontWeight: 400,
                }}>{ini}</div>
                <div>
                  <div style={{ fontSize: 16, fontWeight: 400, color: '#1F2B45' }}>{nombre}</div>
                  <div style={{ fontSize: 14, color: '#1F2B45' }}>{t.rut || '—'}</div>
                </div>
              </div>
              <span style={{ fontSize: 14, color: '#5F635B', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {email}
              </span>
              <div style={{ textAlign: 'center' }}>
                {tieneCta
                  ? <Resaltado color="menta" className="text-[15px]">activa</Resaltado>
                  : <span className="text-[15px] text-cuaderno-grafito">sin cuenta</span>
                }
              </div>
            </div>
          );
        })}
      </div>

      {/* Resumen estadísticas */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        {[
          { label: 'Total activos', value: trabajadores.filter(t => !t.estado || t.estado === 'activo').length, color: '#5F635B' },
          { label: 'Con cuenta', value: trabajadores.filter(t => t.portalUid).length, color: '#2F6B4F' },
          { label: 'Sin cuenta', value: trabajadores.filter(t => (!t.estado || t.estado === 'activo') && !t.portalUid).length, color: '#C9665A' },
        ].map(s => (
          <div key={s.label} style={{ flex: 1, minWidth: 100, background: '#F5F8EF', border: '1px solid #A9C29C', borderRadius: 6, padding: '10px 14px' }}>
            <div style={{ fontSize: 13, color: '#1F2B45', fontWeight: 400, textTransform: 'none', marginBottom: 3 }}>{s.label}</div>
            <div style={{ fontSize: 20, fontWeight: 400, color: s.color }}>{s.value}</div>
          </div>
        ))}
      </div>

      {/* Log de resultados */}
      {mostrarLog && resultados.length > 0 && (
        <div style={{ border: '1px solid #D6E1CE', borderRadius: 12, overflow: 'hidden' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderBottom: '1.5px solid #1F2B45' }}>
            <span style={{ fontSize: 15, fontWeight: 400, color: '#1F2B45' }}>
              Resultado — {countOk} creadas · {countExiste} ya existían · {countError} errores
            </span>
            <button onClick={() => setMostrarLog(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#1F2B45', fontSize: 18, lineHeight: 1 }}>×</button>
          </div>
          <div style={{ maxHeight: 260, overflowY: 'auto' }}>
            {resultados.map((r, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 160px 90px', padding: '9px 14px', borderBottom: '1px solid #DCD6F0', alignItems: 'center', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 400, color: '#1F2B45' }}>{r.nombre}</div>
                  <div style={{ fontSize: 14, color: '#1F2B45' }}>{r.email}</div>
                </div>
                <span style={{ fontSize: 14, color: '#5F635B', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.msg}</span>
                <span style={{
                  fontSize: 13, fontWeight: 400, padding: '2px 8px', borderRadius: 99, textAlign: 'center',
                  ...Object.fromEntries(estadoBadge[r.estado].split(';').map(s => { const [k, v] = s.split(':'); return [k.trim(), v?.trim()]; }).filter(([k]) => k))
                }}>{estadoLabel[r.estado]}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export { DashboardSection, TrabajadoresSection, ContratosSection, RemuneracionesSection, FiniquitosSection, PortalTrabajadoresPanel };