import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { db } from '../../lib/firebase';
import { useEmpresa } from '../../lib/useEmpresa';
import { collection, getDocs, doc, getDoc, query, orderBy } from 'firebase/firestore';
import * as Shared from './shared';
import * as Calc from './calculo';
import * as PDFs from './pdfs';
import * as Modals from './modals';
import FirmaContratoModal from './FirmaContratoModal';
import { ESTADOS_FIRMA, badgeFirma, esFirmadoCompleto } from './firma';
import { fechaISO } from '../../lib/fechas';

const { MESES, TIPOS_ANEXO } = Shared;
const { calcularAntiguedad, calcularLiquidacion, alertaVencimiento, labelPeriodo, exportarAsistenciaCSV } = Calc;
const { generarPDFContrato, generarPDFLiquidacion, generarPDFAnexo } = PDFs;
const { TrabajadorModal, AusenciaModal } = Modals;

// ── UI primitives ─────────────────────────────────────────────────────────────

function DataRow({ label, value, shade }) {
  if (value === null || value === undefined || value === '') return null;
  return (
    <div className={`flex items-start gap-4 px-5 py-2.5 ${shade ? 'bg-cuaderno-papel/60' : ''}`}>
      <span className="text-[16px] text-cuaderno-grafito shrink-0" style={{ width: 200 }}>{label}</span>
      <span className="text-[16px] text-cuaderno-tinta flex-1">{value}</span>
    </div>
  );
}

function Section({ title, icon, children, defaultOpen = true, actions }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-cuaderno-renglon last:border-0">
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen(o => !o)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(o => !o); } }}
        className="w-full flex items-center gap-2 py-3.5 px-5 text-left hover:bg-cuaderno-papel/60 transition-colors cursor-pointer"
      >
        <svg
          className={`w-4 h-4 text-cuaderno-grafito transition-transform flex-shrink-0 ${open ? '' : '-rotate-90'}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
        {icon && <span className="text-cuaderno-grafito">{icon}</span>}
        <span className=" text-cuaderno-tinta text-[18px]">{title}</span>
        {actions && <div className="ml-auto" onClick={e => e.stopPropagation()}>{actions}</div>}
      </div>
      <div
        className="border-t-2 border-cuaderno-columna"
        style={{ display: open ? 'block' : 'none' }}
      >
        <div className="divide-y divide-cuaderno-renglon">
          {children}
        </div>
      </div>
    </div>
  );
}

function LeftInfoRow({ icon, text, muted }) {
  return (
    <div className={`flex items-start gap-2.5 text-[16px] ${muted ? 'text-cuaderno-columna' : 'text-cuaderno-tinta'}`}>
      <span className="flex-shrink-0 mt-0.5 text-cuaderno-grafito">{icon}</span>
      <span className="leading-tight">{text}</span>
    </div>
  );
}

function LeftBtn({ onClick, children }) {
  return (
    <button
      onClick={onClick}
      className="w-full flex items-center gap-2.5 px-3 py-2 rounded-md border border-cuaderno-renglon text-[16px] text-cuaderno-tinta hover:bg-cuaderno-papel hover:border-cuaderno-columna transition-all text-left"
    >
      {children}
    </button>
  );
}

// ── SVG icon helpers ──────────────────────────────────────────────────────────
const Ico = {
  briefcase: <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>,
  grid:      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 10h16M4 14h16M4 18h16" /></svg>,
  phone:     <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" /></svg>,
  mail:      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>,
  birthday:  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 15.546c-.523 0-1.046.151-1.5.454a2.704 2.704 0 01-3 0 2.704 2.704 0 00-3 0 2.704 2.704 0 01-3 0 2.704 2.704 0 00-3 0 2.701 2.701 0 00-1.5-.454M9 6l3-3 3 3M9 11h6a1 1 0 011 1v8H8v-8a1 1 0 011-1z" /></svg>,
  key:       <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" /></svg>,
  pencil:    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>,
  doc:       <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>,
  clip:      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>,
  clock:     <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
  check:     <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
  contract:  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>,
  dl:        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>,
  back:      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" /></svg>,
  cal:       <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>,
};

function fmtFecha(str) {
  if (!str) return null;
  const [y, m, d] = str.split('-');
  if (!y || !m || !d) return str;
  const meses = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
  return `${parseInt(d)} de ${meses[parseInt(m) - 1]} de ${y}`;
}

// ── Main component ────────────────────────────────────────────────────────────

export default function TrabajadorPerfil() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { empresaId, empresa } = useEmpresa();

  const [trabajador, setTrabajador]   = useState(null);
  const [loadingWorker, setLW]        = useState(true);
  const [tab, setTab]                 = useState('info');
  const [contratos, setContratos]     = useState([]);
  const [liquidaciones, setLiqs]      = useState([]);
  const [anexos, setAnexos]           = useState([]);
  const [ausencias, setAusencias]     = useState([]);
  const [asistencia, setAsistencia]   = useState([]);
  const [loading, setLoading]         = useState(true);
  const [pdfPreview, setPdfPreview]   = useState(null); // { url, filename }
  const [firmaContrato, setFirmaContrato] = useState(null); // contrato en proceso de firma
  const iframeRef                     = useRef(null);
  const [editModal, setEditModal]     = useState(false);
  const [showAusenciaModal, setShowAusenciaModal] = useState(false);
  const [editingAusencia, setEditingAusencia]     = useState(null);

  const fmt2 = n => String(n).padStart(2, '0');
  const now = new Date();
  const [mesFiltro, setMesFiltro]   = useState(fmt2(now.getMonth() + 1));
  const [anioFiltro, setAnioFiltro] = useState(String(now.getFullYear()));

  // ── Load worker by ID ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!empresaId || !id) return;
    setLW(true);
    getDoc(doc(db, 'empresas', empresaId, 'trabajadores', id))
      .then(snap => {
        if (snap.exists()) setTrabajador({ id: snap.id, ...snap.data() });
        else navigate('/rrhh/trabajadores', { replace: true });
      })
      .catch(() => navigate('/rrhh/trabajadores', { replace: true }))
      .finally(() => setLW(false));
  }, [empresaId, id]);

  // ── Load related data ───────────────────────────────────────────────────────
  const load = useCallback(async () => {
    if (!empresaId || !trabajador) return;
    setLoading(true);
    try {
      const [cSnap, rSnap, aSnap, asSnap, auSnap] = await Promise.all([
        getDocs(query(collection(db, 'empresas', empresaId, 'contratos'),    orderBy('createdAt', 'desc'))),
        getDocs(query(collection(db, 'empresas', empresaId, 'remuneraciones'), orderBy('createdAt', 'desc'))),
        getDocs(query(collection(db, 'empresas', empresaId, 'anexos'),       orderBy('createdAt', 'desc'))),
        getDocs(collection(db, 'empresas', empresaId, 'asistencia')),
        getDocs(query(collection(db, 'empresas', empresaId, 'ausencias'),    orderBy('fechaDesde', 'desc'))),
      ]);
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => c.trabajadorId === trabajador.id));
      setLiqs(rSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(l => l.trabajadorId === trabajador.id));
      setAnexos(aSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(a => a.trabajadorId === trabajador.id));
      setAusencias(auSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(au => au.trabajadorId === trabajador.id));
      const uid = trabajador.portalUid;
      setAsistencia(asSnap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(r => uid ? r.trabajadorId === uid : r.trabajadorId === trabajador.id));
    } catch(e) { console.error(e); }
    setLoading(false);
  }, [empresaId, trabajador]);

  useEffect(() => { load(); }, [load]);

  // ── Loading state ───────────────────────────────────────────────────────────
  if (loadingWorker) return (
    <div className="flex items-center justify-center py-32">
      <div className="w-8 h-8 border-4 border-cuaderno-tinta border-t-transparent rounded-full animate-spin" />
    </div>
  );
  if (!trabajador) return null;

  // ── Derived ─────────────────────────────────────────────────────────────────
  const ini          = `${trabajador.nombre?.[0] || ''}${trabajador.apellidoPaterno?.[0] || ''}`.toUpperCase();
  const nombreCompleto = `${trabajador.nombre || ''} ${trabajador.apellidoPaterno || ''} ${trabajador.apellidoMaterno || ''}`.trim();
  const fmt          = n => `$${(n || 0).toLocaleString('es-CL')}`;
  const contratoVigente = contratos.find(c => c.estado === 'vigente');

  const { anios, meses: mesesAntig } = contratoVigente
    ? calcularAntiguedad(contratoVigente.fechaInicio, fechaISO(now))
    : { anios: 0, meses: 0 };

  const antiguedadLabel =
    anios > 0   ? `${anios} año${anios !== 1 ? 's' : ''} ${mesesAntig} mes${mesesAntig !== 1 ? 'es' : ''}`
    : mesesAntig > 0 ? `${mesesAntig} mes${mesesAntig !== 1 ? 'es' : ''}`
    : 'Menos de 1 mes';

  // Asistencia
  const asistenciaMes = asistencia.find(r => r.mes === mesFiltro && String(r.anio) === anioFiltro);
  const registros     = asistenciaMes?.registros || {};
  const diasEnMes     = new Date(parseInt(anioFiltro), parseInt(mesFiltro), 0).getDate();

  function fmtHora(ts) {
    if (!ts) return null;
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    return `${fmt2(d.getHours())}:${fmt2(d.getMinutes())}`;
  }
  function diffHoras(ts1, ts2) {
    if (!ts1 || !ts2) return null;
    const d1 = ts1.toDate ? ts1.toDate() : new Date(ts1);
    const d2 = ts2.toDate ? ts2.toDate() : new Date(ts2);
    const m = Math.round((d2 - d1) / 60000);
    if (m <= 0) return null;
    return `${Math.floor(m / 60)}h ${fmt2(m % 60)}m`;
  }

  const diasTrabajados  = Object.values(registros).filter(r => r.entrada).length;
  const minutosTotales  = Object.values(registros).reduce((s, r) => {
    if (!r.entrada || !r.salida) return s;
    const d1 = r.entrada.toDate ? r.entrada.toDate() : new Date(r.entrada);
    const d2 = r.salida.toDate  ? r.salida.toDate()  : new Date(r.salida);
    const m  = Math.round((d2 - d1) / 60000);
    return s + (m > 0 ? m : 0);
  }, 0);

  const TABS = [
    { id: 'info',       label: 'Información' },
    { id: 'contratos',  label: 'Contrato' },
    { id: 'asistencia', label: 'Asistencia' },
    { id: 'ausencias',  label: 'Ausencias' },
    { id: 'docs',       label: 'Documentos' },
  ];

  const isActivo = (trabajador.estado || 'activo') === 'activo';
  const estadoLabel = trabajador.estado === 'finiquitado' ? 'Finiquitado'
    : trabajador.estado === 'inactivo' ? 'Inactivo'
    : 'Activo';

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-cuaderno-papel">

      {/* Breadcrumb */}
      <div className="px-6 py-3 bg-cuaderno-hoja border-b border-cuaderno-renglon flex items-center gap-2 text-[16px]">
        <button
          onClick={() => navigate('/rrhh/trabajadores')}
          className="text-cuaderno-grafito hover:text-cuaderno-tinta transition-colors flex items-center gap-1"
        >
          {Ico.back}
          Trabajadores
        </button>
        <span className="text-cuaderno-columna">/</span>
        <span className=" text-cuaderno-tinta">Ficha de: {nombreCompleto}</span>
      </div>

      {/* Two-column layout */}
      <div className="flex gap-5 p-6 max-w-[1300px]">

        {/* ── LEFT PANEL ───────────────────────────────────────────────────── */}
        <div className="w-72 flex-shrink-0 space-y-4">

          {/* Worker card */}
          <div className="bg-cuaderno-hoja rounded-md border border-cuaderno-renglon overflow-hidden">
            <div className="p-5">

              {/* Avatar + name */}
              <div className="flex items-center gap-3 mb-5">
                <div className="w-12 h-12 rounded-full flex items-center justify-center text-cuaderno-tinta text-[18px] flex-shrink-0"
                  style={{ background: '#F5F8EF' }}>
                  {ini}
                </div>
                <div className="min-w-0">
                  <div className=" text-cuaderno-tinta text-[16px] leading-snug truncate">{nombreCompleto}</div>
                  <div className="text-[14px] text-cuaderno-grafito mt-0.5">{trabajador.rut}</div>
                </div>
              </div>

              {/* Info items */}
              <div className="space-y-2 mb-5">
                {trabajador.cargo && <LeftInfoRow icon={Ico.briefcase} text={trabajador.cargo.toUpperCase()} />}
                {trabajador.area  && <LeftInfoRow icon={Ico.grid}      text={trabajador.area.toUpperCase()} />}
                {trabajador.telefono && <LeftInfoRow icon={Ico.phone}  text={trabajador.telefono} />}
                {trabajador.email    && <LeftInfoRow icon={Ico.mail}   text={trabajador.email} />}
                {trabajador.fechaNacimiento && (
                  <LeftInfoRow icon={Ico.birthday} text={fmtFecha(trabajador.fechaNacimiento)} />
                )}
                <LeftInfoRow
                  icon={Ico.key}
                  text={trabajador.portalUid ? 'Cuenta de portal activa' : 'Sin cuenta de portal'}
                  muted={!trabajador.portalUid}
                />
              </div>

              {/* Action buttons */}
              <div className="space-y-2">
                <LeftBtn onClick={() => setEditModal(true)}>
                  {Ico.pencil}
                  Editar ficha
                </LeftBtn>
                {contratoVigente && (
                  <LeftBtn onClick={() => setPdfPreview({ url: generarPDFContrato(contratoVigente, trabajador, { preview: true, empresa }), filename: 'Contrato de Trabajo' })}>
                    {Ico.doc}
                    Contrato
                  </LeftBtn>
                )}
                {anexos.length > 0 && (
                  <LeftBtn onClick={() => setTab('docs')}>
                    {Ico.clip}
                    Anexos de contratos
                  </LeftBtn>
                )}
              </div>
            </div>

            {/* Status section */}
            <div className="border-t border-cuaderno-renglon p-4 bg-cuaderno-papel/50">
              {contratoVigente && isActivo ? (
                <div>
                  <div className="flex items-center gap-1.5 text-cuaderno-verde text-[16px] mb-3">
                    {Ico.check}
                    Trabajador vigente
                  </div>
                  <div className="space-y-2 text-[14px] text-cuaderno-grafito pl-1">
                    <div className="flex items-center gap-2">
                      {Ico.clock}
                      <span>Desde {contratoVigente.fechaInicio}</span>
                    </div>
                    <div className="text-cuaderno-grafito pl-5">({antiguedadLabel})</div>
                    <div className="flex items-center gap-2">
                      {Ico.contract}
                      <span className="truncate">
                        {contratoVigente.tipoContrato}
                        {contratoVigente.fechaFin ? ` · ${contratoVigente.fechaFin}` : ''}
                      </span>
                    </div>
                    <button
                      onClick={() => setTab('contratos')}
                      className="pl-5 text-cuaderno-tinta hover:text-cuaderno-tinta transition-colors"
                    >
                      Ver contrato →
                    </button>
                  </div>
                </div>
              ) : (
                <div className={`flex items-center gap-1.5 text-[16px] ${
                  trabajador.estado === 'finiquitado' ? 'text-cuaderno-roja' : 'text-cuaderno-grafito'
                }`}>
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  {trabajador.estado === 'finiquitado' ? 'Trabajador finiquitado'
                    : trabajador.estado === 'inactivo' ? 'Trabajador inactivo'
                    : 'Sin contrato vigente'}
                </div>
              )}
            </div>
          </div>

          {/* Stats mini-card */}
          <div className="bg-cuaderno-hoja rounded-md border border-cuaderno-renglon p-4 grid grid-cols-2 gap-3">
            {[
              { label: 'Contratos', value: contratos.length, color: 'text-cuaderno-tinta' },
              { label: 'Ausencias', value: ausencias.length, color: 'text-cuaderno-roja' },
              { label: 'Liquidados', value: liquidaciones.length, color: 'text-cuaderno-verde' },
              { label: 'Anexos', value: anexos.length, color: 'text-cuaderno-margen' },
              { label: 'Meses asist.',value: asistencia.length, color: 'text-cuaderno-tinta' },
            ].map(s => (
              <div key={s.label} className="text-center py-1">
                <div className={`text-[22px] ${s.color}`}>{loading ? '—' : s.value}</div>
                <div className="text-[13px] text-cuaderno-grafito mt-0.5">{s.label}</div>
              </div>
            ))}
          </div>
        </div>

        {/* ── RIGHT PANEL ──────────────────────────────────────────────────── */}
        <div className="flex-1 min-w-0">

          {/* Tab bar */}
          <div className="bg-cuaderno-hoja rounded-t-md border border-cuaderno-renglon border-b-0">
            <div className="flex overflow-x-auto">
              {TABS.map(t => (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className={`px-6 py-4 text-[16px] whitespace-nowrap border-b-2 transition-colors ${
                    tab === t.id
                      ? 'text-cuaderno-tinta border-cuaderno-tinta '
                      : 'text-cuaderno-grafito border-transparent hover:text-cuaderno-tinta hover:bg-cuaderno-papel'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Tab content */}
          <div className="bg-cuaderno-hoja rounded-b-md border border-cuaderno-renglon min-h-[500px]">
            {loading ? (
              <div className="flex items-center justify-center py-32">
                <div className="w-8 h-8 border-4 border-cuaderno-tinta border-t-transparent rounded-full animate-spin" />
              </div>
            ) : (
              <>

                {/* ── INFORMACIÓN ── */}
                {tab === 'info' && (
                  <>
                    <Section title="Información del Trabajador" icon={
                      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                      </svg>
                    }>
                      <DataRow label="RUT"              value={trabajador.rut} />
                      <DataRow label="Nombre"           value={trabajador.nombre} shade />
                      <DataRow label="Apellido Paterno" value={trabajador.apellidoPaterno} />
                      <DataRow label="Apellido Materno" value={trabajador.apellidoMaterno} shade />
                      <DataRow label="Fecha de Nacimiento" value={fmtFecha(trabajador.fechaNacimiento)} />
                      <DataRow label="Nacionalidad"     value={trabajador.nacionalidad} shade />
                      <DataRow label="Dirección"        value={trabajador.direccion} />
                      <DataRow label="Región"           value={trabajador.region} shade />
                      <DataRow label="Comuna"           value={trabajador.comuna} />
                      <DataRow label="Email"            value={trabajador.email} shade />
                      <DataRow label="Teléfono"         value={trabajador.telefono} />
                      {trabajador.observaciones && (
                        <DataRow label="Observaciones"  value={trabajador.observaciones} shade />
                      )}
                      {!trabajador.portalUid && (
                        <div className="px-5 py-2.5 bg-cuaderno-hoja">
                          <span className="text-[14px] text-cuaderno-margen">Sin cuenta de portal — no puede marcar asistencia</span>
                        </div>
                      )}
                    </Section>

                    <Section title="Información Laboral" icon={
                      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                      </svg>
                    }>
                      <DataRow label="Empresa"         value={trabajador.empresa} />
                      <DataRow label="Área"            value={trabajador.area} shade />
                      <DataRow label="Cargo"           value={trabajador.cargo} />
                      <DataRow label="Fecha de Ingreso" value={fmtFecha(trabajador.fechaIngreso)} shade />
                      <DataRow label="Estado"          value={estadoLabel} />
                    </Section>

                    <Section title="Previsión y Salud" icon={
                      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
                      </svg>
                    }>
                      <DataRow label="AFP"               value={trabajador.afp} />
                      <DataRow label="Previsión de Salud" value={trabajador.prevision} shade />
                      <DataRow label="Isapre"             value={trabajador.isapre} />
                      {trabajador.planIsapre && (
                        <DataRow label="Plan Isapre" value={trabajador.planIsapre} shade />
                      )}
                    </Section>
                  </>
                )}

                {/* ── CONTRATO ── */}
                {tab === 'contratos' && (
                  contratos.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 text-cuaderno-grafito">
                      <svg className="w-10 h-10 mb-3 opacity-30" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                      <p className="text-[16px] ">Sin contratos registrados</p>
                    </div>
                  ) : contratos.map((c, idx) => {
                    const alerta = c.fechaFin && c.estado === 'vigente' ? alertaVencimiento(c.fechaFin) : null;
                    const tipoBadgeColor = {
                      'Indefinido': 'bg-cuaderno-papel text-cuaderno-tinta',
                      'Plazo Fijo': 'bg-cuaderno-durazno text-cuaderno-margen',
                      'Plazo fijo': 'bg-cuaderno-durazno text-cuaderno-margen',
                      'Obra o Faena': 'bg-cuaderno-durazno text-cuaderno-margen',
                      'Por obra o faena': 'bg-cuaderno-durazno text-cuaderno-margen',
                    };
                    return (
                      <Section
                        key={c.id}
                        defaultOpen={idx === 0}
                        title="Contrato de Trabajo"
                        icon={
                          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                          </svg>
                        }
                        actions={
                          <div className="flex items-center gap-2">
                            <span className={`text-[13px] px-2 py-0.5 rounded-full ${tipoBadgeColor[c.tipoContrato] || 'bg-cuaderno-papel text-cuaderno-grafito'}`}>
                              {c.tipoContrato}
                            </span>
                            <span className={`text-[13px] px-2 py-0.5 rounded-full ${
                              c.estado === 'vigente' ? 'bg-cuaderno-menta text-cuaderno-verde'
                                : 'bg-cuaderno-papel text-cuaderno-grafito'
                            }`}>
                              {c.estado || 'vigente'}
                            </span>
                            {c.firma?.estado && (
                              <span className={badgeFirma(c.firma.estado)}>
                                {ESTADOS_FIRMA[c.firma.estado]?.dot} {ESTADOS_FIRMA[c.firma.estado]?.label || c.firma.estado}
                              </span>
                            )}
                            <button
                              onClick={() => setFirmaContrato(c)}
                              className={`flex items-center gap-1 px-2.5 py-1 text-[14px] rounded-md transition-colors ${
                                esFirmadoCompleto(c.firma?.estado)
                                  ? 'bg-cuaderno-menta/60 hover:bg-cuaderno-menta text-cuaderno-verde'
                                  : 'bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta'
                              }`}
                            >
                              {esFirmadoCompleto(c.firma?.estado) ? 'Ver firma' : 'Firmar'}
                            </button>
                            <button
                              onClick={() => setPdfPreview({ url: generarPDFContrato(c, trabajador, { preview: true, empresa }), filename: 'Contrato de Trabajo' })}
                              className="flex items-center gap-1 px-2.5 hover:bg-cuaderno-menta text-cuaderno-verde text-[14px] transition-colors resaltado resaltado-menta"
                            >
                              {Ico.dl} PDF
                            </button>
                          </div>
                        }
                      >
                        <DataRow label="Tipo de Contrato"   value={c.tipoContrato} />
                        <DataRow label="Cargo"              value={c.cargo} shade />
                        <DataRow label="Sueldo Base"        value={fmt(c.sueldoBase)} />
                        <DataRow label="Jornada"            value={c.jornada} shade />
                        <DataRow label="Empresa"            value={c.empresa} />
                        <DataRow label="Fecha de Inicio"    value={c.fechaInicio} shade />
                        <DataRow
                          label="Fecha de Término"
                          value={
                            c.fechaFin
                              ? <span className="flex items-center gap-2">
                                  {c.fechaFin}
                                  {alerta && (
                                    <span className={`text-[13px] px-1.5 py-0.5 rounded border ${alerta.color}`}>
                                      {alerta.texto}
                                    </span>
                                  )}
                                </span>
                              : 'Indefinido'
                          }
                        />
                        {c.semanas && <DataRow label="Semanas"           value={c.semanas} shade />}
                        {c.horasSemana && <DataRow label="Horas semanales" value={c.horasSemana} />}
                      </Section>
                    );
                  })
                )}

                {/* ── ASISTENCIA ── */}
                {tab === 'asistencia' && (
                  <div className="p-5 space-y-5">
                    {/* Controls */}
                    <div className="flex items-center gap-3 flex-wrap">
                      <select
                        className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta"
                        value={mesFiltro} onChange={e => setMesFiltro(e.target.value)}>
                        {MESES.map((m, i) => <option key={m} value={fmt2(i + 1)}>{m}</option>)}
                      </select>
                      <select
                        className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta"
                        value={anioFiltro} onChange={e => setAnioFiltro(e.target.value)}>
                        {[2023, 2024, 2025, 2026].map(y => <option key={y}>{y}</option>)}
                      </select>
                      {asistenciaMes && (
                        <button
                          onClick={() => exportarAsistenciaCSV(trabajador, contratoVigente, registros, mesFiltro, anioFiltro)}
                          className="flex items-center gap-1.5 px-3 py-2 bg-cuaderno-hoja hover:bg-cuaderno-menta text-cuaderno-verde text-[14px] rounded-md transition-colors">
                          {Ico.dl} Exportar CSV
                        </button>
                      )}
                    </div>

                    {!asistenciaMes ? (
                      <div className="flex flex-col items-center justify-center py-16 text-cuaderno-grafito rounded-md bg-cuaderno-papel">
                        <svg className="w-10 h-10 opacity-25 mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        <p className=" text-[16px]">Sin registros para {MESES[parseInt(mesFiltro) - 1]} {anioFiltro}</p>
                        {!trabajador.portalUid && (
                          <p className="text-[14px] mt-2 text-center max-w-xs text-cuaderno-grafito">
                            El trabajador no tiene cuenta de portal activa.
                          </p>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-3 gap-4">
                          {[
                            { label: 'Días registrados', value: diasTrabajados, color: 'text-cuaderno-verde' },
                            { label: 'Horas totales', value: `${Math.floor(minutosTotales / 60)}h ${fmt2(minutosTotales % 60)}m`, color: 'text-cuaderno-tinta' },
                            { label: 'Modificaciones', value: (asistenciaMes.modificaciones || []).length, color: 'text-cuaderno-margen' },
                          ].map(s => (
                            <div key={s.label} className="rounded-md px-4 py-3 text-center bg-cuaderno-papel border border-cuaderno-renglon">
                              <p className={`text-[24px] ${s.color}`}>{s.value}</p>
                              <p className="text-[14px] text-cuaderno-grafito mt-0.5">{s.label}</p>
                            </div>
                          ))}
                        </div>

                        {/* Calendar */}
                        <div className="rounded-md overflow-hidden border border-cuaderno-renglon">
                          <div className="px-4 py-3 border-b border-cuaderno-renglon bg-cuaderno-papel">
                            <h3 className="text-[16px] text-cuaderno-tinta">
                              {MESES[parseInt(mesFiltro) - 1]} {anioFiltro}
                            </h3>
                          </div>
                          <div className="p-4 bg-cuaderno-hoja">
                            <div className="grid grid-cols-7 gap-1 mb-2">
                              {['Lu','Ma','Mi','Ju','Vi','Sá','Do'].map(d => (
                                <div key={d} className="text-center text-[13px] text-cuaderno-grafito">{d}</div>
                              ))}
                            </div>
                            {(() => {
                              const primerDia = new Date(parseInt(anioFiltro), parseInt(mesFiltro) - 1, 1).getDay();
                              const offset = primerDia === 0 ? 6 : primerDia - 1;
                              const celdas = [];
                              for (let i = 0; i < offset; i++) celdas.push(<div key={`e${i}`} />);
                              for (let dia = 1; dia <= diasEnMes; dia++) {
                                const dKey = fmt2(dia);
                                const reg = registros[dKey];
                                const dow = new Date(parseInt(anioFiltro), parseInt(mesFiltro) - 1, dia).getDay();
                                const esFS = dow === 0 || dow === 6;
                                let bg, tc;
                                if (reg?.entrada && reg?.salida) { bg = '#CFE8D5'; tc = '#2F6B4F'; }
                                else if (reg?.entrada)           { bg = '#F7DCC4'; tc = '#C9665A'; }
                                else if (esFS)                   { bg = '#C9D6E6'; tc = '#1F2B45'; }
                                else                             { bg = '#F5F8EF';    tc = '#C9D6E6'; }
                                celdas.push(
                                  <div key={dKey}
                                    className="aspect-square rounded-md flex items-center justify-center text-[14px] "
                                    style={{ background: bg, color: tc, border: '1px solid rgba(31,43,69,0.05)' }}
                                    title={reg?.entrada ? `E: ${fmtHora(reg.entrada) || '?'}${reg.salida ? ` · S: ${fmtHora(reg.salida)}` : ' (sin salida)'}` : ''}>
                                    {dia}
                                  </div>
                                );
                              }
                              return <div className="grid grid-cols-7 gap-1">{celdas}</div>;
                            })()}
                            <div className="flex items-center gap-4 mt-3 pt-3 border-t border-cuaderno-renglon">
                              {[['#CFE8D5','Completa'],['#F7DCC4','Sólo entrada'],['#C9D6E6','Fin de semana']].map(([bg, label]) => (
                                <div key={label} className="flex items-center gap-1.5">
                                  <div className="w-3 h-3 rounded" style={{ background: bg, border: '1px solid rgba(31,43,69,0.08)' }} />
                                  <span className="text-[13px] text-cuaderno-grafito">{label}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                          <div className="border-t border-cuaderno-renglon max-h-72 overflow-y-auto divide-y divide-cuaderno-renglon">
                            {Array.from({ length: diasEnMes }, (_, i) => {
                              const dKey = fmt2(i + 1);
                              const reg = registros[dKey];
                              if (!reg?.entrada) return null;
                              const diff = diffHoras(reg.entrada, reg.salida);
                              return (
                                <div key={dKey} className="flex items-center justify-between px-4 py-2.5">
                                  <div className="flex items-center gap-2">
                                    <span className="text-[16px] text-cuaderno-tinta w-7 text-center">{i + 1}</span>
                                    <span className="text-[14px] text-cuaderno-grafito">{MESES[parseInt(mesFiltro) - 1].slice(0, 3)}</span>
                                  </div>
                                  <div className="flex items-center gap-3 text-[14px]">
                                    <span className="text-cuaderno-tinta">{fmtHora(reg.entrada) || '—'}</span>
                                    <span className="text-cuaderno-columna">→</span>
                                    <span className="text-cuaderno-tinta">{reg.salida ? fmtHora(reg.salida) : <span className="text-cuaderno-margen">sin salida</span>}</span>
                                    {diff && <span className=" text-cuaderno-verde">{diff}</span>}
                                  </div>
                                </div>
                              );
                            }).filter(Boolean)}
                          </div>
                        </div>

                        {/* Historial meses */}
                        {asistencia.length > 1 && (
                          <div className="rounded-md overflow-hidden border border-cuaderno-renglon">
                            <div className="px-4 py-3 border-b border-cuaderno-renglon bg-cuaderno-papel">
                              <h3 className="text-[16px] text-cuaderno-tinta">Historial de meses</h3>
                            </div>
                            <div className="divide-y divide-cuaderno-renglon">
                              {asistencia
                                .sort((a, b) => b.anio !== a.anio ? b.anio - a.anio : b.mes.localeCompare(a.mes))
                                .map(r => {
                                  const dias = Object.values(r.registros || {}).filter(x => x.entrada).length;
                                  const mods = (r.modificaciones || []).length;
                                  const esCurrent = r.mes === mesFiltro && String(r.anio) === anioFiltro;
                                  return (
                                    <button key={r.id}
                                      onClick={() => { setMesFiltro(r.mes); setAnioFiltro(String(r.anio)); }}
                                      className={`w-full flex items-center justify-between px-4 py-2.5 transition-colors text-left ${esCurrent ? 'bg-cuaderno-papel' : 'hover:bg-cuaderno-papel'}`}>
                                      <span className={`text-[16px] ${esCurrent ? 'text-cuaderno-tinta' : 'text-cuaderno-tinta'}`}>
                                        {MESES[parseInt(r.mes) - 1]} {r.anio}
                                      </span>
                                      <div className="flex items-center gap-3">
                                        <span className="text-[16px] text-cuaderno-verde">{dias} días</span>
                                        {mods > 0 && <span className="text-[14px] text-cuaderno-margen">{mods} modif.</span>}
                                      </div>
                                    </button>
                                  );
                                })}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* ── AUSENCIAS Y LICENCIAS ── */}
                {tab === 'ausencias' && (
                  <div className="p-5 space-y-5">
                    <div className="flex justify-between items-center flex-wrap gap-2">
                      <div>
                        <h3 className="text-[16px] text-cuaderno-tinta">Historial de Ausencias y Licencias</h3>
                        <p className="text-[14px] text-cuaderno-grafito mt-0.5">Control administrativo de inasistencias y permisos</p>
                      </div>
                      <button
                        onClick={() => { setEditingAusencia(null); setShowAusenciaModal(true); }}
                        className="flex items-center gap-1.5 px-4 py-2 bg-cuaderno-tinta text-cuaderno-hoja text-[14px] rounded-md hover:bg-cuaderno-tinta transition-colors "
                      >
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                        </svg>
                        Registrar Ausencia
                      </button>
                    </div>

                    {ausencias.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-16 text-cuaderno-grafito rounded-md bg-cuaderno-papel border border-cuaderno-renglon">
                        <svg className="w-10 h-10 opacity-25 mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                        </svg>
                        <p className=" text-[16px]">Sin ausencias o licencias registradas</p>
                        <p className="text-[14px] mt-1 text-cuaderno-grafito">Las ausencias registradas justificarán las marcas en el registro de asistencia.</p>
                      </div>
                    ) : (
                      <div className="rounded-md border border-cuaderno-renglon overflow-hidden bg-cuaderno-hoja">
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-[16px] border-collapse">
                            <thead>
                              <tr className="bg-cuaderno-papel border-b border-cuaderno-renglon">
                                <th className="p-3 text-[13px] text-cuaderno-grafito ">Tipo</th>
                                <th className="p-3 text-[13px] text-cuaderno-grafito ">Fecha Desde</th>
                                <th className="p-3 text-[13px] text-cuaderno-grafito ">Días / Horas</th>
                                <th className="p-3 text-[13px] text-cuaderno-grafito ">Motivo / Licencia</th>
                                <th className="p-3 text-[13px] text-cuaderno-grafito ">Médico</th>
                                <th className="p-3 text-[13px] text-cuaderno-grafito ">Observaciones</th>
                                <th className="p-3 text-[13px] text-cuaderno-grafito ">Acciones</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-cuaderno-renglon">
                              {ausencias.map(a => {
                                const isLic = a.tipo === 'licencia medica' || a.tipo === 'licencia maternal';
                                return (
                                  <tr key={a.id} className="hover:bg-cuaderno-papel/50">
                                    <td className="p-3">
                                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[13px] capitalize ${
                                        a.tipo === 'sin goce' ? 'bg-cuaderno-rosa/60 text-cuaderno-roja' :
                                        a.tipo === 'permiso con goce' ? 'bg-cuaderno-menta/60 text-cuaderno-verde' :
                                        a.tipo?.startsWith('licencia') ? 'bg-cuaderno-durazno/60 text-cuaderno-margen' :
                                        'bg-cuaderno-papel text-cuaderno-tinta'
                                      }`}>
                                        {a.tipo}
                                      </span>
                                    </td>
                                    <td className="p-3 text-cuaderno-tinta text-[14px]">
                                      {a.fechaDesde ? new Date(a.fechaDesde + 'T00:00:00').toLocaleDateString('es-CL') : '—'}
                                    </td>
                                    <td className="p-3 text-cuaderno-tinta text-[14px]">
                                      {a.medioDia ? 'Medio día' : `${a.dias} día(s)`}
                                      {a.horaDesde && (
                                        <div className="text-[13px] text-cuaderno-grafito mt-0.5">
                                          {a.horaDesde} ({a.horas}h {a.minutos}m)
                                        </div>
                                      )}
                                    </td>
                                    <td className="p-3 text-[14px]">
                                      <div className=" text-cuaderno-tinta">{a.motivo || '—'}</div>
                                      {isLic && a.nroLicencia && (
                                        <div className="text-[13px] text-cuaderno-grafito mt-0.5">
                                          Lic: {a.nroLicencia} {a.esContinuacion && ' (Continuación)'}
                                        </div>
                                      )}
                                    </td>
                                    <td className="p-3 text-[14px] text-cuaderno-tinta">
                                      {isLic ? a.nombreMedico || '—' : '—'}
                                    </td>
                                    <td className="p-3 text-[14px] text-cuaderno-grafito max-w-xs truncate" title={a.observaciones}>
                                      {a.observaciones || '—'}
                                    </td>
                                    <td className="p-3">
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          onClick={() => { setEditingAusencia(a); setShowAusenciaModal(true); }}
                                          className="p-1 text-cuaderno-grafito hover:text-cuaderno-tinta hover:bg-cuaderno-papel rounded-md transition-all"
                                          title="Editar"
                                        >
                                          {Ico.pencil}
                                        </button>
                                        <button
                                          onClick={async () => {
                                            if (!confirm('¿Seguro que deseas eliminar este registro de ausencia?')) return;
                                            try {
                                              const { deleteDoc, doc } = await import('firebase/firestore');
                                              await deleteDoc(doc(db, 'empresas', empresaId, 'ausencias', a.id));
                                              load();
                                            } catch (e) {
                                              alert('Error: ' + e.message);
                                            }
                                          }}
                                          className="p-1 text-cuaderno-grafito hover:text-cuaderno-roja hover:bg-cuaderno-papel rounded-md transition-all"
                                          title="Eliminar"
                                        >
                                          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                                          </svg>
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ── DOCUMENTOS ── */}
                {tab === 'docs' && (
                  <>
                    <Section
                      title={`Liquidaciones (${liquidaciones.length})`}
                      icon={
                        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                      }
                    >
                      {liquidaciones.length === 0 ? (
                        <div className="py-10 text-center text-[16px] text-cuaderno-grafito">Sin liquidaciones registradas</div>
                      ) : liquidaciones.map((l, i) => {
                        const c = contratos.find(c => c.id === l.contratoId) || contratoVigente;
                        const calc = c ? Calc.liquidacionDe(trabajador, c, l) : null;
                        return (
                          <div key={l.id} className={`flex items-center justify-between px-5 py-3 ${i % 2 ? 'bg-cuaderno-papel/60' : ''}`}>
                            <span className="text-[16px] text-cuaderno-tinta">{labelPeriodo(l)}</span>
                            <div className="flex items-center gap-3">
                              <span className="text-[16px] text-cuaderno-tinta">{calc ? fmt(calc.liquido) : '—'}</span>
                              <span className={`text-[13px] px-2 py-0.5 rounded-full ${
                                l.estado === 'pagado' ? 'bg-cuaderno-menta text-cuaderno-verde' : 'bg-cuaderno-durazno text-cuaderno-margen'
                              }`}>
                                {l.estado || 'pendiente'}
                              </span>
                              {c && (
                                <button
                                  onClick={() => setPdfPreview({ url: generarPDFLiquidacion(l, trabajador, c, { preview: true }), filename: `Liquidación ${labelPeriodo(l)}` })}
                                  className="flex items-center gap-1 px-2 py-1 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta text-[14px] rounded-md transition-colors"
                                >
                                  {Ico.dl} Ver
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </Section>

                    <Section
                      title={`Anexos de Contratos (${anexos.length})`}
                      icon={Ico.clip}
                    >
                      {anexos.length === 0 ? (
                        <div className="py-10 text-center text-[16px] text-cuaderno-grafito">Sin anexos registrados</div>
                      ) : anexos.map((a, i) => {
                        const tipoLabel = TIPOS_ANEXO.find(t => t.value === a.tipo)?.label || a.tipo;
                        return (
                          <div key={a.id} className={`flex items-center justify-between px-5 py-3 ${i % 2 ? 'bg-cuaderno-papel/60' : ''}`}>
                            <div>
                              <p className="text-[16px] text-cuaderno-tinta">{tipoLabel}</p>
                              <p className="text-[14px] text-cuaderno-grafito mt-0.5">{a.fechaAnexo || '—'}</p>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className={`text-[13px] px-2 py-0.5 rounded-full ${
                                a.estado === 'anulado' ? 'bg-cuaderno-rosa text-cuaderno-roja' : 'bg-cuaderno-menta text-cuaderno-verde'
                              }`}>
                                {a.estado === 'anulado' ? 'Anulado' : 'Vigente'}
                              </span>
                              <button
                                onClick={() => {
                                  const c = contratos.find(c => c.id === a.contratoId) || contratoVigente;
                                  const nro = anexos.filter(x => x.contratoId === a.contratoId).length - i;
                                  setPdfPreview({ url: generarPDFAnexo(a, c, trabajador, nro, { preview: true }), filename: `Anexo ${tipoLabel}` });
                                }}
                                className="flex items-center gap-1 px-2 py-1 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta text-[14px] rounded-md transition-colors"
                              >
                                {Ico.dl} Ver
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </Section>
                  </>
                )}

              </>
            )}
          </div>
        </div>
      </div>

      {/* Edit modal */}
      {editModal && (
        <TrabajadorModal
          isOpen={editModal}
          onClose={() => setEditModal(false)}
          editData={trabajador}
          onSaved={async () => {
            const snap = await getDoc(doc(db, 'empresas', empresaId, 'trabajadores', id));
            if (snap.exists()) setTrabajador({ id: snap.id, ...snap.data() });
            load();
          }}
        />
      )}

      {/* Firma electrónica de contrato */}
      {firmaContrato && (
        <FirmaContratoModal
          isOpen={!!firmaContrato}
          onClose={() => setFirmaContrato(null)}
          empresaId={empresaId}
          trabajador={trabajador}
          documento={firmaContrato}
          coleccion="contratos"
          nombreArchivo={`Contrato ${nombreCompleto}.pdf`}
          generarHtml={() => generarPDFContrato(firmaContrato, trabajador, { returnHtml: true, empresa })}
          onUpdated={(firmaObj) => {
            // Reflejar el cambio en la lista y en el propio modal, sin recargar todo.
            setContratos(prev => prev.map(c => c.id === firmaContrato.id ? { ...c, firma: firmaObj || undefined } : c));
            setFirmaContrato(prev => prev ? { ...prev, firma: firmaObj || undefined } : prev);
          }}
        />
      )}

      {/* PDF viewer modal */}
      {pdfPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-cuaderno-tinta/30 backdrop-blur-sm p-4">
          <div className="bg-cuaderno-hoja rounded-md w-full max-w-4xl flex flex-col" style={{ height: '90vh' }}>
            <div className="flex items-center justify-between px-5 py-3 border-b border-cuaderno-renglon flex-shrink-0">
              <span className=" text-cuaderno-tinta text-[16px] truncate">{pdfPreview.filename}</span>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  onClick={() => iframeRef.current?.contentWindow?.print()}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja text-[14px] rounded-md transition-colors"
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  Guardar PDF
                </button>
                <button
                  onClick={() => { URL.revokeObjectURL(pdfPreview.url); setPdfPreview(null); }}
                  className="p-1.5 rounded-md hover:bg-cuaderno-papel transition-colors text-cuaderno-grafito hover:text-cuaderno-tinta"
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
            <iframe
              ref={iframeRef}
              src={pdfPreview.url}
              className="flex-1 w-full rounded-b-md"
              title={pdfPreview.filename}
            />
          </div>
        </div>
      )}

      {/* Ausencia modal */}
      {showAusenciaModal && (
        <AusenciaModal
          isOpen={showAusenciaModal}
          onClose={() => {
            setShowAusenciaModal(false);
            setEditingAusencia(null);
          }}
          preselectedTrabajadorId={trabajador.id}
          trabajadores={[trabajador]}
          editData={editingAusencia}
          onSaved={load}
        />
      )}
    </div>
  );
}
