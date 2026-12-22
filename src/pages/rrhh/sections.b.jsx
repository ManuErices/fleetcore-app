import { useState, useEffect, useCallback, useRef } from 'react';
import { db, auth } from '../../lib/firebase';
import { useEmpresa } from '../../lib/useEmpresa';
import { fetchTrabajadores } from '../../lib/trabajadores';
import { writeBatch, collection, getDocs, addDoc, updateDoc, deleteDoc, doc, query, orderBy, serverTimestamp, onSnapshot, setDoc, getDoc } from 'firebase/firestore';
import * as Shared from './shared';
import * as Calc from './calculo';
import * as PDFs from './pdfs';
import * as Modals from './modals';
import ArchivoPagoPanel from './ArchivoPagoPanel';
import { paramsDe, asegurarIndicadores } from './parametros';
import { useContextoPeriodo, extrasDelPeriodo, useIndicadoresPeriodo, esBorrador } from './periodo';
import { aplicarAnexo, revertirAnexo, anexoAplicado } from './anexos';
import OrganigramaVertical, { generarPDFOrganigrama } from './OrganigramaVertical';
import { hoyISO as hoyChile } from '../../lib/fechas';
import { Cifra } from '../finanzas/cuaderno';
const { inp, AREAS, AFPS, ISAPRES, TIPOS_CONTRATO, JORNADAS, CENTROS_COSTO,
  CAUSALES_TERMINO, TIPOS_PERIODO, MESES, IMM_2026, TASAS, TASAS_AFP,
  COLORES_AREA, UTM_DEFAULT, TRAMOS_IUT, TIPOS_ANEXO, ESTADOS_DIA,
  Modal, ConfirmDialog, Sparkline, DonutChart, BarraH, LineaMini, KPICard,
  SelectorTrabajadorModal,
  mesAnioKey, calcularTasaRotacion, ultimosMeses, exportarReporteCSV } = Shared;
const { diasEntre, alertaVencimiento, labelPeriodo, factorPeriodo,
  calcularLiquidacion, liquidacionDe, remDe, liquidacionesVigentes, calcularAntiguedad, calcularFiniquito,
  calcularIUT, calcularRentaTributable, calcularLiquidacionConIUT,
  horasOrdinariasSemanales, exportarAsistenciaCSV, nombreTrabajador } = Calc;
// Color de respaldo para áreas que no están en COLORES_AREA. Se usaba en
// Reportes sin estar definido: un área nueva hacía caer la pantalla.
const COLOR_DEFAULT = { bg: '#1F2B45', light: '#DCD6F0', text: '#1F2B45' };
const { generarPDFLiquidacion, generarPDFResumenNomina, generarTXTPrevired,
  generarCertificadoAnual, generarPDFReporte, generarPDFAsientos,
  generarAsientos, validarRutPrevired, generarPreviredAvanzado, generarArchivoPago,
  generarPDFContrato, generarPDFFiniquito, generarPDFAnexo } = PDFs;
const { TrabajadorModal, FichaTrabajador, ContratoModal, LiquidacionModal,
  FiniquitoModal, AnexoModal, HistorialModal, AsistenciaModal } = Modals;

function AnexosSection() {
  const { empresaId, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [anexos, setAnexos] = useState([]);
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [liquidaciones, setLiquidaciones] = useState([]);
  const [finiquitos, setFiniquitos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [editData, setEditData] = useState(null);
  const [historial, setHistorial] = useState(null); // trabajador abierto
  const [selector, setSelector] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [busqueda, setBusqueda] = useState('');
  const [filtroTipo, setFiltroTipo] = useState('');
  const [pagina, setPagina] = useState(1);
  const POR_PAGINA = 10;

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [aSnap, tSnap, cSnap, rSnap, fSnap] = await Promise.all([
        getDocs(query(collection(db, 'empresas', empresaId, 'anexos'), orderBy('createdAt', 'desc'))),
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        getDocs(collection(db, 'empresas', empresaId, 'remuneraciones')),
        getDocs(collection(db, 'empresas', empresaId, 'finiquitos')),
      ]);
      setAnexos(aSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setTrabajadores(tSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLiquidaciones(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setFiniquitos(fSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  const enriquecidos = anexos.map(a => ({
    ...a,
    _trabajador: trabajadores.find(t => t.id === a.trabajadorId),
    _contrato: contratos.find(c => c.id === a.contratoId),
    _nro: anexos.filter(x => x.trabajadorId === a.trabajadorId && x.estado !== 'anulado').sort((x, y) => new Date(x.fechaAnexo) - new Date(y.fechaAnexo)).findIndex(x => x.id === a.id) + 1,
  }));

  const filtrados = enriquecidos.filter(a => {
    const q = busqueda.toLowerCase();
    const nombre = `${a._trabajador?.nombre || ''} ${a._trabajador?.apellidoPaterno || ''}`.toLowerCase();
    return (!q || nombre.includes(q) || a._trabajador?.rut?.includes(busqueda)) &&
      (!filtroTipo || a.tipo === filtroTipo);
  });

  const totalPag = Math.ceil(filtrados.length / POR_PAGINA);
  const paginados = filtrados.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  const handleDelete = async () => {
    // Antes de borrar el anexo se revierten sus cambios en el contrato. Si un
    // anexo posterior tocó los mismos campos, revertirAnexo lo bloquea.
    try {
      await revertirAnexo(empresaId, confirm.id, confirm.contratoId);
    } catch (e) { alert(e.message); setConfirm(null); return; }
    try { await deleteDoc(doc(db, 'empresas', empresaId, 'anexos', confirm.id)); load(); }
    catch (e) { alert('Error: ' + e.message); }
    setConfirm(null);
  };

  const tipoBadgeColor = {
    aumento_sueldo: 'bg-cuaderno-menta text-cuaderno-verde', cambio_cargo: 'bg-cuaderno-papel text-cuaderno-tinta',
    cambio_jornada: 'bg-cuaderno-papel text-cuaderno-tinta', cambio_lugar: 'bg-cuaderno-durazno text-cuaderno-margen',
    cambio_empresa: 'bg-cuaderno-papel text-cuaderno-tinta', prorroga: 'bg-cuaderno-durazno text-cuaderno-margen',
    otros_bonos: 'bg-cuaderno-menta text-cuaderno-verde', otro: 'bg-cuaderno-papel text-cuaderno-tinta',
  };

  // Trabajadores con contratos activos (para abrir historial)
  const trabajadoresConHistorial = trabajadores.filter(t =>
    contratos.some(c => c.trabajadorId === t.id)
  ).sort((a, b) => a.apellidoPaterno?.localeCompare(b.apellidoPaterno || ''));

  // Anexos guardados antes de que los anexos modificaran el contrato: nunca
  // llegaron a él. Se aplican una vez, en orden cronológico.
  const [aplicando, setAplicando] = useState(false);
  const pendientesAplicar = anexos
    .filter(a => a.estado !== 'anulado' && a.contratoId && !['otro'].includes(a.tipo))
    .filter(a => { const c = contratos.find(x => x.id === a.contratoId); return c && !anexoAplicado(a, c); })
    .sort((a, b) => String(a.fechaAnexo || '').localeCompare(String(b.fechaAnexo || '')) ||
      (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
  const aplicarPendientes = async () => {
    if (!window.confirm(`¿Aplicar ${pendientesAplicar.length} anexo(s) a sus contratos?\n\nSe actualizarán sueldo, jornada, fecha de término o tipo de contrato según cada anexo, en orden cronológico. Las liquidaciones de meses anteriores a cada anexo conservan las condiciones de ese mes.`)) return;
    setAplicando(true);
    const fallidos = [];
    for (const a of pendientesAplicar) {
      try { await aplicarAnexo(empresaId, a.id, a); }
      catch (e) { fallidos.push(`${a._trabajador?.apellidoPaterno || a.id}: ${e.message}`); }
    }
    setAplicando(false);
    if (fallidos.length) alert(`No se pudieron aplicar ${fallidos.length}:\n\n${fallidos.join('\n')}`);
    load();
  };

  return (
    <>
      {pendientesAplicar.length > 0 && (
        <div className="flex items-center justify-between gap-3 bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-5 py-3 mb-4">
          <p className="text-[16px] text-cuaderno-margen">
            <strong>{pendientesAplicar.length} anexo(s)</strong> nunca se aplicaron a su contrato
            <span className="text-cuaderno-margen"> (se guardaron antes de que los anexos actualizaran el contrato). Mientras no se apliquen, la liquidación sigue usando las condiciones originales.</span>
          </p>
          <button onClick={aplicarPendientes} disabled={aplicando}
            className="px-4 py-2 rounded-md text-[14px] bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja disabled:opacity-40 whitespace-nowrap">
            {aplicando ? 'Aplicando…' : 'Aplicar a los contratos'}
          </button>
        </div>
      )}
      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
        {[
          ['Total anexos', anexos.length, 'text-cuaderno-tinta', false],
          ['Vigentes', anexos.filter(a => a.estado !== 'anulado').length, 'text-cuaderno-verde', false],
          ['Trabajadores con anexo', new Set(anexos.map(a => a.trabajadorId)).size, 'text-cuaderno-tinta', false],
          ['Aumentos de sueldo', anexos.filter(a => a.tipo === 'aumento_sueldo').length, 'text-cuaderno-tinta', false],
        ].map(([l, v, c, m]) => (
          <div key={l} className="rounded-md px-5 py-4" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
            <p className="text-[14px] text-cuaderno-grafito ">{l}</p>
            <p className={`text-[32px] ${c} mt-1`}>{v}</p>
          </div>
        ))}
      </div>

      {/* Historial por trabajador.
          Antes era una lista de chips con los primeros doce: con 60 personas,
          la que buscabas casi nunca estaba ahí y no había forma de llegar al
          resto. Ahora abre un selector con buscador sobre todos. */}
      <div className="rounded-md p-5 mb-5" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <p className="text-[14px] text-cuaderno-grafito ">Historial por trabajador</p>
            <p className="text-[14px] text-cuaderno-grafito mt-0.5">
              Contratos y anexos de una persona, en orden cronológico.
            </p>
          </div>
          <button onClick={() => setSelector(true)} disabled={trabajadoresConHistorial.length === 0}
            className="px-4 py-2.5 rounded-md text-[16px] bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja disabled:opacity-40 transition-colors">
            Buscar trabajador ({trabajadoresConHistorial.length})
          </button>
        </div>
        {trabajadoresConHistorial.length === 0 && (
          <p className="text-[16px] text-cuaderno-grafito mt-3">Sin trabajadores con contratos registrados</p>
        )}
      </div>

      <SelectorTrabajadorModal
        isOpen={selector} onClose={() => setSelector(false)}
        trabajadores={trabajadoresConHistorial}
        titulo="Historial por trabajador"
        subtitulo="Contratos y anexos de la persona"
        onSelect={setHistorial}
        meta={t => {
          const n = anexos.filter(a => a.trabajadorId === t.id && a.estado !== 'anulado').length;
          return n > 0
            ? <span className="text-cuaderno-tinta text-[13px] px-2 resaltado resaltado-lavanda">{n} anexo{n === 1 ? '' : 's'}</span>
            : <span className="text-[13px] text-cuaderno-columna">sin anexos</span>;
        }} />

      {/* Tabla anexos */}
      <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
        <div className="px-5 py-4 flex items-center justify-between" style={{ background: "#F5F8EF" }}>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-cuaderno-hoja rounded-md flex items-center justify-center flex-shrink-0">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
            </div>
            <div>
              <h2 className="text-[18px] text-cuaderno-tinta flex items-center gap-2">Anexos <span className="text-[14px] text-cuaderno-tinta px-2">{filtrados.length}</span></h2>
              <p className="text-[14px] text-cuaderno-grafito mt-0.5">Art. 11 CT · Modificaciones contractuales</p>
            </div>
          </div>
          <button onClick={() => { setEditData(null); setModal(true); }} className="flex items-center gap-1.5 px-4 py-2 text-[16px] rounded-md transition-all active:scale-95" style={{ background: "transparent", color: "#1F2B45", border: "1px solid #A9C29C" }}>
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" /></svg>
            Nuevo Anexo
          </button>
        </div>

        <div className="px-5 py-3 border-b flex flex-wrap gap-2" style={{ borderColor: "rgba(31,43,69,0.05)", background: "rgba(220,214,240,0.8)" }}>
          <div className="relative flex-1 min-w-[150px]">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /></svg>
            <input className="w-full pl-9 pr-4 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" placeholder="Buscar trabajador..." value={busqueda} onChange={e => { setBusqueda(e.target.value); setPagina(1); }} />
          </div>
          <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta" value={filtroTipo} onChange={e => { setFiltroTipo(e.target.value); setPagina(1); }}>
            <option value="">Todos los tipos</option>
            {TIPOS_ANEXO.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="w-8 h-8 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
          </div>
        ) : paginados.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-cuaderno-grafito">
            <div className="w-14 h-14 rounded-md flex items-center justify-center mb-3" style={{ background: "rgba(31,43,69,0.06)", border: "1px solid rgba(31,43,69,0.1)" }}>
              <svg className="w-7 h-7 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
            </div>
            <p className=" text-[16px]">Sin anexos registrados</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[800px]">
              <thead>
                <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                  {['Trabajador', 'N°', 'Tipo', 'Fecha', 'Detalle principal', 'Estado', 'Acciones'].map(h => (
                    <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-cuaderno-renglon">
                {paginados.map(row => {
                  const ini = `${row._trabajador?.nombre?.[0] || ''}${row._trabajador?.apellidoPaterno?.[0] || ''}`;
                  const nombre = `${row._trabajador?.nombre || ''} ${row._trabajador?.apellidoPaterno || ''}`.trim() || '—';
                  // Detalle principal según tipo
                  const detalle = row.tipo === 'aumento_sueldo' ? `$${parseInt(row.sueldoBase || 0).toLocaleString('es-CL')}` :
                    row.tipo === 'cambio_cargo' ? row.cargo :
                      row.tipo === 'prorroga' ? `hasta ${row.fechaFin}` :
                        row.tipo === 'cambio_jornada' ? row.jornada :
                          row.tipo === 'cambio_lugar' ? row.lugarTrabajo :
                            row.tipo === 'cambio_empresa' ? row.empresa :
                              row.descripcion?.slice(0, 40) || '—';
                  return (
                    <tr key={row.id} className="transition-colors" style={{}} onMouseEnter={e => e.currentTarget.style.background = "#DCD6F0"} onMouseLeave={e => e.currentTarget.style.background = ""}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <button onClick={() => setHistorial(row._trabajador)} className="w-8 h-8 rounded-md bg-cuaderno-tinta flex items-center justify-center text-cuaderno-hoja text-[14px] flex-shrink-0 hover:scale-110 transition-transform" title="Ver historial">
                            {ini}
                          </button>
                          <div>
                            <p className=" text-cuaderno-tinta text-[16px]">{nombre}</p>
                            <p className="text-[14px] text-cuaderno-grafito">{row._trabajador?.rut || '—'}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center">
                        <span className="w-7 h-7 inline-flex items-center justify-center bg-cuaderno-papel text-cuaderno-tinta text-[14px] rounded-md">{row._nro}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`text-[14px] px-2 py-0.5 rounded-full ${tipoBadgeColor[row.tipo] || 'bg-cuaderno-papel text-cuaderno-tinta'}`}>
                          {TIPOS_ANEXO.find(t => t.value === row.tipo)?.label || row.tipo}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{row.fechaAnexo || '—'}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta max-w-[160px] truncate">{detalle || '—'}</td>
                      <td className="px-4 py-3">
                        <span className={`text-[13px] px-2 py-0.5 rounded-full ${row.estado === 'anulado' ? 'bg-cuaderno-rosa text-cuaderno-roja' : 'bg-cuaderno-menta text-cuaderno-verde'}`}>
                          {row.estado === 'anulado' ? 'Anulado' : 'Vigente'}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          {/* Botón documento: si tipo=otro y tiene URL propia, abre ese archivo; si no, genera PDF FleetCore */}
                          {row.tipo === 'otro' && row.urlDocumento ? (
                            <a href={row.urlDocumento} target="_blank" rel="noreferrer"
                              className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-azul text-cuaderno-tinta rounded-md transition-colors" title="Ver documento adjunto">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
                            </a>
                          ) : (
                            <button onClick={() => generarPDFAnexo(row, row._contrato, row._trabajador, row._nro)} className="p-1.5 bg-cuaderno-menta/60 hover:bg-cuaderno-menta text-cuaderno-verde rounded-md transition-colors" title="Vista previa PDF">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                            </button>
                          )}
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

      {/* Modales */}
      <AnexoModal isOpen={modal} onClose={() => setModal(false)} editData={editData}
        contratos={contratos} trabajadores={trabajadores} nroAnexo={1} onSaved={load} />

      <HistorialModal isOpen={!!historial} onClose={() => setHistorial(null)}
        trabajador={historial} contratos={contratos} anexos={anexos}
        liquidaciones={liquidaciones} finiquitos={finiquitos} onSaved={load} />

      {confirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={() => setConfirm(null)} />
          <div className="relative bg-cuaderno-hoja rounded-md p-6 max-w-sm w-full">
            <div className="w-12 h-12 rounded-md flex items-center justify-center mx-auto mb-3" style={{ background: "rgba(163,48,42,0.1)", border: "1px solid rgba(163,48,42,0.2)" }}>
              <svg className="w-6 h-6 text-cuaderno-roja" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
            </div>
            <h3 className="text-[18px] text-cuaderno-tinta text-center">¿Eliminar anexo?</h3>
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

function ImpuestosSection() {
  const { empresaId, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [liquidaciones, setLiquidaciones] = useState([]);
  const [loading, setLoading] = useState(true);
  const [utm, setUtm] = useState(UTM_DEFAULT);
  const [utmInput, setUtmInput] = useState(String(UTM_DEFAULT));
  const [anio, setAnio] = useState(String(new Date().getFullYear()));
  const [filtroEmpresa, setFiltroEmpresa] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [pagina, setPagina] = useState(1);
  const [modalTramos, setModalTramos] = useState(false);
  const POR_PAGINA = 10;
  // Contexto del período y UTM de los 12 meses del año. El impuesto de cada
  // mes se calcula con SU UTM; antes todo el año usaba la UTM del input.
  const ctx = useContextoPeriodo(empresaId);
  const [indVersion, setIndVersion] = useState(0);
  useEffect(() => {
    let vivo = true;
    const meses = Array.from({ length: 12 }, (_, i) => ({ mes: String(i + 1).padStart(2, '0'), anio }));
    Promise.all(meses.map(m => asegurarIndicadores({ db, doc, getDoc, setDoc }, empresaId, m).catch(() => null)))
      .then(() => { if (vivo) setIndVersion(v => v + 1); });
    return () => { vivo = false; };
  }, [empresaId, anio]);

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [tSnap, cSnap, rSnap] = await Promise.all([
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        getDocs(query(collection(db, 'empresas', empresaId, 'remuneraciones'), orderBy('createdAt', 'desc'))),
      ]);
      setTrabajadores(tSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLiquidaciones(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  // Aplicar UTM ingresado
  const aplicarUtm = () => {
    const v = parseInt(utmInput.replace(/\D/g, ''));
    if (v > 0) setUtm(v);
  };

  // Construir resumen anual por trabajador
  const resumenPorTrabajador = trabajadores
    .map(t => {
      const contrato = contratos.find(c => c.trabajadorId === t.id && c.estado === 'vigente')
        || contratos.find(c => c.trabajadorId === t.id);
      const liqs = liquidacionesVigentes(liquidaciones)
        .filter(l => l.trabajadorId === t.id && l.anio === anio && !esBorrador(l))
        .map(l => ({ ...l, _extras: extrasDelPeriodo(ctx, t.id, l.mes, l.anio, { trabajador: t, contrato }) }));
      if (!contrato || liqs.length === 0) return null;

      let totalImp = 0, totalNoImp = 0, totalAfp = 0, totalSalud = 0, totalCes = 0, totalIUT = 0, totalLiq = 0, maxMensual = 0;
      liqs.forEach(l => {
        // Cada mes con su UTM y su contexto. `_extras` viaja con la liquidación
        // para que el certificado use exactamente el mismo cálculo.
        const c = liquidacionDe(t, contrato, l, l._extras);
        totalImp += c.imponible;
        totalNoImp += c.noImponible;
        totalAfp += c.afpM;
        totalSalud += c.salM;
        totalCes += c.cesM + c.sisM;
        totalIUT += c.iut;
        totalLiq += c.liquidoFinal;
        maxMensual = Math.max(maxMensual, c.imponible);
      });

      // Tramo predominante (basado en renta mensual max)
      const enUTM = maxMensual / utm;
      const tramo = TRAMOS_IUT.find(t => enUTM > t.desde && enUTM <= t.hasta) || TRAMOS_IUT[0];
      const tasaPct = Math.round(tramo.tasa * 100);

      return {
        ...t, _contrato: contrato, liqs,
        totalImp, totalNoImp, totalAfp, totalSalud, totalCes, totalIUT, totalLiq,
        tasaPct, mesesConLiq: liqs.length,
        exento: totalIUT === 0,
      };
    })
    .filter(Boolean);

  const filtrados = resumenPorTrabajador.filter(t => {
    const q = busqueda.toLowerCase();
    return (
      (!busqueda || `${t.nombre} ${t.apellidoPaterno}`.toLowerCase().includes(q) || t.rut?.includes(busqueda)) &&
      (!filtroEmpresa || t._contrato?.empresa === filtroEmpresa)
    );
  });

  const totalPag = Math.ceil(filtrados.length / POR_PAGINA);
  const paginados = filtrados.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  // Stats globales
  const totalIUTAnual = filtrados.reduce((s, t) => s + t.totalIUT, 0);
  const totalRentaAnual = filtrados.reduce((s, t) => s + t.totalImp, 0);
  const conImpuesto = filtrados.filter(t => !t.exento).length;

  // Simulador tramo: mostrar tabla UTM dinámica
  const tramosConPesos = TRAMOS_IUT.map(t => ({
    ...t,
    desdeP: Math.round(t.desde * utm),
    hastaP: t.hasta === Infinity ? null : Math.round(t.hasta * utm),
  }));

  if (loading) return (
    <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
    </div>
  );

  return (
    <div className="space-y-6">

      {/* ── Configuración UTM + año ── */}
      <div className="rounded-md p-5" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex-1 min-w-[160px]">
            <p className="text-[14px] text-cuaderno-grafito mb-1.5">Año tributario</p>
            <select className={inp} value={anio} onChange={e => { setAnio(e.target.value); setPagina(1); }}>
              {[2022, 2023, 2024, 2025, 2026].map(y => <option key={y}>{y}</option>)}
            </select>
          </div>
          <div className="flex-1 min-w-[200px]">
            <p className="text-[14px] text-cuaderno-grafito mb-1.5">Valor UTM mensual ($)</p>
            <div className="flex gap-2">
              <input className={`${inp} flex-1`} value={utmInput}
                onChange={e => setUtmInput(e.target.value.replace(/\D/g, ''))}
                onKeyDown={e => e.key === 'Enter' && aplicarUtm()}
                placeholder={String(UTM_DEFAULT)} />
              <button onClick={aplicarUtm} className="px-4 py-2.5 bg-cuaderno-tinta text-cuaderno-hoja text-[16px] rounded-md hover:opacity-90 transition-all">
                Aplicar
              </button>
            </div>
            <p className="text-[13px] text-cuaderno-grafito mt-1">UTM activa: <strong>${utm.toLocaleString('es-CL')}</strong> · Actualizar según tabla SII mensual</p>
          </div>
          <button onClick={() => setModalTramos(true)}
            className="px-4 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md transition-colors whitespace-nowrap">
            Ver tabla tramos IUT
          </button>
          <div className="flex-1 min-w-[150px]">
            <p className="text-[14px] text-cuaderno-grafito mb-1.5">Empresa</p>
            <select className={inp} value={filtroEmpresa} onChange={e => { setFiltroEmpresa(e.target.value); setPagina(1); }}>
              <option value="">Todas</option>
              {EMPRESAS.map(e => <option key={e}>{e}</option>)}
            </select>
          </div>
        </div>
      </div>

      {/* ── Stats ── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          ['Trabajadores en nómina', filtrados.length, 'text-cuaderno-tinta', false],
          ['Con impuesto 2ª Cat.', conImpuesto, conImpuesto > 0 ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito', false],
          ['Total IUT año ' + anio, `$${Math.round(totalIUTAnual / 1000)}K`, 'text-cuaderno-tinta', true],
          ['Renta imponible anual', `$${Math.round(totalRentaAnual / 1000000).toFixed(1)}M`, 'text-cuaderno-tinta', true],
        ].map(([l, v, c, m]) => (
          <div key={l} className="rounded-md px-5 py-4" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
            <p className="text-[14px] text-cuaderno-grafito ">{l}</p>
            <p className={`${m ? 'text-[24px]' : 'text-[32px]'} ${c} mt-1`}>{v}</p>
          </div>
        ))}
      </div>

      {/* ── Tabla resumen por trabajador ── */}
      <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
        <div className="px-5 py-4 flex items-center justify-between" style={{ background: "#F5F8EF" }}>
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-cuaderno-hoja rounded-md flex items-center justify-center flex-shrink-0">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z" /></svg>
            </div>
            <div>
              <h2 className="text-[18px] text-cuaderno-tinta flex items-center gap-2">
                Impuesto 2ª Categoría — {anio}
                <span className="text-[14px] text-cuaderno-tinta px-2">{filtrados.length}</span>
              </h2>
              <p className="text-[14px] text-cuaderno-grafito mt-0.5">Art. 42 N°1 LIR · UTM ${utm.toLocaleString('es-CL')} · Certificado 1887</p>
            </div>
          </div>
        </div>

        {/* Filtro búsqueda */}
        <div className="px-5 py-3 border-b border-cuaderno-renglon bg-cuaderno-papel/50">
          <div className="relative max-w-sm">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /></svg>
            <input className="w-full pl-9 pr-4 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" placeholder="Buscar trabajador..." value={busqueda} onChange={e => { setBusqueda(e.target.value); setPagina(1); }} />
          </div>
        </div>

        {filtrados.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-cuaderno-grafito">
            <span className="text-[32px] mb-3"></span>
            <p className=" text-[16px]">Sin liquidaciones registradas para {anio}</p>
            <p className="text-[14px] mt-1">Registra liquidaciones en la pestaña Remuneraciones</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[950px]">
              <thead>
                <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                  {['Trabajador', 'Meses', 'Renta anual imp.', 'AFP anual', 'Salud anual', 'Ces.+SIS anual', 'IUT 2ª Cat.', 'Tasa aprox.', 'Líquido anual', 'Acciones'].map(h => (
                    <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-cuaderno-renglon">
                {paginados.map(row => {
                  const ini = `${row.nombre?.[0] || ''}${row.apellidoPaterno?.[0] || ''}`;
                  return (
                    <tr key={row.id} className="transition-colors" style={{}} onMouseEnter={e => e.currentTarget.style.background = "#DCD6F0"} onMouseLeave={e => e.currentTarget.style.background = ""}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-md flex items-center justify-center text-cuaderno-tinta text-[14px] flex-shrink-0" style={{ background: "#F5F8EF", boxShadow: "none" }}>{ini}</div>
                          <div>
                            <p className=" text-cuaderno-tinta text-[16px]">{row.nombre} {row.apellidoPaterno}</p>
                            <p className="text-[14px] text-cuaderno-grafito">{row.afp || '—'} · {row._contrato?.empresa || '—'}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta text-center">{row.mesesConLiq}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">${row.totalImp.toLocaleString('es-CL')}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-roja">-${row.totalAfp.toLocaleString('es-CL')}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-roja">-${row.totalSalud.toLocaleString('es-CL')}</td>
                      <td className="px-4 py-3 text-[16px] text-cuaderno-roja">-${row.totalCes.toLocaleString('es-CL')}</td>
                      <td className="px-4 py-3">
                        {row.exento
                          ? <span className="text-[14px] text-cuaderno-grafito px-2">Exento</span>
                          : <span className="text-[16px] text-cuaderno-tinta">-${row.totalIUT.toLocaleString('es-CL')}</span>
                        }
                      </td>
                      <td className="px-4 py-3">
                        <span className={`text-[14px] px-2 py-0.5 rounded-full ${row.tasaPct === 0 ? 'bg-cuaderno-papel text-cuaderno-grafito' :
                            row.tasaPct <= 8 ? 'bg-cuaderno-papel text-cuaderno-tinta' :
                              row.tasaPct <= 23 ? 'bg-cuaderno-durazno text-cuaderno-margen' :
                                'bg-cuaderno-papel text-cuaderno-tinta'}`}>
                          {row.tasaPct}%
                        </span>
                      </td>
                      <td className="px-4 py-3 text-cuaderno-verde text-[16px]">${row.totalLiq.toLocaleString('es-CL')}</td>
                      <td className="px-4 py-3">
                        <button
                          onClick={() => generarCertificadoAnual(row, row._contrato, row.liqs, anio)}
                          className="flex items-center gap-1 px-2.5 py-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta text-[14px] rounded-md transition-colors"
                          title="Certificado Anual / Form. 1887">
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                          F-1887
                        </button>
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

      {/* ── Modal tabla tramos ── */}
      {modalTramos && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={() => setModalTramos(false)} />
          <div className="relative bg-cuaderno-hoja rounded-md w-full max-w-xl overflow-hidden">
            <div className="px-5 py-4 flex items-center justify-between" style={{ background: "#F5F8EF" }}>
              <div>
                <h3 className="text-[18px] text-cuaderno-tinta">Tabla IUT 2ª Categoría</h3>
                <p className="text-[14px] text-cuaderno-grafito mt-0.5">Art. 42 N°1 LIR · UTM ${utm.toLocaleString('es-CL')}</p>
              </div>
              <button onClick={() => setModalTramos(false)} className="w-8 h-8 bg-cuaderno-hoja hover:bg-cuaderno-hoja rounded-md flex items-center justify-center text-cuaderno-tinta transition-colors">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="p-5">
              <table className="w-full text-[16px] border-collapse">
                <thead>
                  <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))] text-cuaderno-grafito">
                    <th className="px-3 py-2 text-left text-[14px] ">Tramo UTM</th>
                    <th className="px-3 py-2 text-left text-[14px] ">Desde ($)</th>
                    <th className="px-3 py-2 text-left text-[14px] ">Hasta ($)</th>
                    <th className="px-3 py-2 text-left text-[14px] ">Tasa</th>
                  </tr>
                </thead>
                <tbody>
                  {tramosConPesos.map((t, i) => (
                    <tr key={i} className={`${i % 2 === 0 ? 'bg-cuaderno-papel' : ''}`}>
                      <td className="px-3 py-2 text-cuaderno-tinta">
                        {t.desde} – {t.hasta === Infinity ? '∞' : t.hasta} UTM
                      </td>
                      <td className="px-3 py-2 text-cuaderno-tinta">${t.desdeP.toLocaleString('es-CL')}</td>
                      <td className="px-3 py-2 text-cuaderno-tinta">{t.hastaP ? `$${t.hastaP.toLocaleString('es-CL')}` : 'Sin tope'}</td>
                      <td className="px-3 py-2">
                        <span className={` px-2 py-0.5 rounded-full text-[14px] ${t.tasa === 0 ? 'bg-cuaderno-papel text-cuaderno-grafito' :
                            t.tasa <= 0.08 ? 'bg-cuaderno-papel text-cuaderno-tinta' :
                              t.tasa <= 0.23 ? 'bg-cuaderno-durazno text-cuaderno-margen' :
                                'bg-cuaderno-papel text-cuaderno-tinta'}`}>
                          {t.tasa === 0 ? 'Exento' : `${Math.round(t.tasa * 100)}%`}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-[14px] text-cuaderno-grafito mt-3">* Tabla referencial 2024. Actualizar UTM mensualmente según SII (sii.cl). La rebaja en pesos se aplica internamente en el cálculo.</p>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

function OldAsistenciaSection() {
  const { empresaId } = useEmpresa();
  const now = new Date();
  const hoy = { anio: now.getFullYear(), mes: now.getMonth(), dia: now.getDate() };
  const fmt2 = n => String(n).padStart(2, '0');
  const diaKey = fmt2(hoy.dia);

  const [vista, setVista] = useState('hoy');    // 'hoy' | 'historial'
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [marcacionesHoy, setMarcacionesHoy] = useState({});  // { docId: { entrada, salida, ... } }
  const [historial, setHistorial] = useState([]);
  const [loadingBase, setLoadingBase] = useState(true);
  const [filtroMes, setFiltroMes] = useState(fmt2(hoy.mes + 1));
  const [filtroAnio, setFiltroAnio] = useState(String(hoy.anio));
  const [busqueda, setBusqueda] = useState('');
  const [pagina, setPagina] = useState(1);
  const [editModal, setEditModal] = useState(null); // { trabajador, registro, docId, diaKey }
  const [confirm, setConfirm] = useState(null);
  const POR_PAGINA = 15;

  // ── Cargar trabajadores y contratos una sola vez ──
  useEffect(() => {
    Promise.all([
      fetchTrabajadores(empresaId),
      getDocs(collection(db, 'empresas', empresaId, 'contratos')),
    ]).then(([trabajadoresList, cSnap]) => {
      setTrabajadores(trabajadoresList);
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLoadingBase(false);
    });
  }, []);

  // ── Tiempo real: marcaciones del día de hoy ──
  // Escucha documentos individuales por trabajador (patrón: ${uid}_${anio}_${mes})
  // para evitar una query de colección completa que causa errores 400 en el WebChannel
  useEffect(() => {
    if (vista !== 'hoy' || loadingBase) return;
    const mesStr = fmt2(hoy.mes + 1);
    const activosConPortal = trabajadores.filter(t => (!t.estado || t.estado === 'activo') && t.portalUid);

    setMarcacionesHoy({});
    if (activosConPortal.length === 0) return;

    const unsubs = activosConPortal.map(t => {
      const docId = `${t.portalUid}_${hoy.anio}_${mesStr}`;
      const ref = doc(db, 'empresas', empresaId, 'asistencia', docId);
      return onSnapshot(ref, snap => {
        setMarcacionesHoy(prev => {
          if (!snap.exists()) return prev;
          const data = snap.data();
          return {
            ...prev,
            [t.portalUid]: {
              docId: snap.id,
              entrada: data.registros?.[diaKey]?.entrada || null,
              salida: data.registros?.[diaKey]?.salida || null,
              gps_e: data.registros?.[diaKey]?.gps_e || null,
              gps_s: data.registros?.[diaKey]?.gps_s || null,
              modificaciones: data.modificaciones || [],
            },
          };
        });
      });
    });

    return () => unsubs.forEach(u => u());
  }, [vista, loadingBase, trabajadores, empresaId, hoy.anio, hoy.mes, diaKey]);

  // ── Detectar y vincular trabajadores sin portalUid que ya marcaron asistencia ──
  // Ocurre cuando la cuenta se creó de forma distinta a crearCuentas() y portalUid no quedó guardado
  useEffect(() => {
    if (loadingBase || !empresaId) return;
    const sinPortal = trabajadores.filter(t => (!t.estado || t.estado === 'activo') && !t.portalUid);
    if (sinPortal.length === 0) return;

    const mesStr = fmt2(hoy.mes + 1);
    getDocs(collection(db, 'empresas', empresaId, 'asistencia')).then(snap => {
      const portalUidsConocidos = new Set(trabajadores.filter(t => t.portalUid).map(t => t.portalUid));
      const vinculaciones = {};

      snap.docs.forEach(d => {
        const data = d.data();
        if (String(data.anio) !== String(hoy.anio) || data.mes !== mesStr) return;
        if (portalUidsConocidos.has(data.trabajadorId)) return;

        const nombreDoc = (data.trabajadorNombre || '').trim().toLowerCase();
        const match = sinPortal.find(t => {
          const nombreT = `${t.nombre || ''} ${t.apellidoPaterno || ''}`.trim().toLowerCase();
          const emailPrefix = (t.email || '').split('@')[0].toLowerCase();
          // Coincidencia por nombre completo O por prefijo de email
          // (cuando trabajador=null en portal, trabajadorNombre = email.split('@')[0])
          return nombreT === nombreDoc || (emailPrefix && emailPrefix === nombreDoc);
        });
        if (match && !vinculaciones[match.id]) {
          vinculaciones[match.id] = {
            portalUid: data.trabajadorId,
            marcacion: {
              docId: d.id,
              entrada: data.registros?.[diaKey]?.entrada || null,
              salida: data.registros?.[diaKey]?.salida || null,
              gps_e: data.registros?.[diaKey]?.gps_e || null,
              gps_s: data.registros?.[diaKey]?.gps_s || null,
              modificaciones: data.modificaciones || [],
            },
          };
        }
      });

      if (Object.keys(vinculaciones).length === 0) return;

      // Actualizar estado local con el portalUid detectado (dispara re-run del listener)
      setTrabajadores(prev => prev.map(t =>
        vinculaciones[t.id] ? { ...t, portalUid: vinculaciones[t.id].portalUid } : t
      ));
      // Mostrar marcaciones de inmediato
      setMarcacionesHoy(prev => {
        const next = { ...prev };
        Object.values(vinculaciones).forEach(({ portalUid, marcacion }) => { next[portalUid] = marcacion; });
        return next;
      });
      // Persistir en Firestore para futuras sesiones
      Object.entries(vinculaciones).forEach(([tDocId, { portalUid }]) => {
        updateDoc(doc(db, 'empresas', empresaId, 'trabajadores', tDocId), { portalUid })
          .catch(err => console.error('Error vinculando portalUid:', err));
      });
    }).catch(err => console.error('Error fallback asistencia:', err));
  }, [loadingBase, empresaId, trabajadores]); // re-run si cambian trabajadores (p.ej. al vincular)

  // ── Cargar historial cuando se cambia de vista ──
  useEffect(() => {
    if (vista !== 'historial') return;
    getDocs(query(collection(db, 'empresas', empresaId, 'asistencia'), orderBy('anio', 'desc')))
      .then(snap => setHistorial(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
  }, [vista]);

  // ── Helpers ──
  function fmtHora(ts) {
    if (!ts) return null;
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    return `${fmt2(d.getHours())}:${fmt2(d.getMinutes())}`;
  }
  function diffHoras(ts1, ts2) {
    if (!ts1 || !ts2) return null;
    const d1 = ts1.toDate ? ts1.toDate() : new Date(ts1);
    const d2 = ts2.toDate ? ts2.toDate() : new Date(ts2);
    const mins = Math.round((d2 - d1) / 60000);
    return `${Math.floor(mins / 60)}h ${fmt2(mins % 60)}m`;
  }

  // ── Estadísticas del día ──
  // Solo trabajadores activos que TIENEN cuenta de portal (portalUid)
  // Los que no tienen cuenta no pueden marcar, no los contamos como "sin marcar"
  const activos = trabajadores.filter(t => !t.estado || t.estado === 'activo');
  const activosSinPortal = activos; // nombre mantenido por compatibilidad con el render
  const conPortal = activos.filter(t => t.portalUid);
  const conEntrada = conPortal.filter(t => marcacionesHoy[t.portalUid]?.entrada);
  const conJornada = conPortal.filter(t => {
    const m = marcacionesHoy[t.portalUid];
    return m?.entrada && m?.salida;
  });
  const sinMarcar = conPortal.filter(t => !marcacionesHoy[t.portalUid]?.entrada);

  // ── Guardar edición con log de auditoría ──
  async function guardarEdicion({ docId, trabajadorId, dKey, entrada, salida, justificacion, adminEmail }) {
    const ref = doc(db, 'empresas', empresaId, 'asistencia', docId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const data = snap.data();

    const regActual = data.registros?.[dKey] || {};
    const modLog = {
      campo: `registros.${dKey}`,
      valorAntes: { entrada: regActual.entrada || null, salida: regActual.salida || null },
      valorDespues: { entrada, salida },
      justificacion,
      modificadoPor: adminEmail || 'admin',
      timestamp: serverTimestamp(),
    };

    await updateDoc(ref, {
      [`registros.${dKey}.entrada`]: entrada,
      [`registros.${dKey}.salida`]: salida,
      modificaciones: [...(data.modificaciones || []), modLog],
    });
    setEditModal(null);
  }

  // ── Componente modal de edición ──
  function ModalEdicion({ item, onClose }) {
    const [entrada, setEntrada] = useState(item.entrada ? fmtHora(item.entrada) : '');
    const [salida, setSalida] = useState(item.salida ? fmtHora(item.salida) : '');
    const [justificacion, setJustificacion] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    async function handleSave() {
      if (!justificacion.trim()) { setError('La justificación es obligatoria para modificar un registro.'); return; }
      setSaving(true);
      try {
        // Convertir HH:MM a timestamp del mismo día
        function toTs(horaStr) {
          if (!horaStr) return null;
          const [h, m] = horaStr.split(':').map(Number);
          const d = new Date(hoy.anio, hoy.mes, parseInt(item.diaKey));
          d.setHours(h, m, 0, 0);
          return d;
        }
        await guardarEdicion({
          docId: item.docId,
          trabajadorId: item.trabajadorUid,
          dKey: item.diaKey,
          entrada: toTs(entrada),
          salida: toTs(salida),
          justificacion: justificacion.trim(),
          adminEmail: auth.currentUser?.email || 'admin',
        });
      } catch (e) { setError('Error al guardar: ' + e.message); }
      finally { setSaving(false); }
    }

    const inp2 = 'w-full border-2 border-cuaderno-renglon rounded-md px-3 py-2.5 text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja transition-colors';

    return (
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4">
        <div className="fixed inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={onClose} />
        <div className="relative bg-cuaderno-hoja rounded-md w-full max-w-sm p-6">
          <div className="flex items-center gap-3 mb-5">
            <div className="w-10 h-10 rounded-md flex items-center justify-center" style={{ background: 'rgba(31,43,69,0.08)', border: '1px solid rgba(31,43,69,0.15)' }}>
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
            </div>
            <div>
              <h3 className=" text-cuaderno-tinta text-[18px]">Editar registro</h3>
              <p className="text-[14px] text-cuaderno-grafito">{item.nombre} · {item.diaKey}/{fmt2(hoy.mes + 1)}/{hoy.anio}</p>
            </div>
          </div>

          <div className="space-y-3 mb-4">
            <div>
              <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Hora entrada</label>
              <input type="time" className={inp2} value={entrada} onChange={e => setEntrada(e.target.value)} />
            </div>
            <div>
              <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Hora salida</label>
              <input type="time" className={inp2} value={salida} onChange={e => setSalida(e.target.value)} />
            </div>
            <div>
              <label className="block text-[14px] text-cuaderno-grafito mb-1.5">
                Justificación <span className="text-cuaderno-roja">*</span>
              </label>
              <textarea
                className={`${inp2} resize-none`} rows={3}
                placeholder="Motivo de la modificación (ej: el trabajador olvidó marcar salida)"
                value={justificacion} onChange={e => setJustificacion(e.target.value)}
              />
              <p className="text-[13px] text-cuaderno-grafito mt-1">Queda registrado en el log de auditoría para fiscalización DT.</p>
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2 bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-3 py-2.5 text-[14px] text-cuaderno-roja mb-3">
              <svg className="w-4 h-4 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
              {error}
            </div>
          )}

          {/* Log auditoría previo */}
          {item.modificaciones?.length > 0 && (
            <div className="mb-4 border border-cuaderno-renglon rounded-md overflow-hidden">
              <div className="px-3 py-2 bg-cuaderno-papel text-[13px] text-cuaderno-grafito ">
                Historial de cambios ({item.modificaciones.length})
              </div>
              <div className="max-h-28 overflow-y-auto divide-y divide-cuaderno-renglon">
                {item.modificaciones.slice(-3).map((m, i) => (
                  <div key={i} className="px-3 py-2">
                    <p className="text-[14px] text-cuaderno-tinta ">{m.justificacion}</p>
                    <p className="text-[13px] text-cuaderno-grafito mt-0.5">{m.modificadoPor}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex gap-2">
            <button onClick={onClose} className="flex-1 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta rounded-md text-[16px] transition-colors">Cancelar</button>
            <button onClick={handleSave} disabled={saving} className="flex-1 py-2.5 text-cuaderno-tinta rounded-md text-[16px] transition-all disabled:opacity-50" style={{ background: '#F5F8EF', boxShadow: 'none' }}>
              {saving ? 'Guardando...' : 'Guardar'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Vista HOY ──
  const activosFiltradosHoy = activosSinPortal.filter(t => {
    const q = busqueda.toLowerCase();
    return !q || `${t.nombre} ${t.apellidoPaterno} ${t.rut || ''}`.toLowerCase().includes(q);
  });

  // ── Vista HISTORIAL ──
  const enriquecidos = historial.map(r => {
    let trabajador = trabajadores.find(t => t.id === r.trabajadorId || t.portalUid === r.trabajadorId);
    // Fallback: match by nombre/email when portalUid isn't linked yet
    if (!trabajador && r.trabajadorNombre) {
      const nombreDoc = r.trabajadorNombre.trim().toLowerCase();
      trabajador = trabajadores.find(t => {
        const nombreT = `${t.nombre || ''} ${t.apellidoPaterno || ''}`.trim().toLowerCase();
        const emailPrefix = (t.email || '').split('@')[0].toLowerCase();
        return nombreT === nombreDoc || (emailPrefix && emailPrefix === nombreDoc);
      });
    }
    const contrato = contratos.find(c => c.trabajadorId === trabajador?.id);
    return { ...r, _trabajador: trabajador, _contrato: contrato };
  }).filter(r => {
    const q = busqueda.toLowerCase();
    const nombre = `${r._trabajador?.nombre || ''} ${r._trabajador?.apellidoPaterno || ''}`.toLowerCase();
    return (
      (!filtroMes || r.mes === filtroMes) &&
      (!filtroAnio || String(r.anio) === filtroAnio) &&
      (!busqueda || nombre.includes(q) || r._trabajador?.rut?.includes(busqueda))
    );
  });
  const totalPag = Math.ceil(enriquecidos.length / POR_PAGINA);
  const paginados = enriquecidos.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA);

  return (
    <>
      {/* ── HEADER con toggle de vista ── */}
      <div className="flex items-center justify-between mb-5 flex-wrap gap-3">
        <div>
          <h2 className="text-[22px] text-cuaderno-tinta ">Asistencia</h2>
          <p className="text-[14px] text-cuaderno-grafito mt-0.5">Art. 22 CT · Registro electrónico de jornada</p>
        </div>
        <div className="flex gap-1.5 p-1 rounded-md" style={{ background: 'rgba(31,43,69,0.04)' }}>
          {[
            { id: 'hoy', label: 'Hoy en tiempo real' },
            { id: 'historial', label: 'Historial mensual' },
          ].map(v => (
            <button key={v.id} onClick={() => { setVista(v.id); setBusqueda(''); setPagina(1); }}
              className="px-4 py-2 rounded-md text-[14px] transition-all"
              style={vista === v.id
                ? { background: '#F5F8EF', color: '#1F2B45', boxShadow: 'none' }
                : { color: '#5F635B' }
              }>
              {v.label}
            </button>
          ))}
        </div>
      </div>

      {/* ════════════════════════════════
          VISTA: HOY EN TIEMPO REAL
      ════════════════════════════════ */}
      {vista === 'hoy' && (
        <>
          {/* Stats del día */}
          <div className="grid grid-cols-3 gap-3 mb-5">
            {[
              { label: 'Sin marcar', value: sinMarcar.length, color: 'text-cuaderno-roja', bg: 'bg-cuaderno-rosa/60 border-cuaderno-columna', dot: 'bg-cuaderno-rosa' },
              { label: 'En jornada', value: conEntrada.length - conJornada.length, color: 'text-cuaderno-margen', bg: 'bg-cuaderno-durazno/60 border-cuaderno-columna', dot: 'bg-cuaderno-durazno' },
              { label: 'Jornada completa', value: conJornada.length, color: 'text-cuaderno-verde', bg: 'bg-cuaderno-menta/60 border-cuaderno-columna', dot: 'bg-cuaderno-menta' },
            ].map(s => (
              <div key={s.label} className={`rounded-md px-4 py-3 border ${s.bg}`}>
                <div className="flex items-center gap-1.5 mb-1">
                  <div className={`w-2 h-2 rounded-full ${s.dot}`} />
                  <span className="text-[13px] text-cuaderno-grafito ">{s.label}</span>
                </div>
                <p className={`text-[28px] ${s.color}`}>{s.value}</p>
              </div>
            ))}
          </div>

          {/* Alerta si hay trabajadores sin marcar */}
          {sinMarcar.length > 0 && (
            <div className="flex items-center gap-3 bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-4 py-3 mb-5">
              <div className="w-2 h-2 rounded-full bg-cuaderno-durazno animate-pulse flex-shrink-0" />
              <p className="text-[16px] text-cuaderno-margen">
                {sinMarcar.length} trabajador{sinMarcar.length > 1 ? 'es' : ''} aún no {sinMarcar.length > 1 ? 'han marcado' : 'ha marcado'} entrada hoy
              </p>
            </div>
          )}

          {/* Búsqueda */}
          <div className="relative mb-4">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /></svg>
            <input className="w-full pl-9 pr-4 py-2.5 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" placeholder="Buscar trabajador..." value={busqueda} onChange={e => setBusqueda(e.target.value)} />
          </div>

          {/* Tabla tiempo real */}
          <div className="rounded-md overflow-hidden" style={{ background: '#F5F8EF', border: '1px solid rgba(31,43,69,0.06)', boxShadow: 'none' }}>
            <div className="px-5 py-3 flex items-center justify-between" style={{ background: '#F5F8EF' }}>
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-cuaderno-menta animate-pulse" />
                <span className="text-[16px] text-cuaderno-tinta">
                  {now.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' })}
                </span>
              </div>
              <span className="text-[14px] text-cuaderno-grafito">{activosFiltradosHoy.length} trabajadores activos</span>
            </div>

            {loadingBase ? (
              <div className="flex items-center justify-center py-16">
                <div className="w-8 h-8 rounded-full animate-spin" style={{ border: '2px solid rgba(31,43,69,0.15)', borderTopColor: '#1F2B45' }} />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px]">
                  <thead>
                    <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                      {['Trabajador', 'Estado', 'Entrada', 'Salida', 'Horas', 'Acciones'].map(h => (
                        <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-cuaderno-renglon">
                    {activosFiltradosHoy.map(t => {
                      // portalUid = uid de Firebase Auth = key en marcacionesHoy
                      const uid = t.portalUid;
                      const marc = uid ? (marcacionesHoy[uid] || {}) : {};
                      const ini = `${t.nombre?.[0] || ''}${t.apellidoPaterno?.[0] || ''}`.toUpperCase();
                      const nombre = `${t.nombre} ${t.apellidoPaterno}`.trim();

                      let estadoBadge, estadoLabel;
                      if (!uid) {
                        estadoBadge = 'bg-cuaderno-papel text-cuaderno-grafito';
                        estadoLabel = '○ Sin cuenta';
                      } else if (marc.entrada && marc.salida) {
                        estadoBadge = 'bg-cuaderno-menta text-cuaderno-verde';
                        estadoLabel = '✓ Completa';
                      } else if (marc.entrada) {
                        estadoBadge = 'bg-cuaderno-durazno text-cuaderno-margen';
                        estadoLabel = '● En jornada';
                      } else {
                        estadoBadge = 'bg-cuaderno-rosa text-cuaderno-roja';
                        estadoLabel = '— Sin marcar';
                      }

                      return (
                        <tr key={t.id} className="transition-colors" onMouseEnter={e => e.currentTarget.style.background = '#DCD6F0'} onMouseLeave={e => e.currentTarget.style.background = ''}>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 rounded-md flex items-center justify-center text-cuaderno-tinta text-[14px] flex-shrink-0" style={{ background: '#F5F8EF' }}>{ini}</div>
                              <div>
                                <p className=" text-cuaderno-tinta text-[16px]">{nombre}</p>
                                <p className="text-[14px] text-cuaderno-grafito ">{t.rut || '—'}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <span className={`inline-flex px-2.5 py-1 rounded-full text-[14px] ${estadoBadge}`}>{estadoLabel}</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className=" text-[16px] text-cuaderno-tinta">
                              {marc.entrada ? fmtHora(marc.entrada) : <span className="text-cuaderno-columna">—</span>}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <span className=" text-[16px] text-cuaderno-tinta">
                              {marc.salida ? fmtHora(marc.salida) : <span className="text-cuaderno-columna">—</span>}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <span className=" text-[16px] text-cuaderno-verde ">
                              {marc.entrada && marc.salida ? diffHoras(marc.entrada, marc.salida) : <span className="text-cuaderno-columna">—</span>}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            {marc.docId && (
                              <button
                                onClick={() => setEditModal({
                                  nombre, diaKey, docId: marc.docId,
                                  trabajadorUid: uid,
                                  entrada: marc.entrada,
                                  salida: marc.salida,
                                  modificaciones: marc.modificaciones || [],
                                })}
                                className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors"
                                title="Editar registro con justificación"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {/* ════════════════════════════════
          VISTA: HISTORIAL MENSUAL
      ════════════════════════════════ */}
      {vista === 'historial' && (
        <>
          <div className="rounded-md overflow-hidden mb-2" style={{ background: '#F5F8EF', border: '1px solid rgba(31,43,69,0.06)', boxShadow: 'none' }}>
            <div className="px-5 py-4 flex items-center justify-between" style={{ background: '#F5F8EF' }}>
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 bg-cuaderno-hoja rounded-md flex items-center justify-center">
                  <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                </div>
                <div>
                  <h2 className="text-[18px] text-cuaderno-tinta">Historial de asistencia</h2>
                  <p className="text-[14px] text-cuaderno-grafito mt-0.5">Art. 22 CT · Horas extra Art. 31–32 CT</p>
                </div>
              </div>
            </div>

            {/* Filtros historial */}
            <div className="px-5 py-3 border-b flex flex-wrap gap-2" style={{ borderColor: 'rgba(31,43,69,0.05)', background: 'rgba(220,214,240,0.8)' }}>
              <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta" value={filtroMes} onChange={e => { setFiltroMes(e.target.value); setPagina(1); }}>
                <option value="">Todos los meses</option>
                {MESES.map((m, i) => <option key={m} value={fmt2(i + 1)}>{m}</option>)}
              </select>
              <select className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta" value={filtroAnio} onChange={e => { setFiltroAnio(e.target.value); setPagina(1); }}>
                {[2023, 2024, 2025, 2026].map(y => <option key={y}>{y}</option>)}
              </select>
              <div className="relative flex-1 min-w-[150px]">
                <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" /></svg>
                <input className="w-full pl-9 pr-4 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" placeholder="Buscar trabajador..." value={busqueda} onChange={e => { setBusqueda(e.target.value); setPagina(1); }} />
              </div>
            </div>

            {paginados.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-cuaderno-grafito">
                <svg className="w-12 h-12 opacity-20 mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
                <p className=" text-[16px]">Sin registros para este período</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[700px]">
                  <thead>
                    <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                      {['Trabajador', 'Período', 'Días registrados', 'Modificaciones', 'Acciones'].map(h => (
                        <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-cuaderno-renglon">
                    {paginados.map(row => {
                      const ini = `${row._trabajador?.nombre?.[0] || ''}${row._trabajador?.apellidoPaterno?.[0] || ''}`;
                      const diasConEntrada = Object.values(row.registros || {}).filter(r => r.entrada).length;
                      const mods = (row.modificaciones || []).length;
                      return (
                        <tr key={row.id} className="transition-colors" onMouseEnter={e => e.currentTarget.style.background = '#DCD6F0'} onMouseLeave={e => e.currentTarget.style.background = ''}>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 rounded-md flex items-center justify-center text-cuaderno-tinta text-[14px]" style={{ background: '#F5F8EF' }}>{ini}</div>
                              <div>
                                <p className=" text-cuaderno-tinta text-[16px]">{row._trabajador?.nombre || '—'} {row._trabajador?.apellidoPaterno || ''}</p>
                                <p className="text-[14px] text-cuaderno-grafito ">{row._trabajador?.rut || '—'}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{MESES[parseInt(row.mes) - 1] || '—'} {row.anio}</td>
                          <td className="px-4 py-3">
                            <span className="text-[20px] text-cuaderno-verde">{diasConEntrada}</span>
                            <span className="text-[14px] text-cuaderno-grafito ml-1">días</span>
                          </td>
                          <td className="px-4 py-3">
                            {mods > 0
                              ? <span className="inline-flex items-center gap-1 px-2 text-[14px] text-cuaderno-margen resaltado resaltado-durazno">
                                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                                {mods} cambio{mods > 1 ? 's' : ''}
                              </span>
                              : <span className="text-[14px] text-cuaderno-columna">Sin cambios</span>
                            }
                          </td>
                          <td className="px-4 py-3">
                            <button onClick={() => exportarAsistenciaCSV(row._trabajador, row._contrato, row.registros || {}, row.mes, row.anio)}
                              className="p-1.5 bg-cuaderno-menta/60 hover:bg-cuaderno-menta text-cuaderno-verde rounded-md transition-colors" title="Exportar CSV">
                              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                            </button>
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
                <p className="text-[14px] text-cuaderno-grafito">Mostrando {(pagina - 1) * POR_PAGINA + 1}–{Math.min(pagina * POR_PAGINA, enriquecidos.length)} de <strong>{enriquecidos.length}</strong></p>
                <div className="flex gap-1">
                  <button disabled={pagina === 1} onClick={() => setPagina(p => p - 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md">← Ant</button>
                  <button disabled={pagina === totalPag} onClick={() => setPagina(p => p + 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border-2 border-cuaderno-renglon hover:border-cuaderno-columna hover:text-cuaderno-tinta disabled:opacity-40 rounded-md">Sig →</button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Modal edición con justificación */}
      {editModal && <ModalEdicion item={editModal} onClose={() => setEditModal(null)} />}
    </>
  );
}


// ─── Organigrama ──────────────────────────────────────────────────────────────
// Arma el árbol real de reporte usando `jefeDirectoId`. Las fichas que aún
// tienen el jefe escrito a mano (`jefeDirecto` en texto) no se pueden enlazar,
// así que caen en un grupo aparte y se avisa para que las reasignen.
//
// El líquido se muestra en dos sabores:
//   • REAL       → última liquidación cargada del trabajador
//   • PROYECTADO → calculado desde el contrato vigente cuando no hay liquidación
// Se distinguen visualmente para no confundir un dato pagado con una estimación.
function Organigrama({ trabajadores, contratos, liquidaciones = [], filtroEmpresa }) {
  const { empresa } = useEmpresa();
  const [expandidos, setExpandidos] = useState({});
  const [verSueldos, setVerSueldos] = useState(true);
  // 'lista' recorre una rama cómodamente; 'arbol' muestra la forma de la
  // organización — cuántos niveles hay y dónde el tramo de control se ensancha.
  const [vista, setVista] = useState('arbol');

  const activos = trabajadores.filter(t =>
    t.estado === 'activo' && (!filtroEmpresa || t.empresa === filtroEmpresa)
  );

  const fmtM = n => `$${Math.round(n || 0).toLocaleString('es-CL')}`;
  const nombreDe = t => [t?.nombre, t?.apellidoPaterno].filter(Boolean).join(' ');

  // ── Datos económicos por trabajador ──────────────────────────
  const datosDe = (t) => {
    const contrato = contratos.find(c => c.trabajadorId === t.id && c.estado === 'vigente')
      || contratos.find(c => c.trabajadorId === t.id);
    const base = parseInt(contrato?.sueldoBase) || 0;

    // Liquidaciones del trabajador, la más reciente primero
    const propias = liquidaciones
      .filter(l => l.trabajadorId === t.id)
      .sort((a, b) => (b.anio - a.anio) || (b.mes - a.mes));
    const ultima = propias[0];

    let liquido = 0;
    let esReal = false;
    let periodo = '';

    if (ultima) {
      try {
        const calc = liquidacionDe(t, contrato, ultima);
        liquido = Math.max(0, calc?.liquido || 0);
        esReal = liquido > 0;
        periodo = `${MESES[(ultima.mes || 1) - 1]?.slice(0, 3)} ${ultima.anio || ''}`.trim();
      } catch { /* cae a proyectado */ }
    }

    // Fallback: proyectar desde el contrato vigente
    if (!esReal && contrato) {
      try {
        const calc = liquidacionDe(t, contrato, null);
        liquido = Math.max(0, calc?.liquido || 0);
      } catch { liquido = 0; }
    }

    return { contrato, base, liquido, esReal, periodo };
  };

  // ── Construcción del árbol ───────────────────────────────────
  const idsActivos = new Set(activos.map(t => t.id));

  // Un jefe que no está activo o que no existe se trata como sin jefe,
  // para que su equipo no desaparezca del organigrama.
  const jefeVigenteDe = (t) =>
    t.jefeDirectoId && idsActivos.has(t.jefeDirectoId) && t.jefeDirectoId !== t.id
      ? t.jefeDirectoId
      : null;

  const hijosPorJefe = {};
  activos.forEach(t => {
    const jid = jefeVigenteDe(t) || '__raiz__';
    (hijosPorJefe[jid] = hijosPorJefe[jid] || []).push(t);
  });
  Object.values(hijosPorJefe).forEach(arr =>
    arr.sort((a, b) => nombreDe(a).localeCompare(nombreDe(b)))
  );

  // Cuántas personas cuelgan de alguien, contando todos los niveles.
  // El set `vistos` corta cualquier ciclo (A jefe de B y B jefe de A).
  const contarEquipo = (id, vistos = new Set()) => {
    if (vistos.has(id)) return 0;
    vistos.add(id);
    const hijos = hijosPorJefe[id] || [];
    return hijos.reduce((s, h) => s + 1 + contarEquipo(h.id, vistos), 0);
  };

  const raices = hijosPorJefe['__raiz__'] || [];
  const sinVincular = activos.filter(t => !jefeVigenteDe(t) && t.jefeDirecto);

  const toggle = (id) => setExpandidos(e => ({ ...e, [id]: !(e[id] ?? true) }));

  // ── Nodo del árbol ───────────────────────────────────────────
  const Nodo = ({ t, nivel, vistos }) => {
    if (vistos.has(t.id)) return null;              // corta ciclos
    const nuevosVistos = new Set(vistos).add(t.id);

    const hijos = hijosPorJefe[t.id] || [];
    const abierto = expandidos[t.id] ?? true;
    const { contrato, base, liquido, esReal, periodo } = datosDe(t);
    const color = COLORES_AREA[t.area] || { bg: '#1F2B45', light: '#DCD6F0', text: '#1F2B45' };
    const ini = `${t.nombre?.[0] || ''}${t.apellidoPaterno?.[0] || ''}`.toUpperCase();
    const equipo = hijos.length ? contarEquipo(t.id) : 0;

    return (
      <div style={{ marginLeft: nivel === 0 ? 0 : 22 }}>
        <div className="relative">
          {/* Guía vertical del nivel */}
          {nivel > 0 && (
            <span className="absolute -left-[13px] top-0 bottom-0 w-px bg-cuaderno-separador" aria-hidden />
          )}
          {nivel > 0 && (
            <span className="absolute -left-[13px] top-6 w-3 h-px bg-cuaderno-separador" aria-hidden />
          )}

          <div className="flex items-center gap-2.5 rounded-md border px-3 py-2.5 mb-2 bg-cuaderno-hoja transition-shadow "
            style={{ borderColor: color.bg + '33' }}>

            {/* Expandir / colapsar */}
            {hijos.length > 0 ? (
              <button onClick={() => toggle(t.id)}
                className="w-5 h-5 rounded-md flex items-center justify-center text-cuaderno-grafito hover:bg-cuaderno-papel flex-shrink-0"
                title={abierto ? 'Contraer equipo' : 'Expandir equipo'}>
                <svg className={`w-3.5 h-3.5 transition-transform ${abierto ? 'rotate-90' : ''}`}
                  fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
              </button>
            ) : <span className="w-5 flex-shrink-0" />}

            <div className="w-8 h-8 rounded-md flex items-center justify-center text-cuaderno-tinta text-[14px] flex-shrink-0"
              style={{ background: color.bg }}>
              {ini}
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-[14px] text-cuaderno-tinta truncate">
                {nombreDe(t)}
                {equipo > 0 && (
                  <span className="ml-2 text-[13px] px-1.5 text-cuaderno-grafito">
                    {equipo} a cargo
                  </span>
                )}
              </p>
              <p className="text-[13px] truncate" style={{ color: color.text }}>
                {contrato?.cargo || t.cargo || 'Sin cargo'}
                {t.area ? ` · ${t.area}` : ''}
              </p>
            </div>

            {verSueldos && (
              <div className="text-right flex-shrink-0">
                <p className="text-[13px] text-cuaderno-grafito leading-tight">
                  Base {fmtM(base)}
                </p>
                <p className="text-[14px] leading-tight"
                  style={{ color: esReal ? '#2F6B4F' : '#1F2B45' }}>
                  {fmtM(liquido)}
                  <span className="ml-1 text-[13px] ">
                    {esReal ? 'líquido' : 'estim.'}
                  </span>
                </p>
                <p className="text-[13px] text-cuaderno-columna leading-tight">
                  {esReal ? periodo : 'sin liquidación'}
                </p>
              </div>
            )}
          </div>
        </div>

        {abierto && hijos.map(h => (
          <Nodo key={h.id} t={h} nivel={nivel + 1} vistos={nuevosVistos} />
        ))}
      </div>
    );
  };

  if (activos.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-cuaderno-grafito">
        <span className="text-[32px] mb-3"></span>
        <p className=" text-[16px]">Sin personal activo{filtroEmpresa ? ` en ${filtroEmpresa}` : ''}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">

      {/* Leyenda y controles */}
      <div className="flex flex-wrap items-center gap-3 justify-between">
        <div className="flex items-center gap-4 text-[14px] ">
          <span className="flex items-center gap-1.5 text-cuaderno-verde">
            <span className="w-2.5 h-2.5 rounded-full bg-cuaderno-verde inline-block" />
            Líquido real (última liquidación)
          </span>
          <span className="flex items-center gap-1.5 text-cuaderno-grafito">
            <span className="w-2.5 h-2.5 rounded-full bg-cuaderno-separador inline-block" />
            Estimado desde el contrato
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-md overflow-hidden border border-cuaderno-renglon">
            {[['arbol', 'Organigrama'], ['lista', 'Lista']].map(([id, label]) => (
              <button key={id} onClick={() => setVista(id)}
                className={`px-3 py-1.5 text-[14px] transition-colors ${
                  vista === id ? 'bg-cuaderno-tinta text-cuaderno-hoja' : 'bg-cuaderno-hoja text-cuaderno-grafito hover:bg-cuaderno-papel'}`}>
                {label}
              </button>
            ))}
          </div>
          <button onClick={() => setVerSueldos(v => !v)}
            className="px-3 py-1.5 rounded-md text-[14px] bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta transition-colors">
            {verSueldos ? 'Ocultar sueldos' : 'Mostrar sueldos'}
          </button>
          {vista === 'lista' && (
            <button onClick={() => setExpandidos({})}
              className="px-3 py-1.5 rounded-md text-[14px] bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta transition-colors">
              Expandir todo
            </button>
          )}
          <button onClick={() => generarPDFOrganigrama(activos, {
              empresa, datosDe, colores: COLORES_AREA, verSueldos })}
            className="px-3 py-1.5 rounded-md text-[14px] bg-cuaderno-tinta text-cuaderno-hoja hover:opacity-90 ">
            Descargar PDF
          </button>
        </div>
      </div>

      {/* Aviso de fichas sin jefe vinculado */}
      {sinVincular.length > 0 && (
        <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja px-4 py-3">
          <p className="text-[14px] text-cuaderno-margen">
            {sinVincular.length} ficha{sinVincular.length === 1 ? '' : 's'} con jefe escrito a mano
          </p>
          <p className="text-[14px] text-cuaderno-margen mt-0.5 leading-relaxed">
            Aparecen en el nivel superior porque su jefe está como texto y no como
            vínculo. Ábrelas en Trabajadores → pestaña Laboral y selecciona al jefe
            desde la lista: {sinVincular.slice(0, 5).map(nombreDe).join(', ')}
            {sinVincular.length > 5 ? ` y ${sinVincular.length - 5} más` : ''}.
          </p>
        </div>
      )}

      {/* Árbol */}
      {vista === 'arbol' ? (
        <OrganigramaVertical
          activos={activos}
          datosDe={datosDe}
          colores={COLORES_AREA}
          verSueldos={verSueldos} />
      ) : (
        <div>
          {raices.map(t => (
            <Nodo key={t.id} t={t} nivel={0} vistos={new Set()} />
          ))}
        </div>
      )}
    </div>
  );
}

// Vista antigua agrupada por área, se conserva por si se quiere volver a ella.
function OrganigramaPorArea({ trabajadores, contratos, filtroEmpresa }) {
  const activos = trabajadores.filter(t =>
    t.estado === 'activo' && (!filtroEmpresa || t.empresa === filtroEmpresa)
  );

  const porArea = AREAS.map(area => {
    const miembros = activos.filter(t => t.area === area);
    return { area, miembros };
  }).filter(g => g.miembros.length > 0);

  if (porArea.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-cuaderno-grafito">
        <span className="text-[32px] mb-3"></span>
        <p className=" text-[16px]">Sin personal activo{filtroEmpresa ? ` en ${filtroEmpresa}` : ''}</p>
      </div>
    );
  }

  const colores = ['#1F2B45', '#1F2B45', '#1F2B45', '#2F6B4F', '#C9665A', '#A3302A'];

  return (
    <div className="space-y-6">
      {porArea.map(({ area, miembros }, aIdx) => {
        const color = COLORES_AREA[area] || { bg: colores[aIdx % colores.length], light: '#DCD6F0', text: '#1F2B45' };
        return (
          <div key={area}>
            {/* Cabecera de área */}
            <div className="flex items-center gap-3 mb-3">
              <div className="h-8 px-4 rounded-md flex items-center gap-2 text-cuaderno-tinta text-[14px] "
                style={{ background: color.bg }}>
                {area}
                <span className="px-1.5 text-[13px]">{miembros.length}</span>
              </div>
              <div className="flex-1 h-px" style={{ background: color.bg, opacity: 0.2 }} />
            </div>

            {/* Tarjetas de trabajadores */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {miembros.map(t => {
                const contrato = contratos.find(c => c.trabajadorId === t.id && c.estado === 'vigente');
                const ini = `${t.nombre?.[0] || ''}${t.apellidoPaterno?.[0] || ''}`.toUpperCase();
                return (
                  <div key={t.id} className="rounded-md p-3.5 border transition-shadow "
                    style={{ background: color.light, borderColor: color.bg + '33' }}>
                    <div className="flex items-center gap-2.5 mb-2">
                      <div className="w-8 h-8 rounded-md flex items-center justify-center text-cuaderno-tinta text-[14px] flex-shrink-0"
                        style={{ background: color.bg }}>
                        {ini}
                      </div>
                      <div className="min-w-0">
                        <p className="text-[14px] text-cuaderno-tinta truncate">{t.nombre} {t.apellidoPaterno}</p>
                        <p className="text-[13px] truncate" style={{ color: color.text }}>
                          {contrato?.cargo || t.cargo || 'Sin cargo'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] text-cuaderno-grafito ">{t.empresa || '—'}</span>
                      {contrato?.sueldoBase && (
                        <span className="text-[13px] " style={{ color: color.text }}>
                          ${parseInt(contrato.sueldoBase).toLocaleString('es-CL')}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Detalle de una banda salarial, al estilo del de centros de costo.
 *
 * La fila de la tabla resume; acá está lo que hace falta para decidir: quién
 * la ocupa, cuánto gana cada uno, y cómo se compara contra la política si
 * alguien la definió.
 */
function BandaDetalleModal({ banda, onClose }) {
  // `fmt` está declarado dentro de cada sección, no a nivel de módulo, así que
  // este componente —que vive fuera de ellas— necesita el suyo.
  const fmt = n => `$${(n || 0).toLocaleString('es-CL')}`;

  if (!banda) return null;

  const ocupantes = [...(banda._dentro || [])].sort((a, b) => b._sueldo - a._sueldo);
  const rango = (banda._max || 0) - (banda._min || 0);

  // Posición de cada persona dentro del rango observado. Con un solo ocupante
  // el rango es un punto: se dibuja al centro en vez de dividir por cero.
  const posDe = (v) => rango > 0 ? ((v - banda._min) / rango) * 100 : 50;

  return (
    <Modal isOpen onClose={onClose}
      title={banda.cargo || 'Banda salarial'}
      subtitle={`${banda.area || 'Sin área'}${banda.nivel ? ` · Nivel ${banda.nivel}` : ''}`}
      maxWidth="max-w-2xl">
      <div className="space-y-5">

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            ['Más bajo', banda._min != null ? fmt(banda._min) : '—', 'text-cuaderno-tinta'],
            ['Promedio', banda._promedio != null ? fmt(banda._promedio) : '—', 'text-cuaderno-tinta'],
            ['Más alto', banda._max != null ? fmt(banda._max) : '—', 'text-cuaderno-tinta'],
            ['Amplitud', fmt(banda._amplitud || 0), 'text-cuaderno-grafito'],
          ].map(([l, v, c]) => (
            <div key={l} className="rounded-md border border-cuaderno-renglon bg-cuaderno-papel/60 px-3 py-2.5">
              <p className="text-[13px] text-cuaderno-grafito ">{l}</p>
              <p className={`text-[16px] ${c} mt-0.5`}>{v}</p>
            </div>
          ))}
        </div>

        {banda._tienePolitica ? (
          <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja px-4 py-3">
            <p className="text-[14px] text-cuaderno-tinta">
              Banda definida: <Cifra valor={banda.sueldoMin} escala="pesos" color="heredar" vacio="0" /> — <Cifra valor={banda.sueldoMax} escala="pesos" color="heredar" vacio="0" />
            </p>
            <p className="text-[14px] text-cuaderno-tinta mt-1 leading-snug">
              {banda._bajoMin.length + banda._sobreMax.length === 0
                ? 'Todos los ocupantes están dentro del rango definido.'
                : `${banda._bajoMin.length} bajo el mínimo y ${banda._sobreMax.length} sobre el máximo.`}
            </p>
          </div>
        ) : (
          <div className="rounded-md border border-cuaderno-renglon bg-cuaderno-papel px-4 py-3">
            <p className="text-[14px] text-cuaderno-grafito leading-snug">
              Esta banda no tiene rango definido, así que no hay contra qué comparar.
              El rango de arriba es lo que gana la gente hoy, no una política.
              Edita la banda para fijar mínimo y máximo y activar las alertas.
            </p>
          </div>
        )}

        <div>
          <p className="text-[13px] text-cuaderno-grafito mb-2">
            Ocupantes ({ocupantes.length})
          </p>
          {ocupantes.length === 0 ? (
            <p className="text-[16px] text-cuaderno-grafito py-6 text-center">Sin personal en esta banda</p>
          ) : (
            <div className="rounded-md border border-cuaderno-renglon divide-y divide-cuaderno-renglon">
              {ocupantes.map(t => {
                const bajo  = banda._bajoMin.some(x => x.id === t.id);
                const sobre = banda._sobreMax.some(x => x.id === t.id);
                return (
                  <div key={t.id} className="px-3 py-2.5">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-md bg-cuaderno-tinta flex items-center justify-center text-cuaderno-hoja text-[13px] flex-shrink-0">
                        {(t.nombre?.[0] || '')}{(t.apellidoPaterno?.[0] || '')}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-[16px] text-cuaderno-tinta truncate">{t.nombre} {t.apellidoPaterno}</p>
                        <p className="text-[14px] text-cuaderno-grafito truncate">{t.cargo || 'Sin cargo'}</p>
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className="text-[16px] text-cuaderno-tinta"><Cifra valor={t._sueldo} escala="pesos" color="heredar" vacio="0" /></p>
                        {bajo && <p className="text-[13px] text-cuaderno-margen">bajo el mínimo</p>}
                        {sobre && <p className="text-[13px] text-cuaderno-roja">sobre el máximo</p>}
                      </div>
                    </div>
                    <div className="mt-1.5 h-1 rounded-full bg-cuaderno-papel relative">
                      <span className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2 h-2 rounded-full bg-cuaderno-tinta"
                        style={{ left: `${posDe(t._sueldo)}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {banda._sinAsignar > 0 && (
          <p className="text-[14px] text-cuaderno-grafito leading-snug">
            {banda._sinAsignar} {banda._sinAsignar === 1 ? 'persona entra' : 'personas entran'} por
            coincidencia de cargo y no por asignación explícita en su ficha. Asignarles la banda
            deja el dato firme y evita que se muevan solas si cambia el nombre del cargo.
          </p>
        )}
      </div>
    </Modal>
  );
}

function BandasSection({ trabajadores, contratos, liquidaciones = [], bandas, onReload }) {
  const [detalleBanda, setDetalleBanda] = useState(null);
  const { empresaId } = useEmpresa();
  const [form, setForm] = useState({ nivel: '', cargo: '', sueldoMin: '', sueldoMax: '', area: '' });
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState(null);
  const [confirm, setConfirm] = useState(null);

  const activos = trabajadores.filter(t => t.estado === 'activo');

  const handleSave = async () => {
    if (!form.nivel?.trim() || !form.cargo?.trim() || form.sueldoMin === '' || form.sueldoMax === '') {
      alert('Completa nivel, cargo y rango salarial.'); return;
    }
    setSaving(true);
    try {
      const payload = {
        nivel: form.nivel,
        cargo: form.cargo,
        area: form.area,
        sueldoMin: parseInt(form.sueldoMin) || 0,
        sueldoMax: parseInt(form.sueldoMax) || 0,
        updatedAt: serverTimestamp(),
      };
      if (editId) {
        await updateDoc(doc(db, 'empresas', empresaId, 'bandas_salariales', editId), payload);
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'bandas_salariales'), { ...payload, createdAt: serverTimestamp() });
      }
      setForm({ nivel: '', cargo: '', sueldoMin: '', sueldoMax: '', area: '' });
      setEditId(null);
      onReload();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };

  const handleEdit = (b) => {
    setForm({ nivel: b.nivel, cargo: b.cargo, sueldoMin: String(b.sueldoMin), sueldoMax: String(b.sueldoMax), area: b.area || '' });
    setEditId(b.id);
  };

  const handleDelete = async () => {
    try { await deleteDoc(doc(db, 'empresas', empresaId, 'bandas_salariales', confirm.id)); onReload(); }
    catch (e) { alert('Error: ' + e.message); }
    setConfirm(null);
  };

  // Sueldo base vigente de un trabajador
  // Líquido efectivo del trabajador, tomado de su última liquidación vigente.
  //
  // Antes esto devolvía el sueldo BASE del contrato, que para comparar bandas
  // dice poco: dos personas con el mismo base pueden llevarse muy distinto
  // según gratificación, colación, movilización o su AFP. Lo que importa para
  // una banda salarial es lo que efectivamente recibe la persona.
  //
  // El anticipo se suma de vuelta: es la misma plata pagada antes, no un
  // ingreso menor. Descontarlo haría que quien pide quincena apareciera en un
  // tramo más bajo que un par que gana exactamente lo mismo.
  const liquidoDe = (t) => {
    const contrato = contratos.find(c => c.trabajadorId === t.id && c.estado === 'vigente')
      || contratos.find(c => c.trabajadorId === t.id);
    if (!contrato) return 0;

    const suyas = liquidacionesVigentes(
      liquidaciones.filter(l => l.trabajadorId === t.id)
    ).sort((a, b) => `${b.anio}${b.mes}`.localeCompare(`${a.anio}${a.mes}`));

    const ultima = suyas[0];
    // Sin liquidaciones todavía: se estima desde el contrato, para que un
    // recién contratado no desaparezca de su banda.
    const liq = ultima || { mes: String(new Date().getMonth() + 1).padStart(2, '0'),
                            anio: String(new Date().getFullYear()) };

    const calc = liquidacionDe(t, contrato, liq);
    const iut  = calcularIUT(calcularRentaTributable(calc), paramsDe({ mes: liq.mes, anio: liq.anio }).utm);
    return Math.max(0, Math.round(calc.liquido - iut + (calc.anticipo || 0)));
  };

  // Ocupantes de cada banda.
  //
  // Antes se decidía solo por "el sueldo cae dentro del rango", lo que tenía
  // dos problemas: alguien pagado fuera de su banda desaparecía del análisis
  // (justo el caso que interesa detectar), y quien calzaba por casualidad con
  // el rango de otro cargo aparecía donde no correspondía.
  //
  // Ahora manda la banda asignada en la ficha (`bandaSalarialId`). Si la ficha
  // no la tiene todavía, se cae al cargo como respaldo, para que las bandas
  // sigan mostrando gente mientras se completan las asignaciones.
  const bandasConPersonal = bandas.map(b => {
    const porAsignacion = activos.filter(t => t.bandaSalarialId === b.id);

    const porCargo = activos.filter(t =>
      !t.bandaSalarialId &&
      b.cargo &&
      (t.cargo || '').trim().toLowerCase() === String(b.cargo).trim().toLowerCase() &&
      (!b.area || t.area === b.area)
    );

    const ocupantes = [...porAsignacion, ...porCargo]
      .map(t => ({ ...t, _sueldo: liquidoDe(t) }))
      .filter(t => t._sueldo > 0);

    // Rango REAL: lo que gana la gente que ocupa la banda hoy. Se deriva de los
    // ocupantes y no se guarda, igual que el resto de los estados calculados
    // del sistema. `sueldoMin`/`sueldoMax` siguen existiendo aparte como la
    // política definida, contra la cual se compara.
    const sueldos  = ocupantes.map(t => t._sueldo);
    const minReal  = sueldos.length ? Math.min(...sueldos) : null;
    const maxReal  = sueldos.length ? Math.max(...sueldos) : null;
    const promedio = sueldos.length
      ? Math.round(sueldos.reduce((s, n) => s + n, 0) / sueldos.length)
      : null;

    // La política solo aplica si alguien la definió. Con la banda en 0—0, todo
    // el mundo quedaba marcado "sobre el máximo" y la alerta no decía nada.
    const tienePolitica = (b.sueldoMin > 0 || b.sueldoMax > 0);
    const bajoMin  = tienePolitica && b.sueldoMin > 0 ? ocupantes.filter(t => t._sueldo < b.sueldoMin) : [];
    const sobreMax = tienePolitica && b.sueldoMax > 0 ? ocupantes.filter(t => t._sueldo > b.sueldoMax) : [];

    // Posición del promedio dentro del rango real (0 = el más bajo, 100 = el
    // más alto). Con un solo ocupante el rango es un punto: va al centro.
    const amplitud = (maxReal || 0) - (minReal || 0);
    const posPromedio = promedio == null ? null
      : amplitud > 0 ? Math.min(100, Math.max(0, ((promedio - minReal) / amplitud) * 100))
      : 50;

    return {
      ...b,
      _dentro: ocupantes,
      _min: minReal,
      _max: maxReal,
      _amplitud: amplitud,
      _promedio: promedio,
      _posPromedio: posPromedio,
      _tienePolitica: tienePolitica,
      _bajoMin: bajoMin,
      _sobreMax: sobreMax,
      _sinAsignar: porCargo.length,
    };
  });

  const fmt = n => `$${(n || 0).toLocaleString('es-CL')}`;

  return (
    <div className="space-y-5">

      {/* Formulario */}
      <div className="rounded-md border border-cuaderno-renglon p-4 bg-cuaderno-papel/50">
        <p className="text-[14px] text-cuaderno-grafito mb-3">
          {editId ? 'Editando banda' : '+ Nueva banda salarial'}
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <input className={inp} placeholder="Nivel (ej: N1)" value={form.nivel}
            onChange={e => setForm(f => ({ ...f, nivel: e.target.value }))} />
          <input className={inp} placeholder="Cargo tipo" value={form.cargo}
            onChange={e => setForm(f => ({ ...f, cargo: e.target.value }))} />
          <select className={inp} value={form.area} onChange={e => setForm(f => ({ ...f, area: e.target.value }))}>
            <option value="">Todas las áreas</option>
            {AREAS.map(a => <option key={a}>{a}</option>)}
          </select>
          <input className={inp} type="number" placeholder="Sueldo mínimo" value={form.sueldoMin}
            onChange={e => setForm(f => ({ ...f, sueldoMin: e.target.value }))} />
          <input className={inp} type="number" placeholder="Sueldo máximo" value={form.sueldoMax}
            onChange={e => setForm(f => ({ ...f, sueldoMax: e.target.value }))} />
        </div>
        <div className="flex gap-2 mt-3">
          <button onClick={handleSave} disabled={saving}
            className="px-4 py-2 text-cuaderno-tinta text-[16px] rounded-md disabled:opacity-50 transition-all active:scale-95"
            style={{ background: '#F5F8EF', boxShadow: 'none' }}>
            {saving ? 'Guardando…' : editId ? 'Actualizar' : 'Agregar banda'}
          </button>
          {editId && (
            <button onClick={() => { setEditId(null); setForm({ nivel: '', cargo: '', sueldoMin: '', sueldoMax: '', area: '' }); }}
              className="px-4 py-2 bg-cuaderno-separador hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md transition-colors">
              Cancelar
            </button>
          )}
        </div>
      </div>

      {/* Tabla de bandas */}
      {bandasConPersonal.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-cuaderno-grafito">
          <span className="text-[28px] mb-2"></span>
          <p className="text-[16px] ">Sin bandas salariales definidas</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-cuaderno-renglon">
          <table className="w-full min-w-[600px]">
            <thead>
              <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                {['Nivel', 'Cargo tipo', 'Área', 'Rango salarial', 'Personal en banda', 'Acciones'].map(h => (
                  <th key={h} className="px-4 py-3 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cuaderno-renglon">
              {bandasConPersonal.map(b => {
                return (
                  <tr key={b.id} onClick={() => setDetalleBanda(b)}
                    className="transition-colors hover:bg-cuaderno-lavanda/60 cursor-pointer">
                    <td className="px-4 py-3">
                      <span className="text-[14px] px-2 text-cuaderno-tinta resaltado resaltado-lavanda">{b.nivel}</span>
                    </td>
                    <td className="px-4 py-3 text-[16px] text-cuaderno-tinta">{b.cargo}</td>
                    <td className="px-4 py-3 text-[16px] text-cuaderno-grafito">{b.area || 'Todas'}</td>
                    <td className="px-4 py-3 min-w-[240px]">
                      <div>
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="text-[16px] text-cuaderno-tinta">
                            {b._min != null ? `${fmt(b._min)} — ${fmt(b._max)}` : '—'}
                          </p>
                          {b._promedio != null && (
                            <span className="text-[14px] text-cuaderno-tinta whitespace-nowrap">
                              prom. <Cifra valor={b._promedio} escala="pesos" color="heredar" vacio="0" />
                            </span>
                          )}
                        </div>

                        {/* Barra del rango con el promedio marcado */}
                        <div className="relative mt-2.5 mb-1">
                          <div className="w-full h-1.5 rounded-full bg-cuaderno-hoja " />

                          {/* Punto medio del rango real, como referencia */}
                          <span className="absolute top-1/2 -translate-y-1/2 w-px h-3 bg-cuaderno-separador"
                            style={{ left: '50%' }} title="Punto medio entre el más bajo y el más alto" aria-hidden />

                          {/* Promedio real de quienes ocupan la banda */}
                          {b._posPromedio != null && (
                            <span
                              className="absolute top-1/2 w-3.5 h-3.5 rounded-full border-2 border-cuaderno-columna "
                              style={{
                                left: `${b._posPromedio}%`,
                                transform: 'translate(-50%, -50%)',
                                background: b._posPromedio < 33 ? '#C9665A'
                                  : b._posPromedio > 80 ? '#A3302A' : '#2F6B4F',
                              }}
                              title={`Promedio de la banda: ${fmt(b._promedio)} (${Math.round(b._posPromedio)}% del rango)`}
                            />
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[13px] text-cuaderno-grafito">
                            {b._dentro.length > 0 ? `Amplitud: ${fmt(b._amplitud)}` : ''}
                          </p>
                          {b._promedio == null && b._dentro.length === 0 && (
                            <p className="text-[13px] text-cuaderno-columna italic">sin ocupantes</p>
                          )}
                        </div>

                        {/* La política definida, cuando existe. Es la referencia
                            contra la que se comparan los líquidos reales. */}
                        {b._tienePolitica && (
                          <p className="text-[13px] text-cuaderno-grafito mt-1">
                            Banda definida: <Cifra valor={b.sueldoMin} escala="pesos" color="heredar" vacio="0" /> — <Cifra valor={b.sueldoMax} escala="pesos" color="heredar" vacio="0" />
                          </p>
                        )}

                        {/* Gente pagada fuera del rango: es el dato accionable */}
                        {(b._bajoMin.length > 0 || b._sobreMax.length > 0) && (
                          <div className="flex flex-wrap gap-1.5 mt-1.5">
                            {b._bajoMin.length > 0 && (
                              <span className="text-[13px] px-1.5 text-cuaderno-margen resaltado resaltado-durazno"
                                title={b._bajoMin.map(t => `${t.nombre} ${t.apellidoPaterno}`).join(', ')}>
                                {b._bajoMin.length} bajo el mínimo
                              </span>
                            )}
                            {b._sobreMax.length > 0 && (
                              <span className="text-[13px] px-1.5 text-cuaderno-roja resaltado resaltado-rosa"
                                title={b._sobreMax.map(t => `${t.nombre} ${t.apellidoPaterno}`).join(', ')}>
                                {b._sobreMax.length} sobre el máximo
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className={`text-[20px] ${b._dentro.length > 0 ? 'text-cuaderno-verde' : 'text-cuaderno-columna'}`}>
                          {b._dentro.length}
                        </span>
                        {b._dentro.length > 0 && (
                          <div className="flex -space-x-1">
                            {b._dentro.slice(0, 4).map(t => (
                              <div key={t.id} className="w-6 h-6 rounded-full bg-cuaderno-tinta flex items-center justify-center text-cuaderno-hoja text-[13px] border-2 border-cuaderno-columna"
                                title={`${t.nombre} ${t.apellidoPaterno}`}>
                                {t.nombre?.[0]}{t.apellidoPaterno?.[0]}
                              </div>
                            ))}
                            {b._dentro.length > 4 && (
                              <div className="w-6 h-6 rounded-full bg-cuaderno-separador flex items-center justify-center text-cuaderno-grafito text-[13px] border-2 border-cuaderno-columna">
                                +{b._dentro.length - 4}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                    {/* stopPropagation: sin esto, editar o eliminar abriría
                        además el detalle de la fila. */}
                    <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                      <div className="flex items-center gap-1">
                        <button onClick={() => handleEdit(b)} className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors" title="Editar">
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                        </button>
                        <button onClick={() => setConfirm(b)} className="p-1.5 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-colors" title="Eliminar">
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

      <BandaDetalleModal banda={detalleBanda} onClose={() => setDetalleBanda(null)} />

      {/* Confirm delete */}
      {confirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={() => setConfirm(null)} />
          <div className="relative bg-cuaderno-hoja rounded-md p-6 max-w-sm w-full">
            <h3 className="text-[18px] text-cuaderno-tinta text-center">¿Eliminar banda?</h3>
            <p className="text-[16px] text-cuaderno-grafito text-center mt-1 mb-5">Se eliminará la banda <strong>{confirm.nivel} — {confirm.cargo}</strong>.</p>
            <div className="flex gap-3">
              <button onClick={() => setConfirm(null)} className="flex-1 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta rounded-md text-[16px]">Cancelar</button>
              <button onClick={handleDelete} className="flex-1 py-2.5 text-cuaderno-tinta rounded-md text-[16px]" style={{ background: '#F5F8EF', boxShadow: 'none' }}>Eliminar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * ¿Este trabajador pertenece a este centro de costo?
 *
 * La comparación era `t.centroCosto === cc.codigo || t.centroCosto === cc.id`,
 * exacta y sensible a mayúsculas. El importador de nómina guarda en
 * `centroCosto` lo que trae la planilla —que puede ser el nombre, no el código—
 * así que ningún trabajador calzaba y todos los centros mostraban cero
 * asignados. Se acepta código, id o nombre, sin distinguir tildes ni caja.
 */
const claveCC = (v) => String(v ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\s+/g, ' ').trim().toUpperCase();

function perteneceA(trabajador, cc) {
  const valores = [trabajador.centroCosto, trabajador.codigoCentroCosto, trabajador.centroCostoNombre]
    .filter(Boolean).map(claveCC);
  if (!valores.length) return false;
  const objetivo = [cc.codigo, cc.id, cc.nombre].filter(Boolean).map(claveCC);
  return valores.some(v => objetivo.includes(v));
}

/**
 * ¿La fila de costo (costosManoObraRRHH) se liquidó en este centro? Usa el
 * centro de costo guardado en la liquidación (el del mes), no la ficha actual.
 */
function filaEsDelCentro(fila, cc) {
  const v = claveCC(fila?.centroCosto);
  if (!v) return false;
  return [cc.codigo, cc.id, cc.nombre].filter(Boolean).map(claveCC).includes(v);
}

const NOMBRES_MES_CC = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/**
 * Detalle de un centro de costo: quién está asignado, cuánto cuesta cada uno y
 * quién quedó fuera. Antes las tarjetas no eran clickeables y no había forma de
 * ver la composición de un centro ni de mover gente entre centros.
 */
function CentroCostoDetalleModal({ centro, todosActivos, contratos, liquidaciones, centros, empresaId, onClose, onReload, costos }) {
  const [tab, setTab] = useState('asignados');
  const [seleccion, setSeleccion] = useState(new Set());
  const [busqueda, setBusqueda] = useState('');
  const [guardando, setGuardando] = useState(false);
  const fmt = n => `$${Math.round(n || 0).toLocaleString('es-CL')}`;

  if (!centro) return null;

  // Costo individual: costo empresa de la liquidación del mes cargada a ESTE
  // centro (haberes − asignación familiar + aportes del empleador), el mismo
  // de Oficina Técnica (costosManoObraRRHH). Antes: imponible + no imponible,
  // sin aportes, y el sueldo base cuando no había liquidación.
  const filasCentro = (costos?.filas || []).filter(f => filaEsDelCentro(f, centro));
  const costoPorTrab = new Map();
  filasCentro.forEach(f => costoPorTrab.set(f.employeeId, (costoPorTrab.get(f.employeeId) || 0) + (Number(f.totalCosto) || 0)));
  const costoDe = (t) => costoPorTrab.has(t.id)
    ? { monto: costoPorTrab.get(t.id), fuente: 'liquidación' }
    : { monto: 0, fuente: 'sin liquidación en este centro' };

  const idsAsignados = new Set();
  const asignados = todosActivos.filter(t => perteneceA(t, centro))
    .map(t => { idsAsignados.add(t.id); return { ...t, ...costoDe(t) }; });
  // Liquidados en este centro ese mes que hoy figuran en otro (cambiaron de centro)
  const trabPorId = new Map(todosActivos.map(t => [t.id, t]));
  [...costoPorTrab.entries()].filter(([id]) => !idsAsignados.has(id)).forEach(([id, monto]) => {
    const t = trabPorId.get(id);
    const fila = filasCentro.find(f => f.employeeId === id);
    asignados.push({ ...(t || {}), id, nombre: t?.nombre || fila?.nombre || id, monto, fuente: 'liquidado aquí, hoy en otro centro' });
  });
  asignados.sort((a, b) => b.monto - a.monto);

  const costoTotal = filasCentro.reduce((s, f) => s + (Number(f.totalCosto) || 0), 0);
  const pct = centro.presupuesto > 0 ? Math.round((costoTotal / centro.presupuesto) * 100) : 0;
  const sobrePpto = centro.presupuesto > 0 && costoTotal > centro.presupuesto;

  // Composición por área — dice de dónde sale el costo del centro
  const porArea = Object.entries(
    asignados.reduce((acc, t) => {
      const k = t.area || 'Sin área';
      acc[k] = acc[k] || { n: 0, monto: 0 };
      acc[k].n++; acc[k].monto += t.monto;
      return acc;
    }, {})
  ).sort((a, b) => b[1].monto - a[1].monto);

  // Disponibles = los de otro centro o sin asignar
  const disponibles = todosActivos
    .filter(t => !perteneceA(t, centro))
    .map(t => {
      const suyo = centros.find(c => perteneceA(t, c));
      return { ...t, _centroActual: suyo };
    })
    .filter(t => {
      if (!busqueda.trim()) return true;
      const q = busqueda.trim().toLowerCase();
      return `${t.nombre} ${t.apellidoPaterno} ${t.apellidoMaterno} ${t.rut} ${t.cargo}`.toLowerCase().includes(q);
    })
    .sort((a, b) => {
      // Los que no tienen centro primero: son los que hay que resolver
      if (!a._centroActual && b._centroActual) return -1;
      if (a._centroActual && !b._centroActual) return 1;
      return (a.apellidoPaterno || '').localeCompare(b.apellidoPaterno || '');
    });

  const sinAsignar = todosActivos.filter(t => !centros.some(c => perteneceA(t, c))).length;

  const toggle = (id) => setSeleccion(prev => {
    const n = new Set(prev);
    n.has(id) ? n.delete(id) : n.add(id);
    return n;
  });

  const guardarAsignacion = async () => {
    if (!seleccion.size || !empresaId) return;
    setGuardando(true);
    try {
      // writeBatch: 62 trabajadores caben de sobra en una sola operación
      const batch = writeBatch(db);
      seleccion.forEach(id => {
        batch.update(doc(db, 'empresas', empresaId, 'trabajadores', id), {
          centroCosto: centro.codigo,
          centroCostoNombre: centro.nombre,
          updatedAt: serverTimestamp(),
        });
      });
      await batch.commit();
      setSeleccion(new Set());
      setTab('asignados');
      onReload();
    } catch (e) { alert('Error al asignar: ' + e.message); }
    setGuardando(false);
  };

  const quitar = async (id) => {
    if (!empresaId) return;
    try {
      await updateDoc(doc(db, 'empresas', empresaId, 'trabajadores', id), {
        centroCosto: '', centroCostoNombre: '', updatedAt: serverTimestamp(),
      });
      onReload();
    } catch (e) { alert('Error: ' + e.message); }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: 'rgba(31,43,69,0.6)' }}
      onClick={onClose}>
      <div className="bg-cuaderno-hoja rounded-md w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}>

        {/* Cabecera */}
        <div className="px-6 py-5 relative" style={{ background: '#F5F8EF' }}>
          <button onClick={onClose} className="absolute top-4 right-4 p-1.5 rounded-md hover:bg-cuaderno-hoja transition-colors">
            <svg className="w-5 h-5 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
          <span className="text-[13px] px-2 py-0.5 rounded-md bg-cuaderno-hoja text-cuaderno-tinta">{centro.codigo}</span>
          <h3 className="text-[22px] text-cuaderno-tinta mt-1.5">{centro.nombre}</h3>
          {centro.descripcion && <p className="text-[14px] text-cuaderno-tinta/70 mt-0.5">{centro.descripcion}</p>}

          <div className="grid grid-cols-3 gap-3 mt-4">
            {[
              { l: 'Personas', v: asignados.length, c: '#DCD6F0' },
              { l: 'Costo del mes', v: fmt(costoTotal), c: sobrePpto ? '#F5CFCB' : '#2F6B4F' },
              { l: 'Presupuesto', v: centro.presupuesto > 0 ? fmt(centro.presupuesto) : '—', c: '#DCD6F0' },
            ].map(({ l, v, c }) => (
              <div key={l}>
                <p className="text-[13px] text-cuaderno-grafito">{l}</p>
                <p className="text-[18px] mt-0.5" style={{ color: c }}>{v}</p>
              </div>
            ))}
          </div>

          {centro.presupuesto > 0 && (
            <div className="mt-3">
              <div className="h-1.5 bg-cuaderno-hoja rounded-full overflow-hidden">
                <div className="h-full rounded-full" style={{ width: `${Math.min(pct, 100)}%`, background: sobrePpto ? '#A3302A' : pct > 80 ? '#C9665A' : '#1F2B45' }} />
              </div>
              <p className="text-[13px] mt-1" style={{ color: sobrePpto ? '#F5CFCB' : 'rgba(220,214,240,0.7)' }}>
                {pct}% ejecutado{sobrePpto && ` · excede en ${fmt(costoTotal - centro.presupuesto)}`}
              </p>
            </div>
          )}
        </div>

        {/* Pestañas */}
        <div className="flex border-b border-cuaderno-renglon px-4">
          {[
            ['asignados', `Asignados (${asignados.length})`],
            ['areas', 'Composición'],
            ['agregar', 'Agregar personas'],
          ].map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)}
              className={`px-4 py-3 text-[16px] transition-colors border-b-2 -mb-px ${
                tab === k ? 'text-cuaderno-tinta border-cuaderno-tinta' : 'text-cuaderno-grafito border-transparent hover:text-cuaderno-tinta'}`}>
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto">

          {tab === 'asignados' && (
            asignados.length === 0 ? (
              <p className="text-center text-cuaderno-grafito text-[16px] py-12">
                Nadie asignado todavía. Usa "Agregar personas".
              </p>
            ) : (
              <table className="w-full text-[16px]">
                <thead className="sticky top-0 bg-cuaderno-papel">
                  <tr>
                    {['Trabajador', 'Cargo', 'Área', 'Costo mes', ''].map(h => (
                      <th key={h} className="px-4 py-2 text-[13px] text-cuaderno-grafito text-left border-b border-cuaderno-renglon">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-cuaderno-renglon">
                  {asignados.map(t => (
                    <tr key={t.id} className="hover:bg-cuaderno-papel/60">
                      <td className="px-4 py-2">
                        <p className=" text-cuaderno-tinta">{t.apellidoPaterno} {t.nombre}</p>
                        <p className="text-[14px] text-cuaderno-grafito ">{t.rut}</p>
                      </td>
                      <td className="px-4 py-2 text-[14px] text-cuaderno-grafito max-w-[160px] truncate">{t.cargo || '—'}</td>
                      <td className="px-4 py-2 text-[14px] text-cuaderno-grafito max-w-[140px] truncate">{t.area || '—'}</td>
                      <td className="px-4 py-2">
                        <p className=" text-cuaderno-tinta"><Cifra valor={t.monto} escala="pesos" color="heredar" vacio="0" /></p>
                        <p className="text-[13px] text-cuaderno-columna">{t.fuente}</p>
                      </td>
                      <td className="px-4 py-2 text-right">
                        <button onClick={() => quitar(t.id)} title="Quitar del centro"
                          className="text-[14px] text-cuaderno-grafito hover:text-cuaderno-roja transition-colors">
                          Quitar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-cuaderno-papel">
                    <td colSpan={3} className="px-4 py-2.5 text-right text-[14px] text-cuaderno-grafito ">Total</td>
                    <td className="px-4 py-2.5 text-cuaderno-tinta"><Cifra valor={costoTotal} escala="pesos" color="heredar" vacio="0" /></td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            )
          )}

          {tab === 'areas' && (
            <div className="p-4 space-y-2">
              {porArea.length === 0 && <p className="text-center text-cuaderno-grafito text-[16px] py-8">Sin datos</p>}
              {porArea.map(([area, d]) => (
                <div key={area} className="rounded-md border border-cuaderno-renglon px-4 py-3">
                  <div className="flex items-center justify-between mb-1.5">
                    <p className="text-[16px] text-cuaderno-tinta">{area}</p>
                    <p className=" text-cuaderno-tinta"><Cifra valor={d.monto} escala="pesos" color="heredar" vacio="0" /></p>
                  </div>
                  <div className="h-1.5 bg-cuaderno-papel rounded-full overflow-hidden">
                    <div className="h-full bg-cuaderno-tinta rounded-full"
                      style={{ width: `${costoTotal > 0 ? (d.monto / costoTotal) * 100 : 0}%` }} />
                  </div>
                  <p className="text-[14px] text-cuaderno-grafito mt-1">
                    {d.n} persona{d.n !== 1 ? 's' : ''} · {costoTotal > 0 ? Math.round((d.monto / costoTotal) * 100) : 0}% del centro
                  </p>
                </div>
              ))}
            </div>
          )}

          {tab === 'agregar' && (
            <div className="p-4">
              {sinAsignar > 0 && (
                <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja px-3 py-2 mb-3">
                  <p className="text-[14px] text-cuaderno-margen">
                    {sinAsignar} trabajador{sinAsignar !== 1 ? 'es' : ''} activo{sinAsignar !== 1 ? 's' : ''} sin centro de costo
                  </p>
                  <p className="text-[14px] text-cuaderno-margen mt-0.5">
                    Su costo no se refleja en ningún presupuesto. Aparecen primeros en la lista.
                  </p>
                </div>
              )}
              <input className={inp + ' mb-3'} placeholder="Buscar por nombre, RUT o cargo…"
                value={busqueda} onChange={e => setBusqueda(e.target.value)} />

              <div className="space-y-1">
                {disponibles.map(t => (
                  <label key={t.id}
                    className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-cuaderno-papel cursor-pointer">
                    <input type="checkbox" className="rounded" checked={seleccion.has(t.id)} onChange={() => toggle(t.id)} />
                    <div className="flex-1 min-w-0">
                      <p className="text-[16px] text-cuaderno-tinta truncate">{t.apellidoPaterno} {t.nombre}</p>
                      <p className="text-[14px] text-cuaderno-grafito truncate">{t.cargo || 'Sin cargo'} · {t.area || 'Sin área'}</p>
                    </div>
                    {t._centroActual ? (
                      <span className="text-[13px] px-2 py-0.5 rounded-md bg-cuaderno-papel text-cuaderno-grafito whitespace-nowrap">
                        {t._centroActual.codigo}
                      </span>
                    ) : (
                      <span className="text-[13px] px-2 text-cuaderno-margen whitespace-nowrap resaltado resaltado-durazno">
                        Sin centro
                      </span>
                    )}
                  </label>
                ))}
                {disponibles.length === 0 && (
                  <p className="text-center text-cuaderno-grafito text-[16px] py-8">Todos los activos ya están en este centro</p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Pie */}
        {tab === 'agregar' && (
          <div className="px-4 py-3 border-t border-cuaderno-renglon flex items-center justify-between gap-3">
            <p className="text-[14px] text-cuaderno-grafito">
              {seleccion.size > 0
                ? `${seleccion.size} seleccionado${seleccion.size !== 1 ? 's' : ''}`
                : 'Marca a quienes quieras mover a este centro'}
            </p>
            <button onClick={guardarAsignacion} disabled={!seleccion.size || guardando}
              className="px-5 py-2 bg-cuaderno-tinta hover:bg-cuaderno-tinta disabled:bg-cuaderno-separador disabled:text-cuaderno-grafito text-cuaderno-hoja text-[16px] rounded-md transition-colors">
              {guardando ? 'Asignando…' : `Asignar a ${centro.codigo}`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function CentrosCostoSection({ trabajadores, contratos, liquidaciones, centros, onReload }) {
  const { empresaId } = useEmpresa();
  const [form, setForm] = useState({ codigo: '', nombre: '', descripcion: '', presupuesto: '', projectId: '' });
  // Obras de Oficina Técnica: cada centro de costo apunta a su obra, para que
  // RRHH, rendiciones y maquinaria hablen de la misma obra.
  const [obras, setObras] = useState([]);
  useEffect(() => {
    if (!empresaId) return;
    getDocs(collection(db, 'empresas', empresaId, 'projects'))
      .then(snap => setObras(snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))))
      .catch(() => setObras([]));
  }, [empresaId]);
  // Costo de mano de obra por centro: el mismo motor que Oficina Técnica
  // (costosManoObraRRHH: costo empresa de cada liquidación, borradores
  // incluidos, con el centro de costo guardado en la liquidación). Se muestra
  // el último mes con liquidaciones hasta el mes actual.
  const [costos, setCostos] = useState({ filas: [], anio: null, mes: null, cargando: true });
  useEffect(() => {
    if (!empresaId) return;
    let vivo = true;
    (async () => {
      try {
        const { costosManoObraRRHH } = await import('./resumenContable');
        const hoy = hoyChile();
        let anio = Number(hoy.slice(0, 4));
        const mesHoy = Number(hoy.slice(5, 7));
        let filas = (await costosManoObraRRHH(empresaId, anio).catch(() => [])).filter(f => f.month <= mesHoy);
        if (!filas.length) { anio -= 1; filas = await costosManoObraRRHH(empresaId, anio).catch(() => []); }
        const mes = filas.reduce((m, f) => Math.max(m, Number(f.month) || 0), 0);
        if (vivo) setCostos({ filas: filas.filter(f => Number(f.month) === mes), anio, mes, cargando: false });
      } catch (e) {
        console.error('Costos por centro:', e);
        if (vivo) setCostos({ filas: [], anio: null, mes: null, cargando: false });
      }
    })();
    return () => { vivo = false; };
  }, [empresaId, liquidaciones]);
  const etiquetaMes = costos.mes ? `${NOMBRES_MES_CC[costos.mes - 1]} ${costos.anio}` : 'sin liquidaciones';

  // Códigos únicos: dos centros con el mismo código hacían que un trabajador
  // (o una liquidación) calzara con los dos.
  const codigoUsado = (codigo, salvoId = null) =>
    centros.some(c => c.id !== salvoId && claveCC(c.codigo) === claveCC(codigo));

  const nombreObra = (id) => obras.find(o => o.id === id)?.name || '';
  const obrasSinCentro = obras.filter(o => o.active !== false && !centros.some(c => c.projectId === o.id));
  const crearDesdeObras = async () => {
    if (!obrasSinCentro.length) return;
    if (!window.confirm(`Crear ${obrasSinCentro.length} centros de costo, uno por cada obra que aún no tiene: ${obrasSinCentro.map(o => o.name).join(', ')}?`)) return;
    setSaving(true);
    try {
      const usados = new Set(centros.map(c => claveCC(c.codigo)));
      for (const o of obrasSinCentro) {
        const base = String(o.code || o.codigo || o.name || '').toUpperCase().slice(0, 17);
        let codigo = base, n = 2;
        while (usados.has(claveCC(codigo))) codigo = `${base}-${n++}`;
        usados.add(claveCC(codigo));
        await addDoc(collection(db, 'empresas', empresaId, 'centros_costo'), {
          codigo,
          nombre: o.name || '', descripcion: 'Creado desde la obra', presupuesto: 0,
          projectId: o.id, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
      }
      onReload();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [detalle, setDetalle] = useState(null);

  const activos = trabajadores.filter(t => t.estado === 'activo');
  const fmt = n => `$${Math.round(n || 0).toLocaleString('es-CL')}`;

  const handleSave = async () => {
    if (!form.codigo || !form.nombre) { alert('Completa código y nombre.'); return; }
    if (codigoUsado(form.codigo, editId)) { alert(`Ya existe un centro de costo con el código ${form.codigo.toUpperCase()}.`); return; }
    setSaving(true);
    try {
      const payload = {
        codigo: form.codigo.toUpperCase(),
        nombre: form.nombre,
        descripcion: form.descripcion,
        presupuesto: parseInt(form.presupuesto) || 0,
        projectId: form.projectId || null,
        updatedAt: serverTimestamp(),
      };
      if (editId) {
        await updateDoc(doc(db, 'empresas', empresaId, 'centros_costo', editId), payload);
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'centros_costo'), { ...payload, createdAt: serverTimestamp() });
      }
      setForm({ codigo: '', nombre: '', descripcion: '', presupuesto: '', projectId: '' });
      setEditId(null);
      onReload();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };

  const handleEdit = (c) => {
    setForm({ codigo: c.codigo, nombre: c.nombre, descripcion: c.descripcion || '', presupuesto: String(c.presupuesto || ''), projectId: c.projectId || '' });
    setEditId(c.id);
  };

  // No se borra un centro con trabajadores asignados: quedarían apuntando a
  // un centro que no existe y su costo no se cargaría a ninguna obra.
  const asignadosA = (cc) => activos.filter(t => perteneceA(t, cc));
  const pedirBorrar = (cc) => {
    const n = asignadosA(cc).length;
    if (n > 0) { alert(`${cc.nombre} tiene ${n} trabajador${n !== 1 ? 'es' : ''} asignado${n !== 1 ? 's' : ''}. Muévelos a otro centro antes de eliminarlo.`); return; }
    setConfirm(cc);
  };

  const handleDelete = async () => {
    if (asignadosA(confirm).length > 0) { setConfirm(null); return; }
    try { await deleteDoc(doc(db, 'empresas', empresaId, 'centros_costo', confirm.id)); onReload(); }
    catch (e) { alert('Error: ' + e.message); }
    setConfirm(null);
  };

  // Costo por centro: liquidaciones del mes cargadas a ese centro (el de la
  // liquidación, no el de la ficha de hoy), costo empresa con aportes del
  // empleador. Mismo número que la mano de obra de Oficina Técnica.
  const centrosConData = centros.map(cc => {
    // Trabajadores asignados al centro
    const asignados = activos.filter(t => perteneceA(t, cc));
    const costoMes = Math.round(costos.filas.filter(f => filaEsDelCentro(f, cc)).reduce((s, f) => s + (Number(f.totalCosto) || 0), 0));

    const pct = cc.presupuesto > 0 ? Math.min(100, Math.round((costoMes / cc.presupuesto) * 100)) : 0;
    return { ...cc, _asignados: asignados, _costoMes: costoMes, _pct: pct };
  });

  // Stats resumen
  const totalPresupuesto = centros.reduce((s, c) => s + (c.presupuesto || 0), 0);
  const totalCosto = centrosConData.reduce((s, c) => s + c._costoMes, 0);
  const totalPersonal = centrosConData.reduce((s, c) => s + c._asignados.length, 0);

  return (
    <div className="space-y-5">

      {/* KPIs resumen */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: 'Centros definidos', value: centros.length, color: 'text-cuaderno-tinta', mono: false },
          { label: 'Presupuesto total', value: fmt(totalPresupuesto), color: 'text-cuaderno-tinta', mono: true },
          { label: `Costo ${etiquetaMes}`, value: costos.cargando ? '…' : fmt(totalCosto), color: totalCosto > totalPresupuesto ? 'text-cuaderno-roja' : 'text-cuaderno-verde', mono: true },
        ].map(({ label, value, color, mono }) => (
          <div key={label} className="rounded-md px-4 py-3.5 border border-cuaderno-renglon bg-cuaderno-hoja ">
            <p className="text-[13px] text-cuaderno-grafito ">{label}</p>
            <p className={`${mono ? 'text-[22px]' : 'text-[28px]'} ${color} mt-1`}>{value}</p>
          </div>
        ))}
      </div>

      {/* Formulario */}
      <div className="rounded-md border border-cuaderno-renglon p-4 bg-cuaderno-papel/50">
        <p className="text-[14px] text-cuaderno-grafito mb-3">
          {editId ? 'Editando centro' : '+ Nuevo centro de costo'}
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <input className={inp} placeholder="Código (ej: OBR-01)" value={form.codigo}
            onChange={e => setForm(f => ({ ...f, codigo: e.target.value }))} />
          <input className={inp} placeholder="Nombre del centro" value={form.nombre}
            onChange={e => setForm(f => ({ ...f, nombre: e.target.value }))} />
          <input className={inp} placeholder="Descripción (opcional)" value={form.descripcion}
            onChange={e => setForm(f => ({ ...f, descripcion: e.target.value }))} />
          <input className={inp} type="number" placeholder="Presupuesto mensual" value={form.presupuesto}
            onChange={e => setForm(f => ({ ...f, presupuesto: e.target.value }))} />
          <select className={`${inp} sm:col-span-2`} value={form.projectId}
            onChange={e => setForm(f => ({ ...f, projectId: e.target.value }))}>
            <option value="">Sin obra (gasto general / oficina)</option>
            {obras.map(o => <option key={o.id} value={o.id}>Obra: {o.name}</option>)}
          </select>
        </div>
        <div className="flex gap-2 mt-3">
          <button onClick={handleSave} disabled={saving}
            className="px-4 py-2 text-cuaderno-tinta text-[16px] rounded-md disabled:opacity-50 transition-all active:scale-95"
            style={{ background: '#F5F8EF', boxShadow: 'none' }}>
            {saving ? 'Guardando…' : editId ? 'Actualizar' : 'Agregar centro'}
          </button>
          {!editId && obrasSinCentro.length > 0 && (
            <button onClick={crearDesdeObras} disabled={saving}
              className="px-4 py-2 bg-cuaderno-hoja border border-cuaderno-columna hover:bg-cuaderno-lavanda/60 text-cuaderno-tinta text-[16px] rounded-md transition-colors disabled:opacity-50">
              Crear desde obras ({obrasSinCentro.length})
            </button>
          )}
          {editId && (
            <button onClick={() => { setEditId(null); setForm({ codigo: '', nombre: '', descripcion: '', presupuesto: '', projectId: '' }); }}
              className="px-4 py-2 bg-cuaderno-separador hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md transition-colors">
              Cancelar
            </button>
          )}
        </div>
      </div>

      {/* Tarjetas de centros */}
      {centrosConData.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-cuaderno-grafito">
          <span className="text-[28px] mb-2"></span>
          <p className="text-[16px] ">Sin centros de costo definidos</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {centrosConData.map(cc => {
            const sobrePpto = cc.presupuesto > 0 && cc._costoMes > cc.presupuesto;
            const barColor = sobrePpto ? '#A3302A' : cc._pct > 80 ? '#C9665A' : '#1F2B45';
            return (
              <div key={cc.id} onClick={() => setDetalle(cc)}
                className="rounded-md border p-4 bg-cuaderno-hoja transition-all hover:border-cuaderno-columna cursor-pointer"
                style={{ borderColor: sobrePpto ? '#F5CFCB' : 'rgba(31,43,69,0.06)' }}>
                {/* Header centro */}
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] px-2 text-cuaderno-tinta resaltado resaltado-lavanda">{cc.codigo}</span>
                      {sobrePpto && <span className="text-[13px] px-2 text-cuaderno-roja resaltado resaltado-rosa">Sobre presupuesto</span>}
                    </div>
                    <p className="text-[16px] text-cuaderno-tinta mt-1">{cc.nombre}</p>
                    {cc.descripcion && <p className="text-[14px] text-cuaderno-grafito">{cc.descripcion}</p>}
                    <p className="text-[14px] text-cuaderno-grafito">{cc.projectId ? `Obra: ${nombreObra(cc.projectId) || 'obra eliminada'}` : 'Sin obra'}</p>
                  </div>
                  <div className="flex gap-1">
                    <button onClick={e => { e.stopPropagation(); handleEdit(cc); }} className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors">
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
                    </button>
                    <button onClick={e => { e.stopPropagation(); pedirBorrar(cc); }} className="p-1.5 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-colors">
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                    </button>
                  </div>
                </div>

                {/* Barra presupuesto */}
                {cc.presupuesto > 0 && (
                  <div className="mb-3">
                    <div className="flex justify-between text-[14px] mb-1">
                      <span className="text-cuaderno-grafito ">Ejecución {etiquetaMes}</span>
                      <span className="" style={{ color: barColor }}>{cc._pct}%</span>
                    </div>
                    <div className="h-2 bg-cuaderno-papel rounded-full overflow-hidden">
                      <div className="h-full rounded-full transition-all" style={{ width: `${Math.min(cc._pct, 100)}%`, background: barColor }} />
                    </div>
                    <div className="flex justify-between text-[13px] text-cuaderno-grafito mt-1">
                      <span>Costo: <strong className="text-cuaderno-tinta"><Cifra valor={cc._costoMes} escala="pesos" color="heredar" vacio="0" /></strong></span>
                      <span>Ppto: <strong className="text-cuaderno-tinta"><Cifra valor={cc.presupuesto} escala="pesos" color="heredar" vacio="0" /></strong></span>
                    </div>
                  </div>
                )}

                {/* Personal */}
                <div className="flex items-center justify-between pt-2.5 border-t border-cuaderno-renglon">
                  <div className="flex items-center gap-1.5">
                    <svg className="w-3.5 h-3.5 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                    <span className="text-[14px] text-cuaderno-grafito ">{cc._asignados.length} persona{cc._asignados.length !== 1 ? 's' : ''} asignada{cc._asignados.length !== 1 ? 's' : ''}</span>
                  </div>
                  {cc._asignados.length > 0 && (
                    <div className="flex -space-x-1">
                      {cc._asignados.slice(0, 5).map(t => (
                        <div key={t.id} className="w-5 h-5 rounded-full bg-cuaderno-tinta flex items-center justify-center text-cuaderno-hoja text-[12px] border-2 border-cuaderno-columna"
                          title={`${t.nombre} ${t.apellidoPaterno}`}>
                          {t.nombre?.[0]}{t.apellidoPaterno?.[0]}
                        </div>
                      ))}
                      {cc._asignados.length > 5 && (
                        <div className="w-5 h-5 rounded-full bg-cuaderno-separador flex items-center justify-center text-cuaderno-grafito text-[12px] border-2 border-cuaderno-columna">
                          +{cc._asignados.length - 5}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {detalle && (
        <CentroCostoDetalleModal
          centro={centrosConData.find(c => c.id === detalle.id) || detalle}
          todosActivos={activos}
          contratos={contratos}
          liquidaciones={liquidaciones}
          centros={centros}
          empresaId={empresaId}
          costos={costos}
          onClose={() => setDetalle(null)}
          onReload={onReload}
        />
      )}

      {/* Confirm delete */}
      {confirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={() => setConfirm(null)} />
          <div className="relative bg-cuaderno-hoja rounded-md p-6 max-w-sm w-full">
            <h3 className="text-[18px] text-cuaderno-tinta text-center">¿Eliminar centro de costo?</h3>
            <p className="text-[16px] text-cuaderno-grafito text-center mt-1 mb-5">Se eliminará <strong>{confirm.nombre}</strong>.</p>
            <div className="flex gap-3">
              <button onClick={() => setConfirm(null)} className="flex-1 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta rounded-md text-[16px]">Cancelar</button>
              <button onClick={handleDelete} className="flex-1 py-2.5 text-cuaderno-tinta rounded-md text-[16px]" style={{ background: '#F5F8EF', boxShadow: 'none' }}>Eliminar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function OrganizacionSection() {
  const { empresaId, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [liquidaciones, setLiquidaciones] = useState([]);
  const [bandas, setBandas] = useState([]);
  const [centros, setCentros] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tabInner, setTabInner] = useState('organigrama');
  const [filtroEmpresa, setFiltroEmpresa] = useState('');

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [tSnap, cSnap, rSnap, bSnap, ccSnap] = await Promise.all([
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        getDocs(query(collection(db, 'empresas', empresaId, 'remuneraciones'), orderBy('createdAt', 'desc'))),
        getDocs(query(collection(db, 'empresas', empresaId, 'bandas_salariales'), orderBy('nivel', 'asc'))),
        getDocs(collection(db, 'empresas', empresaId, 'centros_costo')),
      ]);
      setTrabajadores(tSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLiquidaciones(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setBandas(bSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setCentros(ccSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  const activos = trabajadores.filter(t => t.estado === 'activo');

  const INNER_TABS = [
    { id: 'organigrama', label: 'Organigrama' },
    { id: 'bandas', label: 'Bandas salariales' },
    { id: 'centros', label: 'Centros de costo' },
  ];

  if (loading) return (
    <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
    </div>
  );

  return (
    <div className="space-y-5">

      {/* Stats rápidas */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {[
          ['Activos totales', activos.length, 'text-cuaderno-tinta', false],
          ['Áreas con personal', new Set(activos.map(t => t.area).filter(Boolean)).size, 'text-cuaderno-tinta', false],
          ['Bandas definidas', bandas.length, 'text-cuaderno-tinta', false],
          ['Centros de costo', centros.length, 'text-cuaderno-verde', false],
        ].map(([l, v, c, m]) => (
          <div key={l} className="rounded-md px-5 py-4" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
            <p className="text-[14px] text-cuaderno-grafito ">{l}</p>
            <p className={`text-[32px] ${c} mt-1`}>{v}</p>
          </div>
        ))}
      </div>

      {/* Sub-tabs internos */}
      <div className="bg-cuaderno-hoja border border-cuaderno-renglon rounded-md overflow-hidden">
        {/* Nav */}
        <div className="flex border-b border-cuaderno-renglon">
          {INNER_TABS.map(t => (
            <button key={t.id} onClick={() => setTabInner(t.id)}
              className={`flex-1 px-4 py-3.5 text-[16px] transition-colors border-b-2 -mb-px ${tabInner === t.id
                  ? 'border-cuaderno-tinta text-cuaderno-tinta bg-cuaderno-papel'
                  : 'border-transparent text-cuaderno-grafito hover:text-cuaderno-tinta hover:bg-cuaderno-papel/80'
                }`}>{t.label}</button>
          ))}
        </div>

        <div className="p-5">

          {/* ── Organigrama ── */}
          {tabInner === 'organigrama' && (
            <div>
              <div className="flex items-center justify-between mb-4">
                <p className="text-[14px] text-cuaderno-grafito ">Vista por área · {activos.length} activos</p>
                <select className="px-3 py-1.5 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta "
                  value={filtroEmpresa} onChange={e => setFiltroEmpresa(e.target.value)}>
                  <option value="">Todas las empresas</option>
                  {EMPRESAS.map(e => <option key={e}>{e}</option>)}
                </select>
              </div>
              <Organigrama trabajadores={trabajadores} contratos={contratos}
                liquidaciones={liquidaciones} filtroEmpresa={filtroEmpresa} />
            </div>
          )}

          {/* ── Bandas salariales ── */}
          {tabInner === 'bandas' && (
            <BandasSection
              trabajadores={trabajadores}
              contratos={contratos}
              liquidaciones={liquidaciones}
              bandas={bandas}
              onReload={load}
            />
          )}

          {/* ── Centros de costo ── */}
          {tabInner === 'centros' && (
            <CentrosCostoSection
              trabajadores={trabajadores}
              contratos={contratos}
              liquidaciones={liquidaciones}
              centros={centros}
              onReload={load}
            />
          )}

        </div>
      </div>
    </div>
  );
}

/**
 * Tabla de reporte.
 *
 * `cols` define cada columna: `{ h, align, destacar, ancho }`. `destacar`
 * marca la columna que el ojo tiene que encontrar primero —el total de la
 * fila— en negro y con más peso; el resto queda en gris medio. Sin esa
 * jerarquía, doce columnas de números se leen todas igual y no se lee ninguna.
 *
 * `grupos` pinta una banda de color sobre un rango de columnas: sirve para
 * separar visualmente lo que descuenta al trabajador de lo que paga la
 * empresa, que son dos bolsillos distintos y hasta ahora iban mezclados.
 */
function TablaReporte({ cols, filas, totales, vacio, grupos }) {
  if (!filas.length) {
    return (
      <div className="text-center py-16 rounded-md border border-dashed border-cuaderno-renglon bg-cuaderno-papel/40">
        <div className="w-11 h-11 rounded-md bg-cuaderno-papel mx-auto flex items-center justify-center mb-3">
          <svg className="w-5 h-5 text-cuaderno-columna" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
        </div>
        <p className="text-[16px] text-cuaderno-grafito max-w-xs mx-auto leading-snug">{vacio}</p>
      </div>
    );
  }

  const cls = (c, i) => [
    'px-3 py-2.5 whitespace-nowrap',
    c.align === 'left' || i === 0 ? 'text-left' : 'text-right',
  ].join(' ');

  return (
    <div className="rounded-md border border-cuaderno-renglon overflow-hidden" style={{ boxShadow: 'none' }}>
      <div className="overflow-x-auto">
        <table className="w-full text-[16px]">
          {grupos && (
            <thead>
              <tr>
                {grupos.map((g, i) => (
                  <th key={i} colSpan={g.span}
                    className="px-3 pt-2.5 pb-1 text-[13px] tracking-[0.12em] text-center"
                    style={{ color: g.color, background: g.bg, borderBottom: `2px solid ${g.color}22` }}>
                    {g.label}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <thead>
            <tr className="bg-cuaderno-papel/80 border-b border-cuaderno-renglon">
              {cols.map((c, i) => (
                <th key={i} className={`${cls(c, i)} text-[13px] ${c.destacar ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito'}`}>
                  {c.h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filas.map((fila, fi) => (
              <tr key={fi} className={`border-b border-cuaderno-renglon last:border-0 transition-colors hover:bg-cuaderno-lavanda/60 ${fi % 2 ? 'bg-cuaderno-papel/30' : ''}`}>
                {fila.map((celda, ci) => {
                  const c = cols[ci] || {};
                  return (
                    <td key={ci} className={`${cls(c, ci)} ${
                      ci === 0 ? ' text-cuaderno-tinta'
                      : c.destacar ? ' text-cuaderno-tinta'
                      : c.tenue ? 'text-cuaderno-grafito'
                      : 'text-cuaderno-tinta'
                    }`}>
                      {celda}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {totales && (
            <tfoot>
              <tr style={{ background: '#F5F8EF' }} className="border-t-2 border-cuaderno-columna">
                {totales.map((celda, ci) => (
                  <td key={ci} className={`${cls(cols[ci] || {}, ci)} ${cols[ci]?.destacar ? 'text-cuaderno-tinta text-[18px]' : 'text-cuaderno-tinta'}`}>
                    {celda}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

/** Tarjeta de institución, con el color de su tipo. */
function CardInstitucion({ tipo, nombre, monto, personas, fmt }) {
  const COLORES = {
    AFP: { bg: ' ', chip: 'bg-cuaderno-papel text-cuaderno-tinta' },
    Salud: { bg: ' ', chip: 'bg-cuaderno-papel text-cuaderno-tinta' },
    AFC: { bg: ' ', chip: 'bg-cuaderno-durazno text-cuaderno-margen' },
    Mutual: { bg: ' ', chip: 'bg-cuaderno-menta text-cuaderno-verde' },
    SII: { bg: ' ', chip: 'bg-cuaderno-rosa text-cuaderno-roja' },
  };
  const c = COLORES[tipo] || COLORES.AFP;
  return (
    <div className="rounded-md bg-cuaderno-hoja border border-cuaderno-renglon p-4 transition-shadow"
      style={{ boxShadow: 'none' }}>
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className={`w-9 h-9 rounded-md bg-cuaderno-hoja ${c.bg} flex items-center justify-center flex-shrink-0`}>
          <span className="text-cuaderno-tinta text-[13px] ">{tipo.slice(0, 3).toUpperCase()}</span>
        </div>
        <span className={`text-[13px] px-2 py-1 rounded-full ${c.chip}`}>{tipo}</span>
      </div>
      <p className="text-[14px] text-cuaderno-grafito truncate" title={nombre}>{nombre}</p>
      <p className="text-[22px] text-cuaderno-tinta mt-0.5 "><Cifra valor={monto} escala="pesos" color="heredar" vacio="0" /></p>
      <p className="text-[13px] text-cuaderno-grafito mt-1">{personas} {personas === 1 ? 'persona' : 'personas'}</p>
    </div>
  );
}

/** Cabecera común: título, bajada y botón de descarga. */
function CabeceraReporte({ titulo, sub, onCSV, puedeCSV }) {
  return (
    <div className="flex items-end justify-between gap-4 flex-wrap">
      <div>
        <h3 className="text-[20px] text-cuaderno-tinta ">{titulo}</h3>
        <p className="text-[14px] text-cuaderno-grafito mt-0.5">{sub}</p>
      </div>
      <button onClick={onCSV} disabled={!puedeCSV}
        className="flex items-center gap-2 px-4 py-2.5 rounded-md bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja text-[14px] disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
        </svg>
        Descargar CSV
      </button>
    </div>
  );
}

function ReportesSection() {
  const { empresaId, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [liquidaciones, setLiquidaciones] = useState([]);
  const [finiquitos, setFiniquitos] = useState([]);
  const [ausencias, setAusencias] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tabInner, setTabInner] = useState('kpis');
  // Período puntual de los reportes operativos. Los de análisis usan la serie
  // de N meses; estos se piden siempre de un mes concreto.
  const [repMes, setRepMes]   = useState(String(new Date().getMonth() + 1).padStart(2, '0'));
  const [repAnio, setRepAnio] = useState(String(new Date().getFullYear()));
  const [mesesVenc, setMesesVenc] = useState(3);
  const [filtroEmpresa, setFiltroEmpresa] = useState('');
  const [filtroArea, setFiltroArea] = useState('');
  const [periodoMeses, setPeriodoMeses] = useState(6);

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [tSnap, cSnap, rSnap, fSnap, aSnap] = await Promise.all([
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        getDocs(query(collection(db, 'empresas', empresaId, 'remuneraciones'), orderBy('createdAt', 'desc'))),
        getDocs(collection(db, 'empresas', empresaId, 'finiquitos')),
        getDocs(collection(db, 'empresas', empresaId, 'ausencias')).catch(() => ({ docs: [] })),
      ]);
      setTrabajadores(tSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLiquidaciones(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setFiniquitos(fSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setAusencias((aSnap.docs || []).map(d => ({ id: d.id, ...d.data() })));
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  // ── Filtros aplicados ──
  const trabFilt = trabajadores.filter(t =>
    (!filtroEmpresa || t.empresa === filtroEmpresa) &&
    (!filtroArea || t.area === filtroArea)
  );
  const idsTrab = new Set(trabFilt.map(t => t.id));

  // ── Serie de meses ──
  const serie = ultimosMeses(periodoMeses);

  // ── Datos por mes ──
  const dataPorMes = serie.map(({ mes, anio, label }) => {
    const liqMes = liquidacionesVigentes(liquidaciones).filter(l =>
      l.mes === String(mes).padStart(2, '0') &&
      l.anio === String(anio) &&
      idsTrab.has(l.trabajadorId)
    );

    let masaImponible = 0, masaNoImp = 0, totalCotiz = 0, totalLiquido = 0, costoEmp = 0;
    liqMes.forEach(l => {
      const cont = contratos.find(c => c.id === l.contratoId);
      if (!cont) return;
      const c = liquidacionDe(trabajadores.find(t => t.id === l.trabajadorId), cont, l);
      masaImponible += c.imponible;
      masaNoImp += c.noImponible;
      totalCotiz += c.totalDescuentos;
      totalLiquido += c.liquido;
      costoEmp += c.imponible + (c.cesEmpM || 0) + (c.sisEmpM || 0);
    });

    const dotacion = trabFilt.filter(t => {
      const ct = contratos.find(c => c.trabajadorId === t.id && c.estado === 'vigente');
      return ct && ct.fechaInicio <= `${anio}-${String(mes).padStart(2, '0')}-31`;
    }).length;

    const ingresos = trabFilt.filter(t => {
      const ct = contratos.find(c => c.trabajadorId === t.id);
      return ct && ct.fechaInicio?.startsWith(`${anio}-${String(mes).padStart(2, '0')}`);
    }).length;

    const egresos = finiquitos.filter(f =>
      idsTrab.has(f.trabajadorId) &&
      f.fechaTermino?.startsWith(`${anio}-${String(mes).padStart(2, '0')}`)
    ).length;

    return { label, mes, anio, dotacion, ingresos, egresos, masaImponible, masaNoImp, totalCotiz, totalLiquido, costoEmp, liquidaciones: liqMes.length };
  });

  const mesActual = dataPorMes.at(-1) || {};
  const mesAnterior = dataPorMes.at(-2) || {};

  const trend = (actual, anterior) => {
    if (!anterior || anterior === 0) return undefined;
    return Math.round(((actual - anterior) / anterior) * 100 * 10) / 10;
  };

  // ── Rotación ──
  const rotacionSerie = dataPorMes.map(m => calcularTasaRotacion(m.ingresos, m.egresos, m.dotacion));
  const rotacionActual = rotacionSerie.at(-1) || 0;

  // ── Ausentismo (con datos de asistencia si existieran; simplificado) ──
  const totalFiniquitados = trabajadores.filter(t => t.estado === 'finiquitado').length;
  const totalActivos = trabFilt.filter(t => t.estado === 'activo').length;
  const totalInactivos = trabFilt.filter(t => t.estado === 'inactivo').length;

  // ── Sueldo promedio por área ──
  const promedioArea = AREAS.map(area => {
    const trabjArea = trabFilt.filter(t => t.area === area && t.estado === 'activo');
    const sueldos = trabjArea.map(t => {
      const c = contratos.find(c => c.trabajadorId === t.id && c.estado === 'vigente');
      return parseInt(c?.sueldoBase || 0);
    }).filter(s => s > 0);
    const promedio = sueldos.length ? Math.round(sueldos.reduce((a, b) => a + b, 0) / sueldos.length) : 0;
    return { area, promedio, count: trabjArea.length };
  }).filter(a => a.count > 0).sort((a, b) => b.promedio - a.promedio);

  const maxPromedio = Math.max(...promedioArea.map(a => a.promedio), 1);

  // ── Costo por empresa ──
  const costoEmpresa = EMPRESAS.map(emp => {
    const trabEmp = trabajadores.filter(t => t.empresa === emp && t.estado === 'activo');
    const liqEmp = liquidacionesVigentes(liquidaciones).filter(l => {
      const t = trabajadores.find(t => t.id === l.trabajadorId);
      const m = dataPorMes.at(-1);
      return t?.empresa === emp && l.mes === String(m?.mes || '').padStart(2, '0') && l.anio === String(m?.anio || '');
    });
    let costo = 0;
    liqEmp.forEach(l => {
      const cont = contratos.find(c => c.id === l.contratoId);
      if (!cont) return;
      const c = liquidacionDe(trabajadores.find(t => t.id === l.trabajadorId), cont, l);
      costo += c.imponible + (c.cesEmpM || 0) + (c.sisEmpM || 0);
    });
    return { empresa: emp, trabajadores: trabEmp.length, costo };
  }).filter(e => e.trabajadores > 0).sort((a, b) => b.costo - a.costo);

  const maxCosto = Math.max(...costoEmpresa.map(e => e.costo), 1);

  // ── Proyección anual (simple: costo mes actual × 12) ──
  const proyAnual = (mesActual.costoEmp || 0) * 12;

  const fmt = n => n ? `$${Math.round(n).toLocaleString('es-CL')}` : '$0';
  const fmtK = n => n >= 1000000 ? `$${(n / 1000000).toFixed(1)}M` : n >= 1000 ? `$${Math.round(n / 1000)}K` : fmt(n);

  // ═══════════════════════════════════════════════════════════════════════
  // REPORTES OPERATIVOS — del período puntual (repMes/repAnio)
  // ═══════════════════════════════════════════════════════════════════════

  const liqPeriodo = liquidacionesVigentes(liquidaciones)
    .filter(l => l.mes === repMes && l.anio === repAnio && idsTrab.has(l.trabajadorId))
    .map(l => {
      const t = trabajadores.find(x => x.id === l.trabajadorId);
      const c = contratos.find(x => x.id === l.contratoId);
      return { l, t, c, calc: c ? liquidacionDe(t, c, l) : null };
    })
    .filter(x => x.calc);

  // ── Detalle de leyes sociales ──
  // Una fila por trabajador con todo lo que se entera: lo que se le descuenta
  // y lo que paga la empresa. Es la planilla que se cuadra contra Previred.
  const filasLeyes = liqPeriodo.map(({ t, calc }) => ({
    rut: t?.rut || '',
    nombre: nombreTrabajador(t),
    afp: t?.afp || '—',
    salud: t?.prevision === 'Isapre' ? (t?.isapre || 'Isapre') : 'Fonasa',
    imponible: calc.imponible,
    afpM: calc.afpM,
    salM: calc.salM,
    cesM: calc.cesM,
    sisEmp: calc.sisEmpM || 0,
    cesEmp: calc.cesEmpM || 0,
    mutual: calc.mutualM || 0,
    iut: calc.iut || 0,
  }));

  const totalLeyes = filasLeyes.reduce((a, f) => ({
    imponible: a.imponible + f.imponible, afpM: a.afpM + f.afpM, salM: a.salM + f.salM,
    cesM: a.cesM + f.cesM, sisEmp: a.sisEmp + f.sisEmp, cesEmp: a.cesEmp + f.cesEmp,
    mutual: a.mutual + f.mutual, iut: a.iut + f.iut,
  }), { imponible: 0, afpM: 0, salM: 0, cesM: 0, sisEmp: 0, cesEmp: 0, mutual: 0, iut: 0 });

  // ── Resumen por institución ──
  // "Aprox. montos a pagar": cuánto le toca a cada AFP y a cada isapre, que es
  // como llegan las planillas de pago.
  const porInstitucion = (() => {
    const m = {};
    filasLeyes.forEach(f => {
      const addAfp = m[`AFP ${f.afp}`] || (m[`AFP ${f.afp}`] = { tipo: 'AFP', nombre: f.afp, personas: 0, monto: 0 });
      addAfp.personas++; addAfp.monto += f.afpM + f.sisEmp;
      const addSal = m[`SALUD ${f.salud}`] || (m[`SALUD ${f.salud}`] = { tipo: 'Salud', nombre: f.salud, personas: 0, monto: 0 });
      addSal.personas++; addSal.monto += f.salM;
    });
    const lista = Object.values(m).sort((a, b) => b.monto - a.monto);
    lista.push({ tipo: 'AFC', nombre: 'Seguro de cesantía', personas: filasLeyes.length, monto: totalLeyes.cesM + totalLeyes.cesEmp });
    lista.push({ tipo: 'Mutual', nombre: 'Ley 16.744', personas: filasLeyes.length, monto: totalLeyes.mutual });
    lista.push({ tipo: 'SII', nombre: 'Impuesto único (F29)', personas: filasLeyes.filter(f => f.iut > 0).length, monto: totalLeyes.iut });
    return lista;
  })();

  // ── Vencimientos de contrato ──
  // Hacia adelante N meses, pero también deja mirar lo ya vencido: un plazo
  // fijo que pasó su fecha y sigue "vigente" en el sistema es un indefinido
  // de hecho (Art. 159 N°4), y eso hay que verlo.
  const hoyISO = hoyChile();  // fecha de hoy en Chile, no en UTC
  const filasVenc = contratos
    .filter(c => c.fechaFin && idsTrab.has(c.trabajadorId) && c.estado === 'vigente')
    .map(c => {
      const t = trabajadores.find(x => x.id === c.trabajadorId);
      const dias = diasEntre(hoyISO, c.fechaFin);
      const plazosFijos = contratos.filter(x => x.trabajadorId === c.trabajadorId
        && String(x.tipoContrato || '').toLowerCase().includes('plazo')).length;
      return { c, t, dias, pasaAIndefinido: plazosFijos >= 2 };
    })
    .filter(x => x.dias <= mesesVenc * 30)
    .sort((a, b) => a.dias - b.dias);

  // ── Ausentismo y horas ──
  const prefijoMes = `${repAnio}-${repMes}`;
  const ausPeriodo = ausencias.filter(a =>
    idsTrab.has(a.trabajadorId) && String(a.fechaDesde || '').startsWith(prefijoMes));

  const filasAusentismo = trabFilt.map(t => {
    const suyas = ausPeriodo.filter(a => a.trabajadorId === t.id);
    const dias = (tipo) => suyas.filter(a => a.tipo === tipo)
      .reduce((s, a) => s + (parseInt(a.dias) || 1), 0);
    const liq = liqPeriodo.find(x => x.t?.id === t.id);
    return {
      rut: t.rut || '', nombre: nombreTrabajador(t), area: t.area || '—',
      diasTrabajados: liq?.calc?.diasTrab ?? '—',
      sinGoce: dias('sin goce'),
      injustificada: dias('falta injustificada'),
      conGoce: dias('permiso con goce'),
      licencia: dias('licencia medica') + dias('licencia maternal'),
      horasExtra: liq ? (parseFloat(liq.l.horasExtra) || 0) : 0,
      montoExtra: liq?.calc?.heM || 0,
    };
  }).filter(f => f.sinGoce || f.injustificada || f.conGoce || f.licencia || f.horasExtra);

  // ── Finiquitos del período ──
  const filasFiniq = finiquitos
    // Los anulados no son salidas: no cuentan en el reporte.
    .filter(f => f.estado !== 'anulado' && String(f.fechaTermino || '').startsWith(prefijoMes) && idsTrab.has(f.trabajadorId))
    .map(f => {
      const t = trabajadores.find(x => x.id === f.trabajadorId);
      const c = contratos.find(x => x.id === f.contratoId);
      const calc = calcularFiniquito(f, c, t);
      return { f, t, calc };
    });
  const totalFiniq = filasFiniq.reduce((s, x) => s + (x.calc?.totalFiniquito || 0), 0);

  const INNER_TABS = [
    { id: 'kpis', label: 'KPIs Ejecutivos' },
    { id: 'nomina', label: 'Evolución Nómina' },
    // Los cuatro de abajo son los que RRHH pidió por nombre: son operativos —
    // se usan para pagar, para avisar y para fiscalizar— a diferencia de los
    // de arriba, que son de análisis. Todos descargan CSV del período filtrado.
    { id: 'leyes', label: 'Leyes sociales' },
    { id: 'vencimientos', label: 'Vencimientos de contrato' },
    { id: 'ausentismo', label: 'Ausentismo y horas' },
    { id: 'finiq', label: 'Finiquitos del período' },
    { id: 'rotacion', label: 'Rotación' },
    { id: 'costos', label: 'Costo Laboral' },
    { id: 'headcount', label: 'Headcount' },
  ];

  if (loading) return (
    <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
    </div>
  );

  // ── Exportar PDF general ──
  const handlePDF = () => {
    const liqs = dataPorMes;
    const kpiHTML = `<div class="kpi-grid">
      ${[
        ['Activos', totalActivos],
        ['Masa bruta/mes', fmtK(mesActual.masaImponible || 0)],
        ['Costo empresa/mes', fmtK(mesActual.costoEmp || 0)],
        ['Rotación', `${rotacionActual}%`],
      ].map(([l, v]) => `<div class="kpi"><div class="kpi-v">${v}</div><div class="kpi-l">${l}</div></div>`).join('')}
    </div>`;

    const tablaHTML = `<table>
      <thead><tr><th>Mes</th><th>Dotación</th><th>Ingresos</th><th>Egresos</th><th>Masa imponible</th><th>Costo empresa</th><th>Rotación</th></tr></thead>
      <tbody>${liqs.map((m, i) => `<tr>
        <td>${m.label}</td><td>${m.dotacion}</td><td>${m.ingresos}</td><td>${m.egresos}</td>
        <td>${fmtK(m.masaImponible)}</td><td>${fmtK(m.costoEmp)}</td><td>${rotacionSerie[i]}%</td>
      </tr>`).join('')}
      <tr class="total-row"><td>PROYECCIÓN ANUAL</td><td></td><td></td><td></td><td>${fmtK(proyAnual / 12 * 12)}</td><td>${fmtK(proyAnual)}</td><td></td></tr>
      </tbody></table>`;

    const areaHTML = `<table>
      <thead><tr><th>Área</th><th>N° trabajadores</th><th>Sueldo promedio</th></tr></thead>
      <tbody>${promedioArea.map(a => `<tr><td>${a.area}</td><td>${a.count}</td><td>${fmt(a.promedio)}</td></tr>`).join('')}</tbody>
    </table>`;

    const empHTML = `<table>
      <thead><tr><th>Empresa</th><th>Trabajadores</th><th>Costo mes</th></tr></thead>
      <tbody>${costoEmpresa.map(e => `<tr><td>${e.empresa}</td><td>${e.trabajadores}</td><td>${fmt(e.costo)}</td></tr>`).join('')}</tbody>
    </table>`;

    generarPDFReporte(
      'Reporte Ejecutivo RRHH',
      filtroEmpresa || 'Todas las empresas',
      `Últimos ${periodoMeses} meses`,
      [
        { titulo: 'KPIs Principales', contenido: kpiHTML },
        { titulo: `Evolución últimos ${periodoMeses} meses`, contenido: tablaHTML },
        { titulo: 'Sueldo promedio por área', contenido: areaHTML },
        { titulo: 'Costo laboral por empresa', contenido: empHTML },
      ]
    );
  };

  const handleCSV = () => {
    const filas = dataPorMes.map((m, i) => ({
      'Mes': m.label,
      'Dotacion': m.dotacion,
      'Ingresos': m.ingresos,
      'Egresos': m.egresos,
      'Masa_Imponible': m.masaImponible,
      'Masa_NoImponible': m.masaNoImp,
      'Total_Cotizaciones': m.totalCotiz,
      'Liquido_Total': m.totalLiquido,
      'Costo_Empresa': m.costoEmp,
      'Rotacion_Pct': rotacionSerie[i],
    }));
    exportarReporteCSV(filas,
      ['Mes', 'Dotacion', 'Ingresos', 'Egresos', 'Masa_Imponible', 'Masa_NoImponible', 'Total_Cotizaciones', 'Liquido_Total', 'Costo_Empresa', 'Rotacion_Pct'],
      `Reporte_RRHH_${filtroEmpresa || 'Global'}`
    );
  };

  return (
    <div className="space-y-5">

      {/* Filtros globales */}
      <div className="bg-cuaderno-hoja rounded-md border border-cuaderno-renglon px-5 py-4 flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[140px]">
          <p className="text-[13px] text-cuaderno-grafito mb-1">Empresa</p>
          <select className={inp} value={filtroEmpresa} onChange={e => setFiltroEmpresa(e.target.value)}>
            <option value="">Todas</option>
            {EMPRESAS.map(e => <option key={e}>{e}</option>)}
          </select>
        </div>
        <div className="flex-1 min-w-[120px]">
          <p className="text-[13px] text-cuaderno-grafito mb-1">Área</p>
          <select className={inp} value={filtroArea} onChange={e => setFiltroArea(e.target.value)}>
            <option value="">Todas</option>
            {AREAS.map(a => <option key={a}>{a}</option>)}
          </select>
        </div>
        <div className="flex-1 min-w-[120px]">
          <p className="text-[13px] text-cuaderno-grafito mb-1">Período</p>
          <select className={inp} value={periodoMeses} onChange={e => setPeriodoMeses(parseInt(e.target.value))}>
            {[3, 6, 9, 12].map(m => <option key={m} value={m}>Últimos {m} meses</option>)}
          </select>
        </div>
        <div className="flex gap-2 ml-auto">
          <button onClick={handleCSV}
            className="flex items-center gap-1.5 px-4 py-2.5 bg-cuaderno-hoja hover:bg-cuaderno-menta text-cuaderno-verde text-[16px] rounded-md transition-colors">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
            Excel
          </button>
          <button onClick={handlePDF}
            className="flex items-center gap-1.5 px-4 py-2.5 bg-cuaderno-tinta text-cuaderno-hoja text-[16px] rounded-md hover:opacity-90 transition-all ">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
            PDF ejecutivo
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
        <div className="flex border-b border-cuaderno-renglon overflow-x-auto">
          {INNER_TABS.map(t => (
            <button key={t.id} onClick={() => setTabInner(t.id)}
              className={`flex-shrink-0 px-5 py-3.5 text-[16px] transition-colors border-b-2 -mb-px whitespace-nowrap ${tabInner === t.id
                  ? 'border-cuaderno-tinta text-cuaderno-tinta bg-cuaderno-papel'
                  : 'border-transparent text-cuaderno-grafito hover:text-cuaderno-tinta hover:bg-cuaderno-papel/80'
                }`}>{t.label}</button>
          ))}
        </div>

        <div className="p-5">

          {/* ════════════════════════════════════
              KPIs EJECUTIVOS
          ════════════════════════════════════ */}
          {tabInner === 'kpis' && (
            <div className="space-y-6">
              {/* Row 1 — Dotación */}
              <div>
                <p className="text-[14px] text-cuaderno-grafito mb-3">Dotación actual</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <KPICard label="Activos" valor={totalActivos} color="text-cuaderno-tinta" bg="bg-cuaderno-papel" />
                  <KPICard label="Inactivos" valor={totalInactivos} color="text-cuaderno-tinta" bg="bg-cuaderno-papel" />
                  <KPICard label="Finiquitados" valor={totalFiniquitados} color="text-cuaderno-roja" bg="bg-cuaderno-rosa/60" />
                  <KPICard label="Total registrados" valor={trabFilt.length} color="text-cuaderno-tinta" bg="bg-cuaderno-papel" />
                </div>
              </div>

              {/* Row 2 — Nómina mes actual */}
              <div>
                <p className="text-[14px] text-cuaderno-grafito mb-3">
                  Nómina — {mesActual.label || '—'}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <KPICard label="Masa imponible" valor={fmtK(mesActual.masaImponible || 0)} color="text-cuaderno-tinta" bg="bg-cuaderno-papel"
                    trend={trend(mesActual.masaImponible, mesAnterior.masaImponible)} />
                  <KPICard label="Total cotizaciones" valor={fmtK(mesActual.totalCotiz || 0)} color="text-cuaderno-roja" bg="bg-cuaderno-rosa/60" />
                  <KPICard label="Líquido total" valor={fmtK(mesActual.totalLiquido || 0)} color="text-cuaderno-verde" bg="bg-cuaderno-menta/60"
                    trend={trend(mesActual.totalLiquido, mesAnterior.totalLiquido)} />
                  <KPICard label="Costo empresa" valor={fmtK(mesActual.costoEmp || 0)} color="text-cuaderno-tinta" bg="bg-cuaderno-papel"
                    sub="incl. aportes empleador"
                    trend={trend(mesActual.costoEmp, mesAnterior.costoEmp)} />
                </div>
              </div>

              {/* Row 3 — Proyecciones */}
              <div>
                <p className="text-[14px] text-cuaderno-grafito mb-3">Proyección anual</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <KPICard label="Costo laboral anual" valor={fmtK(proyAnual)} color="text-cuaderno-tinta" bg="bg-cuaderno-papel"
                    sub={`basado en ${mesActual.label || '—'} × 12`} />
                  <KPICard label="Costo por trabajador/mes" valor={totalActivos ? fmtK(Math.round((mesActual.costoEmp || 0) / totalActivos)) : '—'} color="text-cuaderno-tinta" bg="bg-cuaderno-papel" />
                  <KPICard label="Ratio cotiz./imponible" valor={mesActual.masaImponible ? `${Math.round((mesActual.totalCotiz || 0) / (mesActual.masaImponible) * 100)}%` : '—'} color="text-cuaderno-tinta" bg="bg-cuaderno-papel" />
                </div>
              </div>

              {/* Row 4 — Rotación y alertas */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-cuaderno-papel rounded-md p-4">
                  <p className="text-[14px] text-cuaderno-grafito mb-3">Tasa de rotación</p>
                  <div className="flex items-end gap-4">
                    <div>
                      <p className={`text-[32px] ${rotacionActual > 5 ? 'text-cuaderno-roja' : rotacionActual > 2 ? 'text-cuaderno-margen' : 'text-cuaderno-verde'}`}>{rotacionActual}%</p>
                      <p className="text-[14px] text-cuaderno-grafito mt-1">{mesActual.label || '—'} · Ref. saludable: &lt;2%/mes</p>
                    </div>
                    <LineaMini data={rotacionSerie} color={rotacionActual > 5 ? '#A3302A' : rotacionActual > 2 ? '#C9665A' : '#2F6B4F'} height={44} />
                  </div>
                </div>
                <div className="bg-cuaderno-papel rounded-md p-4">
                  <p className="text-[14px] text-cuaderno-grafito mb-3">Alertas clave</p>
                  <div className="space-y-2">
                    {rotacionActual > 5 && (
                      <div className="flex items-start gap-2 text-[14px]">
                        <span className="w-2 h-2 rounded-full bg-cuaderno-roja mt-0.5 flex-shrink-0" />
                        <span className="text-cuaderno-roja ">Rotación alta ({rotacionActual}%). Revisar causales de salida.</span>
                      </div>
                    )}
                    {(mesActual.costoEmp || 0) > (mesAnterior.costoEmp || 0) * 1.1 && (
                      <div className="flex items-start gap-2 text-[14px]">
                        <span className="w-2 h-2 rounded-full bg-cuaderno-durazno mt-0.5 flex-shrink-0" />
                        <span className="text-cuaderno-margen ">Costo laboral creció más de un 10% vs. mes anterior.</span>
                      </div>
                    )}
                    {totalActivos > 0 && (
                      <div className="flex items-start gap-2 text-[14px]">
                        <span className="w-2 h-2 rounded-full bg-cuaderno-verde mt-0.5 flex-shrink-0" />
                        <span className="text-cuaderno-verde ">{totalActivos} trabajadores activos. {totalInactivos > 0 ? `${totalInactivos} inactivos.` : ''}</span>
                      </div>
                    )}
                    {mesActual.dotacion === 0 && (
                      <div className="flex items-start gap-2 text-[14px]">
                        <span className="w-2 h-2 rounded-full bg-cuaderno-separador mt-0.5 flex-shrink-0" />
                        <span className="text-cuaderno-grafito ">Sin liquidaciones registradas para {mesActual.label}.</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ════════════════════════════════════
              EVOLUCIÓN NÓMINA
          ════════════════════════════════════ */}
          {tabInner === 'nomina' && (
            <div className="space-y-5">
              <p className="text-[14px] text-cuaderno-grafito ">Evolución masa salarial — últimos {periodoMeses} meses</p>

              {/* Barras horizontales por mes */}
              <div>
                {dataPorMes.map((m, i) => {
                  const maxMasa = Math.max(...dataPorMes.map(d => d.masaImponible), 1);
                  const esActual = i === dataPorMes.length - 1;
                  return (
                    <div key={m.label} className={`flex items-center gap-3 mb-2 ${esActual ? 'opacity-100' : 'opacity-80'}`}>
                      <span className="text-[14px] text-cuaderno-grafito w-24 text-right flex-shrink-0">{m.label}</span>
                      <div className="flex-1 h-7 bg-cuaderno-papel rounded-md overflow-hidden relative">
                        <div className={`h-full rounded-md transition-all duration-500 flex items-center justify-end pr-2 ${esActual ? 'bg-cuaderno-hoja ' : 'bg-cuaderno-hoja '}`}
                          style={{ width: `${Math.max((m.masaImponible / maxMasa) * 100, 3)}%` }}>
                        </div>
                      </div>
                      <span className="text-[14px] text-cuaderno-tinta w-20 flex-shrink-0">{fmtK(m.masaImponible)}</span>
                      <span className={`text-[14px] w-14 flex-shrink-0 ${m.costoEmp > (dataPorMes[i - 1]?.costoEmp || 0) ? 'text-cuaderno-roja' : 'text-cuaderno-verde'}`}>
                        {i > 0 ? (m.masaImponible > (dataPorMes[i - 1]?.masaImponible || 0) ? '▲' : '▼') : ''} {i > 0 && dataPorMes[i - 1]?.masaImponible ? `${Math.abs(Math.round(((m.masaImponible - (dataPorMes[i - 1]?.masaImponible || 0)) / (dataPorMes[i - 1]?.masaImponible || 1)) * 100))}%` : ''}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Tabla detalle */}
              <div className="overflow-x-auto rounded-md border border-cuaderno-renglon">
                <table className="w-full min-w-[700px] text-[16px]">
                  <thead>
                    <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                      {['Mes', 'Dotación', 'Liquidaciones', 'Masa imp.', 'No imp.', 'Cotizaciones', 'Líquido', 'Costo empresa'].map(h => (
                        <th key={h} className="px-3 py-2.5 text-left text-[13px] text-cuaderno-grafito ">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-cuaderno-renglon">
                    {dataPorMes.map((m, i) => (
                      <tr key={m.label} className={`${i === dataPorMes.length - 1 ? 'bg-cuaderno-papel' : ''} hover:bg-cuaderno-papel transition-colors`}>
                        <td className="px-3 py-2.5 text-cuaderno-tinta">{m.label}</td>
                        <td className="px-3 py-2.5 text-center text-cuaderno-tinta">{m.dotacion}</td>
                        <td className="px-3 py-2.5 text-center text-cuaderno-tinta">{m.liquidaciones}</td>
                        <td className="px-3 py-2.5 text-cuaderno-tinta">{fmtK(m.masaImponible)}</td>
                        <td className="px-3 py-2.5 text-cuaderno-grafito">{fmtK(m.masaNoImp)}</td>
                        <td className="px-3 py-2.5 text-cuaderno-roja">{fmtK(m.totalCotiz)}</td>
                        <td className="px-3 py-2.5 text-cuaderno-verde">{fmtK(m.totalLiquido)}</td>
                        <td className="px-3 py-2.5 text-cuaderno-tinta">{fmtK(m.costoEmp)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                      <td className="px-3 py-2.5 text-cuaderno-tinta text-[14px]" colSpan={3}>PROYECCIÓN ANUAL</td>
                      <td className="px-3 py-2.5 text-cuaderno-tinta">{fmtK(proyAnual / 12 * 12)}</td>
                      <td />
                      <td />
                      <td />
                      <td className="px-3 py-2.5 text-cuaderno-tinta">{fmtK(proyAnual)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {/* ════════════════════════════════════
              ROTACIÓN
          ════════════════════════════════════ */}
          {/* ════════════════════════════════════
              REPORTES OPERATIVOS
          ════════════════════════════════════ */}
          {['leyes', 'vencimientos', 'ausentismo', 'finiq'].includes(tabInner) && (
            <div className="mb-5 flex flex-wrap items-end gap-3 pb-4 border-b border-cuaderno-renglon">
              {tabInner !== 'vencimientos' ? (
                <>
                  <div>
                    <label className="text-[13px] text-cuaderno-grafito">Mes</label>
                    <select value={repMes} onChange={e => setRepMes(e.target.value)} className={inp + ' mt-1'}>
                      {MESES.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-[13px] text-cuaderno-grafito">Año</label>
                    <input value={repAnio} onChange={e => setRepAnio(e.target.value)} className={inp + ' mt-1 w-24'} />
                  </div>
                </>
              ) : (
                <div>
                  <label className="text-[13px] text-cuaderno-grafito">Ventana</label>
                  <select value={mesesVenc} onChange={e => setMesesVenc(Number(e.target.value))} className={inp + ' mt-1'}>
                    {[1, 2, 3, 6, 12].map(n => <option key={n} value={n}>Próximos {n} {n === 1 ? 'mes' : 'meses'}</option>)}
                  </select>
                </div>
              )}
              <p className="text-[14px] text-cuaderno-grafito ml-auto max-w-sm leading-snug">
                Los filtros de empresa y área de arriba también se aplican. Lo que ves es lo que se descarga.
              </p>
            </div>
          )}

          {/* ── Leyes sociales ── */}
          {tabInner === 'leyes' && (
            <div className="space-y-6">
              <CabeceraReporte
                titulo={`Leyes sociales · ${MESES[parseInt(repMes) - 1]} ${repAnio}`}
                sub={`${filasLeyes.length} trabajadores · ${fmt(totalLeyes.afpM + totalLeyes.salM + totalLeyes.cesM + totalLeyes.sisEmp + totalLeyes.cesEmp + totalLeyes.mutual)} a enterar en total`}
                onCSV={() => exportarReporteCSV([
                  ['RUT', 'Nombre', 'AFP', 'Salud', 'Imponible', 'AFP trab.', 'Salud trab.', 'AFC trab.', 'SIS empresa', 'AFC empresa', 'Mutual', 'Impuesto único'],
                  ...filasLeyes.map(f => [f.rut, f.nombre, f.afp, f.salud, f.imponible, f.afpM, f.salM, f.cesM, f.sisEmp, f.cesEmp, f.mutual, f.iut]),
                  ['', 'TOTALES', '', '', totalLeyes.imponible, totalLeyes.afpM, totalLeyes.salM, totalLeyes.cesM, totalLeyes.sisEmp, totalLeyes.cesEmp, totalLeyes.mutual, totalLeyes.iut],
                ], `Leyes sociales ${repAnio}-${repMes}`)}
                puedeCSV={!!filasLeyes.length}
              />

              {filasLeyes.length > 0 && (
                <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
                  {/* Dónde se va la plata: la pregunta de una línea que hoy
                      había que responder sumando doce columnas a mano. */}
                  <div className="lg:col-span-2 rounded-md bg-cuaderno-hoja border border-cuaderno-renglon p-5"
                    style={{ boxShadow: 'none' }}>
                    <p className="text-[13px] text-cuaderno-grafito mb-4">Distribución</p>
                    <div className="flex items-center gap-5">
                      <DonutChart size={120} thickness={20} segments={[
                        { label: 'AFP + SIS', value: totalLeyes.afpM + totalLeyes.sisEmp, color: '#1F2B45' },
                        { label: 'Salud',     value: totalLeyes.salM,  color: '#1F2B45' },
                        { label: 'AFC',       value: totalLeyes.cesM + totalLeyes.cesEmp, color: '#C9665A' },
                        { label: 'Mutual',    value: totalLeyes.mutual, color: '#2F6B4F' },
                        { label: 'Impuesto',  value: totalLeyes.iut,    color: '#A3302A' },
                      ]} />
                      <div className="space-y-1.5 min-w-0">
                        {[
                          ['AFP + SIS', totalLeyes.afpM + totalLeyes.sisEmp, '#1F2B45'],
                          ['Salud',     totalLeyes.salM,  '#1F2B45'],
                          ['AFC',       totalLeyes.cesM + totalLeyes.cesEmp, '#C9665A'],
                          ['Mutual',    totalLeyes.mutual, '#2F6B4F'],
                          ['Impuesto',  totalLeyes.iut,    '#A3302A'],
                        ].filter(([, v]) => v > 0).map(([l, v, c]) => (
                          <div key={l} className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: c }} />
                            <span className="text-[14px] text-cuaderno-grafito flex-1">{l}</span>
                            <span className="text-[14px] text-cuaderno-tinta">{fmtK(v)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Dos bolsillos distintos, separados: lo que se le descuenta
                      al trabajador y lo que sale del bolsillo de la empresa. */}
                  <div className="lg:col-span-3 grid grid-cols-2 gap-4">
                    <div className="rounded-md p-5" style={{ background: '#F5F8EF', border: '1px solid rgba(31,43,69,0.15)' }}>
                      <p className="text-[13px] text-cuaderno-tinta">Descuento al trabajador</p>
                      <p className="text-[24px] text-cuaderno-tinta mt-1 ">
                        <Cifra valor={totalLeyes.afpM + totalLeyes.salM + totalLeyes.cesM} escala="pesos" color="heredar" vacio="0" />
                      </p>
                      <p className="text-[14px] text-cuaderno-tinta/70 mt-0.5">AFP, salud y cesantía</p>
                    </div>
                    <div className="rounded-md p-5" style={{ background: '#F5F8EF', border: '1px solid rgba(47,107,79,0.18)' }}>
                      <p className="text-[13px] text-cuaderno-verde">Costo de la empresa</p>
                      <p className="text-[24px] text-cuaderno-verde mt-1 ">
                        <Cifra valor={totalLeyes.sisEmp + totalLeyes.cesEmp + totalLeyes.mutual} escala="pesos" color="heredar" vacio="0" />
                      </p>
                      <p className="text-[14px] text-cuaderno-verde/70 mt-0.5">SIS, AFC empleador y mutual</p>
                    </div>
                    <div className="col-span-2 rounded-md bg-cuaderno-hoja border border-cuaderno-renglon px-5 py-4"
                      style={{ boxShadow: 'none' }}>
                      <div className="flex items-baseline justify-between">
                        <div>
                          <p className="text-[13px] text-cuaderno-grafito">Masa imponible</p>
                          <p className="text-[22px] text-cuaderno-tinta mt-0.5"><Cifra valor={totalLeyes.imponible} escala="pesos" color="heredar" vacio="0" /></p>
                        </div>
                        <div className="text-right">
                          <p className="text-[13px] text-cuaderno-grafito">Carga total</p>
                          <p className="text-[22px] text-cuaderno-tinta mt-0.5">
                            {totalLeyes.imponible ? Math.round(((totalLeyes.afpM + totalLeyes.salM + totalLeyes.cesM + totalLeyes.sisEmp + totalLeyes.cesEmp + totalLeyes.mutual) / totalLeyes.imponible) * 100) : 0}%
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {filasLeyes.length > 0 && (
                <div>
                  <p className="text-[13px] text-cuaderno-grafito mb-3">Montos a pagar por institución</p>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    {porInstitucion.filter(x => x.monto > 0).map(x => (
                      <CardInstitucion key={x.tipo + x.nombre} {...x} fmt={fmt} />
                    ))}
                  </div>
                </div>
              )}

              <TablaReporte
                grupos={filasLeyes.length ? [
                  { span: 5, label: 'Trabajador',           color: '#5F635B', bg: '#C9D6E6' },
                  { span: 3, label: 'Descuento al trabajador', color: '#1F2B45', bg: '#DCD6F0' },
                  { span: 3, label: 'Costo de la empresa',  color: '#2F6B4F', bg: '#CFE8D5' },
                  { span: 1, label: 'SII',                  color: '#A3302A', bg: '#F5CFCB' },
                ] : null}
                cols={[
                  { h: 'Nombre', align: 'left' }, { h: 'RUT', tenue: true }, { h: 'AFP', tenue: true },
                  { h: 'Salud', tenue: true }, { h: 'Imponible', destacar: true },
                  { h: 'AFP' }, { h: 'Salud' }, { h: 'AFC' },
                  { h: 'SIS' }, { h: 'AFC emp.' }, { h: 'Mutual' },
                  { h: 'IUT' },
                ]}
                filas={filasLeyes.map(f => [
                  f.nombre, f.rut, f.afp, f.salud, fmt(f.imponible),
                  fmt(f.afpM), fmt(f.salM), fmt(f.cesM),
                  fmt(f.sisEmp), fmt(f.cesEmp), fmt(f.mutual), f.iut ? fmt(f.iut) : '—',
                ])}
                totales={['TOTALES', '', '', '', fmt(totalLeyes.imponible),
                  fmt(totalLeyes.afpM), fmt(totalLeyes.salM), fmt(totalLeyes.cesM),
                  fmt(totalLeyes.sisEmp), fmt(totalLeyes.cesEmp), fmt(totalLeyes.mutual), fmt(totalLeyes.iut)]}
                vacio="No hay liquidaciones en este período con los filtros aplicados. Prueba con otro mes o quita el filtro de empresa."
              />
            </div>
          )}

          {/* ── Vencimientos de contrato ── */}
          {tabInner === 'vencimientos' && (() => {
            const vencidos = filasVenc.filter(x => x.dias < 0);
            const urgentes = filasVenc.filter(x => x.dias >= 0 && x.dias <= 30);
            const indef    = filasVenc.filter(x => x.pasaAIndefinido);
            return (
              <div className="space-y-6">
                <CabeceraReporte
                  titulo="Vencimientos de contrato"
                  sub={`${filasVenc.length} contratos en la ventana · ordenados por urgencia`}
                  onCSV={() => exportarReporteCSV([
                    ['RUT', 'Nombre', 'Tipo', 'Cargo', 'Inicio', 'Término', 'Días', 'Estado', 'Pasa a indefinido si se renueva'],
                    ...filasVenc.map(({ c, t, dias, pasaAIndefinido }) => [
                      t?.rut || '', nombreTrabajador(t), c.tipoContrato || '', c.cargo || '',
                      c.fechaInicio || '', c.fechaFin || '', dias,
                      dias < 0 ? 'VENCIDO' : 'Por vencer', pasaAIndefinido ? 'SÍ' : 'No',
                    ]),
                  ], `Vencimientos de contrato ${mesesVenc}m`)}
                  puedeCSV={!!filasVenc.length}
                />

                <div className="grid grid-cols-3 gap-4">
                  {[
                    ['Vencidos sin cerrar', vencidos.length, '#A3302A', '#F5CFCB', 'Su plazo ya pasó y siguen vigentes'],
                    ['Vencen en 30 días',   urgentes.length, '#C9665A', '#F7DCC4', 'Hay que decidir renovar o finiquitar'],
                    ['Pasan a indefinido',  indef.length,    '#1F2B45', '#DCD6F0', 'Art. 159 N°4 — segunda renovación'],
                  ].map(([label, valor, color, bg, nota]) => (
                    <div key={label} className="rounded-md p-5" style={{ background: bg, border: `1px solid ${color}22` }}>
                      <p className="text-[13px] " style={{ color }}>{label}</p>
                      <p className="text-[28px] mt-1 " style={{ color: valor > 0 ? color : '#1F2B45' }}>{valor}</p>
                      <p className="text-[14px] text-cuaderno-grafito mt-1 leading-snug">{nota}</p>
                    </div>
                  ))}
                </div>

                <TablaReporte
                  cols={[
                    { h: 'Nombre', align: 'left' }, { h: 'Tipo', tenue: true }, { h: 'Cargo', tenue: true },
                    { h: 'Término' }, { h: 'Plazo', destacar: true }, { h: 'Alerta' },
                  ]}
                  filas={filasVenc.map(({ c, t, dias, pasaAIndefinido }) => [
                    nombreTrabajador(t), c.tipoContrato || '—', c.cargo || '—', c.fechaFin || '—',
                    dias < 0 ? `vencido hace ${Math.abs(dias)} d` : `en ${dias} d`,
                    pasaAIndefinido ? 'Pasa a indefinido' : '—',
                  ])}
                  vacio="Ningún contrato vence en la ventana seleccionada. Amplíala arriba si quieres mirar más adelante."
                />
              </div>
            );
          })()}

          {/* ── Ausentismo y horas ── */}
          {tabInner === 'ausentismo' && (() => {
            const tot = filasAusentismo.reduce((a, f) => ({
              sinGoce: a.sinGoce + f.sinGoce, inj: a.inj + f.injustificada,
              conGoce: a.conGoce + f.conGoce, lic: a.lic + f.licencia,
              he: a.he + f.horasExtra, monto: a.monto + f.montoExtra,
            }), { sinGoce: 0, inj: 0, conGoce: 0, lic: 0, he: 0, monto: 0 });

            // Días perdidos por área: la pregunta real de un jefe de RRHH no
            // es quién faltó, es dónde se está perdiendo el tiempo.
            const porArea = Object.values(filasAusentismo.reduce((m, f) => {
              const k = f.area || '—';
              (m[k] || (m[k] = { area: k, dias: 0, personas: 0 }));
              m[k].dias += f.sinGoce + f.injustificada + f.conGoce + f.licencia;
              m[k].personas++;
              return m;
            }, {})).filter(x => x.dias > 0).sort((a, b) => b.dias - a.dias);
            const maxArea = Math.max(1, ...porArea.map(x => x.dias));

            return (
              <div className="space-y-6">
                <CabeceraReporte
                  titulo={`Ausentismo y horas · ${MESES[parseInt(repMes) - 1]} ${repAnio}`}
                  sub={`${filasAusentismo.length} personas con movimiento · ${tot.sinGoce + tot.inj + tot.conGoce + tot.lic} días no trabajados`}
                  onCSV={() => exportarReporteCSV([
                    ['RUT', 'Nombre', 'Área', 'Días trabajados', 'Sin goce', 'Falta injustificada', 'Permiso con goce', 'Licencia médica', 'Horas extra', 'Monto horas extra'],
                    ...filasAusentismo.map(f => [f.rut, f.nombre, f.area, f.diasTrabajados, f.sinGoce, f.injustificada, f.conGoce, f.licencia, f.horasExtra, f.montoExtra]),
                  ], `Ausentismo y horas ${repAnio}-${repMes}`)}
                  puedeCSV={!!filasAusentismo.length}
                />

                {filasAusentismo.length > 0 && (
                  <>
                    <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                      {[
                        ['Sin goce',      tot.sinGoce, '#A3302A', 'descuentan'],
                        ['Injustificadas', tot.inj,    '#C9665A', 'descuentan'],
                        ['Con goce',      tot.conGoce, '#1F2B45', 'no descuentan'],
                        ['Licencia',      tot.lic,     '#1F2B45', 'las paga la isapre'],
                        ['Horas extra',   tot.he,      '#2F6B4F', fmt(tot.monto)],
                      ].map(([l, v, c, nota]) => (
                        <div key={l} className="rounded-md bg-cuaderno-hoja border border-cuaderno-renglon p-4"
                          style={{ boxShadow: 'none' }}>
                          <div className="w-1.5 h-1.5 rounded-full mb-2" style={{ background: c }} />
                          <p className="text-[13px] text-cuaderno-grafito">{l}</p>
                          <p className="text-[24px] mt-0.5 " style={{ color: v > 0 ? c : '#C9D6E6' }}>{v}</p>
                          <p className="text-[13px] text-cuaderno-grafito mt-0.5">{nota}</p>
                        </div>
                      ))}
                    </div>

                    {porArea.length > 0 && (
                      <div className="rounded-md bg-cuaderno-hoja border border-cuaderno-renglon p-5"
                        style={{ boxShadow: 'none' }}>
                        <p className="text-[13px] text-cuaderno-grafito mb-4">
                          Días no trabajados por área
                        </p>
                        <div className="space-y-3">
                          {porArea.map(a => (
                            <BarraH key={a.area} label={a.area} sub={`${a.personas} ${a.personas === 1 ? 'persona' : 'personas'}`}
                              value={a.dias} max={maxArea} color="#1F2B45"
                              formatValue={(v) => `${v} días`} />
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}

                <TablaReporte
                  grupos={filasAusentismo.length ? [
                    { span: 3, label: 'Trabajador',      color: '#5F635B', bg: '#C9D6E6' },
                    { span: 2, label: 'Descuentan',      color: '#A3302A', bg: '#F5CFCB' },
                    { span: 2, label: 'No descuentan',   color: '#1F2B45', bg: '#C9D6E6' },
                    { span: 2, label: 'Horas extra',     color: '#2F6B4F', bg: '#CFE8D5' },
                  ] : null}
                  cols={[
                    { h: 'Nombre', align: 'left' }, { h: 'Área', tenue: true }, { h: 'Días trab.', destacar: true },
                    { h: 'Sin goce' }, { h: 'Injustif.' },
                    { h: 'Con goce' }, { h: 'Licencia' },
                    { h: 'Horas' }, { h: 'Monto' },
                  ]}
                  filas={filasAusentismo.map(f => [
                    f.nombre, f.area, f.diasTrabajados,
                    f.sinGoce || '—', f.injustificada || '—',
                    f.conGoce || '—', f.licencia || '—',
                    f.horasExtra || '—', f.montoExtra ? fmt(f.montoExtra) : '—',
                  ])}
                  vacio="Sin ausencias ni horas extra en el mes. Si esperabas ver algo acá, revisa que estén registradas en Asistencia."
                />
              </div>
            );
          })()}

          {/* ── Finiquitos del período ── */}
          {tabInner === 'finiq' && (
            <div className="space-y-6">
              <CabeceraReporte
                titulo={`Finiquitos · ${MESES[parseInt(repMes) - 1]} ${repAnio}`}
                sub={`${filasFiniq.length} ${filasFiniq.length === 1 ? 'salida' : 'salidas'} · ${fmt(totalFiniq)} en total`}
                onCSV={() => exportarReporteCSV([
                  ['RUT', 'Nombre', 'Causal', 'Fecha término', 'Antigüedad', 'Indemnización años', 'Aviso previo', 'Feriado', 'Total finiquito'],
                  ...filasFiniq.map(({ f, t, calc }) => [
                    t?.rut || '', nombreTrabajador(t), f.causal || '', f.fechaTermino || '',
                    `${calc?.anios || 0}a ${calc?.meses || 0}m`,
                    (calc?.indemMonto || 0) + (calc?.indemObraMonto || 0), calc?.indemAvisoPrevio || 0,
                    calc?.totalFeriado || 0, calc?.totalFiniquito || 0,
                  ]),
                ], `Finiquitos ${repAnio}-${repMes}`)}
                puedeCSV={!!filasFiniq.length}
              />

              {filasFiniq.length > 0 && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {[
                    ['Salidas',             filasFiniq.length, '#1F2B45'],
                    ['Indemnización años',  fmtK(filasFiniq.reduce((s, x) => s + (x.calc?.indemMonto || 0) + (x.calc?.indemObraMonto || 0), 0)), '#A3302A'],
                    ['Feriado',             fmtK(filasFiniq.reduce((s, x) => s + (x.calc?.totalFeriado || 0), 0)), '#1F2B45'],
                    ['Total del período',   fmtK(totalFiniq), '#2F6B4F'],
                  ].map(([l, v, c]) => (
                    <div key={l} className="rounded-md bg-cuaderno-hoja border border-cuaderno-renglon p-4"
                      style={{ boxShadow: 'none' }}>
                      <div className="w-1.5 h-1.5 rounded-full mb-2" style={{ background: c }} />
                      <p className="text-[13px] text-cuaderno-grafito">{l}</p>
                      <p className="text-[22px] mt-0.5 " style={{ color: c }}>{v}</p>
                    </div>
                  ))}
                </div>
              )}

              <TablaReporte
                cols={[
                  { h: 'Nombre', align: 'left' }, { h: 'Causal', tenue: true }, { h: 'Término', tenue: true },
                  { h: 'Antigüedad' }, { h: 'Indem. años' }, { h: 'Aviso previo' }, { h: 'Feriado' },
                  { h: 'Total', destacar: true },
                ]}
                filas={filasFiniq.map(({ f, t, calc }) => [
                  nombreTrabajador(t), f.causal || '—', f.fechaTermino || '—',
                  `${calc?.anios || 0}a ${calc?.meses || 0}m`,
                  (calc?.indemMonto || calc?.indemObraMonto) ? fmt((calc.indemMonto || 0) + (calc.indemObraMonto || 0)) : '—',
                  calc?.indemAvisoPrevio ? fmt(calc.indemAvisoPrevio) : '—',
                  fmt(calc?.totalFeriado), fmt(calc?.totalFiniquito),
                ])}
                totales={['TOTAL', '', '', '', '', '', '', fmt(totalFiniq)]}
                vacio="Sin finiquitos en este período."
              />
            </div>
          )}

          {tabInner === 'rotacion' && (
            <div className="space-y-5">
              <p className="text-[14px] text-cuaderno-grafito ">Análisis de rotación — últimos {periodoMeses} meses</p>

              {/* Serie rotación */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <KPICard label="Rotación mes actual" valor={`${rotacionActual}%`}
                  color={rotacionActual > 5 ? 'text-cuaderno-roja' : rotacionActual > 2 ? 'text-cuaderno-margen' : 'text-cuaderno-verde'}
                  bg={rotacionActual > 5 ? 'bg-cuaderno-rosa/60' : rotacionActual > 2 ? 'bg-cuaderno-durazno/60' : 'bg-cuaderno-menta/60'}
                  sub="(ingresos+egresos)/2/dotación" />
                <KPICard label="Ingresos en período" valor={dataPorMes.reduce((s, m) => s + m.ingresos, 0)} color="text-cuaderno-verde" bg="bg-cuaderno-menta/60" />
                <KPICard label="Egresos en período" valor={dataPorMes.reduce((s, m) => s + m.egresos, 0)} color="text-cuaderno-roja" bg="bg-cuaderno-rosa/60" />
              </div>

              {/* Gráfica ingr/egr por mes */}
              <div className="bg-cuaderno-papel rounded-md p-4">
                <p className="text-[14px] text-cuaderno-grafito mb-4">Ingresos vs. Egresos por mes</p>
                {dataPorMes.map((m, i) => (
                  <div key={m.label} className="flex items-center gap-3 mb-2.5">
                    <span className="text-[14px] text-cuaderno-grafito w-24 text-right flex-shrink-0">{m.label}</span>
                    <div className="flex-1 flex gap-1 items-center">
                      {m.ingresos > 0 && (
                        <div className="bg-cuaderno-menta rounded-l-full h-5 flex items-center justify-end pr-1.5 transition-all"
                          style={{ width: `${Math.max(m.ingresos * 24, 8)}px`, minWidth: '8px' }}>
                          <span className="text-[13px] text-cuaderno-tinta ">{m.ingresos}</span>
                        </div>
                      )}
                      {m.egresos > 0 && (
                        <div className="bg-cuaderno-rosa rounded-r-full h-5 flex items-center justify-start pl-1.5 transition-all"
                          style={{ width: `${Math.max(m.egresos * 24, 8)}px`, minWidth: '8px' }}>
                          <span className="text-[13px] text-cuaderno-tinta ">{m.egresos}</span>
                        </div>
                      )}
                      {m.ingresos === 0 && m.egresos === 0 && (
                        <span className="text-[14px] text-cuaderno-columna ">Sin movimientos</span>
                      )}
                    </div>
                    <span className={`text-[14px] w-10 flex-shrink-0 ${rotacionSerie[i] > 5 ? 'text-cuaderno-roja' : rotacionSerie[i] > 2 ? 'text-cuaderno-margen' : 'text-cuaderno-verde'}`}>
                      {rotacionSerie[i]}%
                    </span>
                  </div>
                ))}
                <div className="flex gap-4 mt-3 text-[14px] text-cuaderno-grafito">
                  <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-cuaderno-menta inline-block" />Ingresos</span>
                  <span className="flex items-center gap-1.5"><span className="w-3 h-3 rounded-full bg-cuaderno-rosa inline-block" />Egresos</span>
                </div>
              </div>

              {/* Causales de finiquito */}
              {finiquitos.filter(f => idsTrab.has(f.trabajadorId)).length > 0 && (
                <div>
                  <p className="text-[14px] text-cuaderno-grafito mb-3">Causales de término</p>
                  <div className="space-y-2">
                    {Object.entries(
                      finiquitos.filter(f => idsTrab.has(f.trabajadorId)).reduce((acc, f) => {
                        const l = CAUSALES_TERMINO.find(c => c.codigo === f.causal)?.label || f.causal || 'Otra';
                        acc[l] = (acc[l] || 0) + 1; return acc;
                      }, {})
                    ).sort((a, b) => b[1] - a[1]).map(([causal, count]) => {
                      const total = finiquitos.filter(f => idsTrab.has(f.trabajadorId)).length;
                      return <BarraH key={causal} label={causal.length > 50 ? causal.slice(0, 50) + '…' : causal}
                        valor={count} max={total} fmt={v => `${v} (${Math.round(v / total * 100)}%)`} />;
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ════════════════════════════════════
              COSTO LABORAL
          ════════════════════════════════════ */}
          {tabInner === 'costos' && (
            <div className="space-y-5">
              <p className="text-[14px] text-cuaderno-grafito ">Distribución costo laboral — {mesActual.label || '—'}</p>

              {/* Por empresa */}
              <div>
                <p className="text-[14px] text-cuaderno-grafito mb-3">Por empresa</p>
                {costoEmpresa.length === 0
                  ? <p className="text-[16px] text-cuaderno-grafito text-center py-6">Sin datos de liquidaciones para este período</p>
                  : costoEmpresa.map(e => (
                    <BarraH key={e.empresa} label={e.empresa} sub={`${e.trabajadores} trab.`}
                      valor={e.costo} max={maxCosto} fmt={fmtK} />
                  ))}
              </div>

              {/* Por área */}
              <div>
                <p className="text-[14px] text-cuaderno-grafito mb-3">Sueldo promedio por área</p>
                {promedioArea.length === 0
                  ? <p className="text-[16px] text-cuaderno-grafito text-center py-6">Sin datos</p>
                  : promedioArea.map(a => (
                    <BarraH key={a.area} label={a.area} sub={`${a.count} trab.`}
                      valor={a.promedio} max={maxPromedio} fmt={fmt}
                      color={(COLORES_AREA[a.area] || COLOR_DEFAULT).bg} />
                  ))}
              </div>

              {/* Desglose costo empresa */}
              <div className="bg-cuaderno-papel rounded-md p-4">
                <p className="text-[14px] text-cuaderno-grafito mb-3">Composición costo total empleador</p>
                <div className="space-y-2">
                  {[
                    ['Masa imponible (sueldos)', mesActual.masaImponible || 0, '#1F2B45'],
                    ['Masa no imponible (beneficios)', mesActual.masaNoImp || 0, '#1F2B45'],
                    ['Cotizaciones empleador', (mesActual.costoEmp || 0) - (mesActual.masaImponible || 0), '#A3302A'],
                  ].map(([l, v, c]) => (
                    <div key={l} className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: c }} />
                        <span className="text-[16px] text-cuaderno-tinta">{l}</span>
                      </div>
                      <span className="text-[16px] text-cuaderno-tinta">{fmtK(v)}</span>
                    </div>
                  ))}
                  <div className="border-t border-cuaderno-renglon pt-2 flex items-center justify-between">
                    <span className="text-[16px] text-cuaderno-tinta">Total costo empresa</span>
                    <span className="text-[16px] text-cuaderno-tinta">{fmtK(mesActual.costoEmp || 0)}</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ════════════════════════════════════
              HEADCOUNT
          ════════════════════════════════════ */}
          {tabInner === 'headcount' && (
            <div className="space-y-5">
              <p className="text-[14px] text-cuaderno-grafito ">Evolución dotación — últimos {periodoMeses} meses</p>

              {/* Sparkline dotación */}
              <div className="bg-cuaderno-papel rounded-md p-4">
                <div className="flex items-end justify-between mb-2">
                  <div>
                    <p className="text-[28px] text-cuaderno-tinta">{totalActivos}</p>
                    <p className="text-[14px] text-cuaderno-grafito mt-0.5">Activos hoy</p>
                  </div>
                  <LineaMini data={dataPorMes.map(m => m.dotacion)} color="#1F2B45" height={50} />
                </div>
                <div className="grid grid-cols-3 gap-2 mt-3">
                  {dataPorMes.slice(-3).map(m => (
                    <div key={m.label} className="text-center">
                      <p className="text-[20px] text-cuaderno-tinta">{m.dotacion}</p>
                      <p className="text-[13px] text-cuaderno-grafito">{m.label}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Por área */}
              <div>
                <p className="text-[14px] text-cuaderno-grafito mb-3">Distribución por área</p>
                {AREAS.map(area => {
                  const count = trabFilt.filter(t => t.area === area && t.estado === 'activo').length;
                  const total = totalActivos || 1;
                  const color = COLORES_AREA[area] || COLOR_DEFAULT;
                  if (!count) return null;
                  return (
                    <div key={area} className="mb-3">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[16px] text-cuaderno-tinta">{area}</span>
                        <span className="text-[16px] " style={{ color: color.bg }}>{count} ({Math.round(count / total * 100)}%)</span>
                      </div>
                      <div className="h-2.5 bg-cuaderno-papel rounded-full overflow-hidden">
                        <div className="h-full rounded-full" style={{ width: `${(count / total) * 100}%`, background: color.bg }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Por empresa */}
              <div>
                <p className="text-[14px] text-cuaderno-grafito mb-3">Distribución por empresa</p>
                <div className="overflow-x-auto rounded-md border border-cuaderno-renglon">
                  <table className="w-full text-[16px]">
                    <thead>
                      <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                        {['Empresa', 'Activos', 'Inactivos', 'Finiquitados', '% del total'].map(h => (
                          <th key={h} className="px-3 py-2.5 text-left text-[13px] text-cuaderno-grafito ">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-cuaderno-renglon">
                      {EMPRESAS.map(emp => {
                        const travEmp = trabFilt.filter(t => t.empresa === emp);
                        if (!travEmp.length) return null;
                        const act = travEmp.filter(t => t.estado === 'activo').length;
                        const inac = travEmp.filter(t => t.estado === 'inactivo').length;
                        const fin = travEmp.filter(t => t.estado === 'finiquitado').length;
                        const pct = totalActivos ? Math.round((act / totalActivos) * 100) : 0;
                        return (
                          <tr key={emp} className="hover:bg-cuaderno-papel">
                            <td className="px-3 py-2.5 text-cuaderno-tinta">{emp}</td>
                            <td className="px-3 py-2.5 text-cuaderno-tinta">{act}</td>
                            <td className="px-3 py-2.5 text-cuaderno-grafito">{inac || '—'}</td>
                            <td className="px-3 py-2.5 text-cuaderno-roja">{fin || '—'}</td>
                            <td className="px-3 py-2.5">
                              <div className="flex items-center gap-2">
                                <div className="flex-1 h-1.5 bg-cuaderno-papel rounded-full overflow-hidden">
                                  <div className="h-full bg-cuaderno-tinta rounded-full" style={{ width: `${pct}%` }} />
                                </div>
                                <span className="text-[14px] text-cuaderno-grafito w-8">{pct}%</span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}

function ContabilidadSection({ initialTab = 'asientos' }) {
  const [selPrevired, setSelPrevired]       = useState(false);
  const [detallePrevired, setDetallePrevired] = useState(null);
  const { empresaId, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [liquidaciones, setLiquidaciones] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tabInner, setTabInner] = useState(initialTab);
  const [utm, setUtm] = useState(UTM_DEFAULT);
  const [utmInput, setUtmInput] = useState(String(UTM_DEFAULT));
  const [filtroMes, setFiltroMes] = useState(() => String(new Date().getMonth() + 1).padStart(2, '0'));
  const [filtroAnio, setFiltroAnio] = useState(() => String(new Date().getFullYear()));
  const [filtroEmpresa, setFiltroEmpresa] = useState('');
  const [validRuts, setValidRuts] = useState(null); // null=no validado
  const [validando, setValidando] = useState(false);
  // Contexto único del período e indicadores (UTM/UF) cargados de verdad.
  const ctx = useContextoPeriodo(empresaId);
  const ind = useIndicadoresPeriodo(empresaId, filtroMes, filtroAnio);

  const load = useCallback(async () => {
    if (!empresaId) return;
    setLoading(true);
    try {
      const [tSnap, cSnap, rSnap] = await Promise.all([
        getDocs(collection(db, 'empresas', empresaId, 'trabajadores')),
        getDocs(collection(db, 'empresas', empresaId, 'contratos')),
        getDocs(query(collection(db, 'empresas', empresaId, 'remuneraciones'), orderBy('createdAt', 'desc'))),
      ]);
      setTrabajadores(tSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLiquidaciones(rSnap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch (e) { console.error(e); }
    setLoading(false);
  }, [empresaId]);

  useEffect(() => { load(); }, [load]);

  // Liquidaciones del período seleccionado.
  //
  // `liquidacionesVigentes` deja fuera las que fueron reemplazadas por una
  // reliquidación. Esta pantalla alimenta Previred, los asientos contables y
  // el archivo de pago: si contara las dos, declararía dos veces las
  // cotizaciones del mismo mes y duplicaría el costo de la mano de obra.
  // Los borradores tampoco: nadie los ha revisado, no se pagan ni se declaran.
  const delPeriodoTodas = liquidacionesVigentes(liquidaciones).filter(l =>
    l.mes === filtroMes &&
    l.anio === filtroAnio &&
    (!filtroEmpresa || trabajadores.find(t => t.id === l.trabajadorId)?.empresa === filtroEmpresa)
  );
  const borradoresExcluidos = delPeriodoTodas.filter(esBorrador).length;
  const liqPeriodo = delPeriodoTodas.filter(l => !esBorrador(l));

  // Enriquecer con trabajador, contrato y el cálculo YA resuelto con el
  // contexto del período. Asientos, Previred y archivo de pago usan este
  // mismo `calc`: un solo número por liquidación en todo el sistema.
  const liqEnriquecidas = liqPeriodo.map(liq => {
    const trabajador = trabajadores.find(t => t.id === liq.trabajadorId);
    const contrato = contratos.find(c => c.id === liq.contratoId) || contratos.find(c => c.trabajadorId === liq.trabajadorId && c.estado === 'vigente');
    const extras = extrasDelPeriodo(ctx, liq.trabajadorId, liq.mes, liq.anio, { trabajador, contrato });
    return { liq, trabajador, contrato, extras, calc: contrato ? liquidacionDe(trabajador, contrato, liq, extras) : null };
  }).filter(x => x.contrato);

  // Calcular totales del período
  const totalesPeriodo = liqEnriquecidas.reduce((acc, { calc: c }) => {
    const iut = c.iut;
    acc.masaImponible += c.imponible;
    acc.masaNoImp += c.noImponible;
    acc.totalAfp += c.afpM;
    acc.totalSalud += c.salM;
    acc.totalSis += c.sisM;
    acc.totalCesTrab += c.cesM;
    acc.totalCesEmp += c.cesEmpM || 0;
    acc.totalIUT += iut;
    // Costo empresa completo: imponible + no imponibles (sin asignación
    // familiar, que se recupera) + SIS, AFC, mutual y aportes de la reforma.
    acc.costoEmp += c.costoEmpresa || 0;
    acc.totalReforma += (c.ciEmpM || 0) + (c.cevEmpM || 0) + (c.crpEmpM || 0);
    acc.totalMutual += c.mutualM || 0;
    acc.totalCotiz += c.totalDescuentos + iut;
    acc.liquido += Math.max(0, c.liquidoFinal);
    return acc;
  }, { masaImponible: 0, masaNoImp: 0, totalAfp: 0, totalSalud: 0, totalSis: 0, totalCesTrab: 0, totalCesEmp: 0, totalIUT: 0, costoEmp: 0, totalCotiz: 0, liquido: 0, totalReforma: 0, totalMutual: 0 });

  const periodo = `${MESES[parseInt(filtroMes) - 1]} ${filtroAnio}`;
  const asientos = liqEnriquecidas.length > 0 ? generarAsientos(liqEnriquecidas, periodo, utm) : [];
  const totalDebe = asientos.filter(a => a.lado === 'D').reduce((s, a) => s + a.monto, 0);
  const totalHaber = asientos.filter(a => a.lado === 'H').reduce((s, a) => s + a.monto, 0);
  const cuadrado = Math.abs(totalDebe - totalHaber) < 10;
  const fmt = n => `$${Math.round(n || 0).toLocaleString('es-CL')}`;
  const fmtK = n => n >= 1000000 ? `$${(n / 1000000).toFixed(1)}M` : n >= 1000 ? `$${Math.round(n / 1000)}K` : fmt(n);

  // Validar RUTs
  const validarRuts = () => {
    setValidando(true);
    const resultados = liqEnriquecidas.map(({ trabajador, liq }) => {
      const v = validarRutPrevired(trabajador?.rut || '');
      return { nombre: `${trabajador?.nombre || '?'} ${trabajador?.apellidoPaterno || ''}`, rut: trabajador?.rut || '—', ...v };
    });
    setValidRuts(resultados);
    setValidando(false);
  };

  const INNER_TABS = [
    { id: 'asientos', label: 'Asientos contables' },
    { id: 'previred', label: 'Previred avanzado' },
    { id: 'pago', label: 'Archivo de pago' },
    { id: 'plan', label: 'Plan de cuentas' },
  ];

  if (loading) return (
    <div className="flex items-center justify-center py-32">
      <div className="w-10 h-10 rounded-full animate-spin" style={{ border: "2px solid rgba(31,43,69,0.15)", borderTopColor: "#1F2B45" }} />
    </div>
  );

  return (
    <div className="space-y-5">

      {/* ── Barra de configuración global ── */}
      <div className="bg-cuaderno-hoja rounded-md border border-cuaderno-renglon px-5 py-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[110px]">
            <p className="text-[13px] text-cuaderno-grafito mb-1">Mes</p>
            <select className={inp} value={filtroMes} onChange={e => { setFiltroMes(e.target.value); setValidRuts(null); }}>
              {MESES.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
            </select>
          </div>
          <div className="min-w-[90px]">
            <p className="text-[13px] text-cuaderno-grafito mb-1">Año</p>
            <select className={inp} value={filtroAnio} onChange={e => { setFiltroAnio(e.target.value); setValidRuts(null); }}>
              {[2023, 2024, 2025, 2026].map(y => <option key={y}>{y}</option>)}
            </select>
          </div>
          <div className="min-w-[150px]">
            <p className="text-[13px] text-cuaderno-grafito mb-1">Empresa</p>
            <select className={inp} value={filtroEmpresa} onChange={e => setFiltroEmpresa(e.target.value)}>
              <option value="">Todas</option>
              {EMPRESAS.map(e => <option key={e}>{e}</option>)}
            </select>
          </div>
          <div className="min-w-[200px]">
            <p className="text-[13px] text-cuaderno-grafito mb-1">UTM del período</p>
            {/* Ya no se ingresa a mano: cada liquidación usa la UTM de SU período
                (o la congelada al aprobarla). Un input manual hacía que el pago y
                los asientos retuvieran un impuesto distinto al del PDF. */}
            <div className={`px-3 py-2.5 rounded-md text-[16px] border ${ind.utmCargada ? 'bg-cuaderno-menta/60 border-cuaderno-columna text-cuaderno-verde' : 'bg-cuaderno-rosa/60 border-cuaderno-columna text-cuaderno-roja'}`}>
              ${paramsDe({ mes: filtroMes, anio: filtroAnio }).utm.toLocaleString('es-CL')}
              <span className="text-[13px] ml-2">{ind.cargando ? 'cargando…' : ind.utmCargada ? 'cargada' : 'respaldo — no declarar'}</span>
            </div>
            {borradoresExcluidos > 0 && (
              <p className="text-[13px] text-cuaderno-margen mt-1">{borradoresExcluidos} borrador(es) sin aprobar quedan fuera</p>
            )}
          </div>

          {/* Stats rápidas del período */}
          <div className="ml-auto flex items-center gap-3">
            <div className="text-right">
              <p className="text-[13px] text-cuaderno-grafito ">{liqEnriquecidas.length} liquidaciones · {periodo}</p>
              <p className="text-[16px] text-cuaderno-tinta">{fmtK(totalesPeriodo.costoEmp)} costo empresa</p>
            </div>
            <div className={`w-8 h-8 rounded-md flex items-center justify-center text-[16px] ${cuadrado && liqEnriquecidas.length > 0 ? 'bg-cuaderno-menta text-cuaderno-verde' : 'bg-cuaderno-papel text-cuaderno-grafito'}`}>
              {liqEnriquecidas.length > 0 ? (cuadrado ? '✓' : '!') : '—'}
            </div>
          </div>
        </div>
      </div>

      {/* ── KPIs del período ── */}
      {liqEnriquecidas.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
          {[
            ['Masa imp.', fmtK(totalesPeriodo.masaImponible), 'text-cuaderno-tinta', 'bg-cuaderno-papel'],
            ['AFP', fmt(totalesPeriodo.totalAfp), 'text-cuaderno-roja', 'bg-cuaderno-rosa/60'],
            ['Salud', fmt(totalesPeriodo.totalSalud), 'text-cuaderno-roja', 'bg-cuaderno-rosa/60'],
            ['Cesantía', fmt(totalesPeriodo.totalCesTrab + totalesPeriodo.totalCesEmp), 'text-cuaderno-margen', 'bg-cuaderno-durazno/60'],
            ['IUT 2ª Cat.', fmt(totalesPeriodo.totalIUT), 'text-cuaderno-tinta', 'bg-cuaderno-papel'],
            ['Líquido', fmtK(totalesPeriodo.liquido), 'text-cuaderno-verde', 'bg-cuaderno-menta/60'],
          ].map(([l, v, c, bg]) => (
            <div key={l} className={`${bg} rounded-md px-3 py-3 border border-cuaderno-renglon`}>
              <p className="text-[13px] text-cuaderno-grafito ">{l}</p>
              <p className={`text-[18px] ${c} mt-0.5`}>{v}</p>
            </div>
          ))}
        </div>
      )}

      {/* ── Sub-tabs ── */}
      <div className="rounded-md overflow-hidden" style={{ background: "#F5F8EF", border: "1px solid rgba(31,43,69,0.06)", boxShadow: "none" }}>
        <div className="flex border-b border-cuaderno-renglon overflow-x-auto">
          {INNER_TABS.map(t => (
            <button key={t.id} onClick={() => setTabInner(t.id)}
              className={`flex-shrink-0 px-5 py-3.5 text-[16px] transition-colors border-b-2 -mb-px whitespace-nowrap ${tabInner === t.id
                  ? 'border-cuaderno-tinta text-cuaderno-tinta bg-cuaderno-papel'
                  : 'border-transparent text-cuaderno-grafito hover:text-cuaderno-tinta hover:bg-cuaderno-papel/80'
                }`}>{t.label}</button>
          ))}
        </div>

        <div className="p-5">

          {/* ════════════════════════════════════
              ASIENTOS CONTABLES
          ════════════════════════════════════ */}
          {tabInner === 'asientos' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[14px] text-cuaderno-grafito ">Comprobante nómina — {periodo}</p>
                  {liqEnriquecidas.length > 0 && (
                    <p className={`text-[14px] mt-0.5 ${cuadrado ? 'text-cuaderno-verde' : 'text-cuaderno-roja'}`}>
                      {cuadrado ? `✓ Asiento cuadrado · Debe = Haber = ${fmt(totalDebe)}` : `Desbalance: Debe ${fmt(totalDebe)} ≠ Haber ${fmt(totalHaber)}`}
                    </p>
                  )}
                </div>
                {liqEnriquecidas.length > 0 && (
                  <button onClick={() => generarPDFAsientos(asientos, periodo, filtroEmpresa || 'Todas las empresas', totalesPeriodo)}
                    className="flex items-center gap-1.5 px-4 py-2 bg-cuaderno-tinta text-cuaderno-hoja text-[16px] rounded-md hover:opacity-90 ">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>
                    PDF libro diario
                  </button>
                )}
              </div>

              {liqEnriquecidas.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-cuaderno-grafito bg-cuaderno-papel rounded-md">
                  <span className="text-[32px] mb-3"></span>
                  <p className="">Sin liquidaciones para {periodo}</p>
                  <p className="text-[14px] mt-1">Registra liquidaciones en la pestaña Remuneraciones</p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-md border border-cuaderno-renglon">
                  <table className="w-full text-[16px]">
                    <thead>
                      <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                        {['Tipo', 'Cuenta', 'Glosa', 'Monto', 'Debe', 'Haber'].map(h => (
                          <th key={h} className="px-4 py-3 text-left text-[13px] text-cuaderno-grafito ">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-cuaderno-renglon">
                      {asientos.map((a, i) => (
                        <tr key={i} className={`hover:bg-cuaderno-papel transition-colors ${i > 0 && asientos[i - 1].lado !== a.lado ? 'border-t-2 border-cuaderno-renglon' : ''}`}>
                          <td className="px-4 py-2.5">
                            <span className={`text-[14px] px-2 py-0.5 rounded-full ${a.lado === 'D' ? 'bg-cuaderno-papel text-cuaderno-tinta' : 'bg-cuaderno-papel text-cuaderno-tinta'}`}>
                              {a.lado === 'D' ? 'DEBE' : 'HABER'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-cuaderno-tinta text-[14px]">{a.cuenta}</td>
                          <td className="px-4 py-2.5 text-cuaderno-tinta">{a.glosa}</td>
                          <td className="px-4 py-2.5 text-cuaderno-tinta"><Cifra valor={a.monto} escala="pesos" color="heredar" vacio="0" /></td>
                          <td className="px-4 py-2.5 text-cuaderno-tinta">{a.lado === 'D' ? fmt(a.monto) : '—'}</td>
                          <td className="px-4 py-2.5 text-cuaderno-tinta">{a.lado === 'H' ? fmt(a.monto) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                        <td colSpan={4} className="px-4 py-2.5 text-right text-[14px] text-cuaderno-tinta">TOTALES</td>
                        <td className="px-4 py-2.5 text-cuaderno-tinta"><Cifra valor={totalDebe} escala="pesos" color="heredar" vacio="0" /></td>
                        <td className="px-4 py-2.5 text-cuaderno-tinta"><Cifra valor={totalHaber} escala="pesos" color="heredar" vacio="0" /></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ════════════════════════════════════
              PREVIRED AVANZADO
          ════════════════════════════════════ */}
          {tabInner === 'previred' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <p className="text-[14px] text-cuaderno-grafito ">Previred — {periodo}</p>
                  <p className="text-[14px] text-cuaderno-grafito mt-0.5">{liqEnriquecidas.length} trabajadores · Validación de RUTs incluida</p>
                </div>
                <div className="flex gap-2">
                  <button onClick={validarRuts} disabled={validando || liqEnriquecidas.length === 0}
                    className="flex items-center gap-1.5 px-4 py-2 bg-cuaderno-hoja hover:bg-cuaderno-durazno text-cuaderno-margen text-[16px] rounded-md transition-colors disabled:opacity-40">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    {validando ? 'Validando...' : 'Validar RUTs'}
                  </button>
                  <button onClick={() => generarPreviredAvanzado(liqEnriquecidas, periodo)} disabled={liqEnriquecidas.length === 0}
                    className="flex items-center gap-1.5 px-4 py-2 bg-cuaderno-tinta text-cuaderno-hoja text-[16px] rounded-md hover:opacity-90 disabled:opacity-40">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                    Descargar Previred
                  </button>
                </div>
              </div>

              {/* Resultados validación */}
              {validRuts && (
                <div className="space-y-2">
                  <div className="flex gap-3 mb-3">
                    <span className="text-[14px] text-cuaderno-verde px-2 resaltado resaltado-menta">
                      ✓ {validRuts.filter(r => r.ok).length} RUTs válidos
                    </span>
                    {validRuts.filter(r => !r.ok).length > 0 && (
                      <span className="text-[14px] text-cuaderno-roja px-2 resaltado resaltado-rosa">
                        ✗ {validRuts.filter(r => !r.ok).length} con error
                      </span>
                    )}
                  </div>
                  <div className="overflow-x-auto rounded-md border border-cuaderno-renglon">
                    <table className="w-full text-[16px]">
                      <thead>
                        <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                          {['Trabajador', 'RUT', 'Estado', 'Detalle'].map(h => (
                            <th key={h} className="px-3 py-2.5 text-left text-[13px] text-cuaderno-grafito ">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-cuaderno-renglon">
                        {validRuts.map((r, i) => (
                          <tr key={i} className={`hover:bg-cuaderno-papel ${!r.ok ? 'bg-cuaderno-rosa/60' : ''}`}>
                            <td className="px-3 py-2 text-cuaderno-tinta">{r.nombre}</td>
                            <td className="px-3 py-2 text-cuaderno-tinta">{r.rut}</td>
                            <td className="px-3 py-2">
                              <span className={`text-[13px] px-2 py-0.5 rounded-full ${r.ok ? 'bg-cuaderno-menta text-cuaderno-verde' : 'bg-cuaderno-rosa text-cuaderno-roja'}`}>
                                {r.ok ? '✓ Válido' : '✗ Error'}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-[14px] text-cuaderno-grafito">{r.ok ? 'Módulo 11 OK' : r.error}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Preview columnas Previred */}
              {liqEnriquecidas.length > 0 && (
                <div>
                  <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
                    <p className="text-[14px] text-cuaderno-grafito ">Preview nómina Previred</p>
                    {/* La tabla muestra ocho de sesenta. Para revisar a alguien
                        puntual antes de declarar había que descargar el archivo
                        y buscarlo ahí; ahora se abre su línea completa. */}
                    <button onClick={() => setSelPrevired(true)}
                      className="px-3 py-1.5 rounded-md text-[14px] bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta transition-colors">
                      Buscar trabajador ({liqEnriquecidas.length})
                    </button>
                  </div>
                  <div className="overflow-x-auto rounded-md border border-cuaderno-renglon">
                    <table className="w-full text-[14px] min-w-[900px]">
                      <thead>
                        <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                          {['RUT', 'Nombre', 'AFP', 'Cot. AFP', 'Salud', 'Cot. Salud', 'SIS', 'Ces. Trab', 'Ces. Emp', 'Renta Imp.', 'Tipo'].map(h => (
                            <th key={h} className="px-3 py-2.5 text-[13px] text-cuaderno-grafito text-left">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-cuaderno-renglon">
                        {liqEnriquecidas.slice(0, 8).map(({ trabajador, contrato, liq, calc }, i) => {
                          const c = calc || liquidacionDe(trabajador, contrato, liq);
                          return (
                            <tr key={i} className="hover:bg-cuaderno-papel">
                              <td className="px-3 py-2 text-cuaderno-tinta">{trabajador?.rut || '—'}</td>
                              <td className="px-3 py-2 text-cuaderno-tinta max-w-[120px] truncate">{trabajador?.apellidoPaterno} {trabajador?.nombre}</td>
                              <td className="px-3 py-2 text-cuaderno-grafito">{trabajador?.afp || '—'}</td>
                              <td className="px-3 py-2 text-cuaderno-roja "><Cifra valor={c.afpM} escala="pesos" color="heredar" vacio="0" /></td>
                              <td className="px-3 py-2 text-cuaderno-grafito">{trabajador?.prevision || 'Fonasa'}</td>
                              <td className="px-3 py-2 text-cuaderno-roja "><Cifra valor={c.salM} escala="pesos" color="heredar" vacio="0" /></td>
                              <td className="px-3 py-2 text-cuaderno-margen"><Cifra valor={c.sisM} escala="pesos" color="heredar" vacio="0" /></td>
                              <td className="px-3 py-2 text-cuaderno-roja"><Cifra valor={c.cesM} escala="pesos" color="heredar" vacio="0" /></td>
                              <td className="px-3 py-2 text-cuaderno-roja"><Cifra valor={c.cesEmpM || 0} escala="pesos" color="heredar" vacio="0" /></td>
                              <td className="px-3 py-2 text-cuaderno-tinta"><Cifra valor={c.imponible} escala="pesos" color="heredar" vacio="0" /></td>
                              <td className="px-3 py-2">
                                <span className="text-[13px] bg-cuaderno-papel text-cuaderno-tinta px-1.5 py-0.5 rounded">{(contrato?.tipoContrato || '').toLowerCase().includes('plazo') ? 'PF' : 'IND'}</span>
                              </td>
                            </tr>
                          );
                        })}
                        {liqEnriquecidas.length > 8 && (
                          <tr><td colSpan={11} className="px-3 py-2 text-center text-[14px] text-cuaderno-grafito">... y {liqEnriquecidas.length - 8} más en el archivo descargado</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  <SelectorTrabajadorModal
                    isOpen={selPrevired} onClose={() => setSelPrevired(false)}
                    trabajadores={liqEnriquecidas.map(x => x.trabajador).filter(Boolean)}
                    titulo="Línea Previred del trabajador"
                    subtitulo={`${MESES[parseInt(filtroMes) - 1] || filtroMes} ${filtroAnio}`}
                    onSelect={setDetallePrevired}
                    meta={t => <span className="text-[13px] text-cuaderno-grafito">{t.afp || 'sin AFP'}</span>} />

                  {detallePrevired && (() => {
                    const fila = liqEnriquecidas.find(x => x.trabajador?.id === detallePrevired.id);
                    if (!fila) return null;
                    const c = fila.calc || liquidacionDe(fila.trabajador, fila.contrato, fila.liq);
                    const filas = [
                      ['RUT', fila.trabajador?.rut || '—'],
                      ['AFP', fila.trabajador?.afp || '—'],
                      ['Cotización AFP', fmt(c.afpM)],
                      ['Salud', fila.trabajador?.prevision || 'Fonasa'],
                      ['Cotización salud', fmt(c.salM)],
                      ['SIS (empleador)', fmt(c.sisM)],
                      ['Cesantía trabajador', fmt(c.cesM)],
                      ['Cesantía empleador', fmt(c.cesEmpM || 0)],
                      ['Mutual Ley 16.744', fmt(c.mutualM || 0)],
                      ['Renta imponible', fmt(c.imponible)],
                      ['Días trabajados', c.diasTrab ?? 30],
                      ['Días de licencia', c.diasLicencia || 0],
                    ];
                    return (
                      <Modal isOpen onClose={() => setDetallePrevired(null)}
                        title={`${detallePrevired.nombre} ${detallePrevired.apellidoPaterno}`}
                        subtitle={`Previred · ${MESES[parseInt(filtroMes) - 1] || filtroMes} ${filtroAnio}`}
                        maxWidth="max-w-lg">
                        <div className="rounded-md border border-cuaderno-renglon divide-y divide-cuaderno-renglon">
                          {filas.map(([k, v]) => (
                            <div key={k} className="flex items-center justify-between px-4 py-2.5">
                              <span className="text-[14px] text-cuaderno-grafito">{k}</span>
                              <span className="text-[16px] text-cuaderno-tinta">{v}</span>
                            </div>
                          ))}
                        </div>
                      </Modal>
                    );
                  })()}
                </div>
              )}
            </div>
          )}

          {/* ════════════════════════════════════
              ARCHIVO DE PAGO
          ════════════════════════════════════ */}
          {tabInner === 'pago' && (
            <ArchivoPagoPanel
              liqEnriquecidas={liqEnriquecidas}
              trabajadores={trabajadores}
              mes={filtroMes}
              anio={filtroAnio}
              utm={undefined}
              onSaved={load}
            />
          )}

          {/* ════════════════════════════════════
              PLAN DE CUENTAS
          ════════════════════════════════════ */}
          {tabInner === 'plan' && (
            <div className="space-y-4">
              <div>
                <p className="text-[14px] text-cuaderno-grafito ">Plan de cuentas contables</p>
                <p className="text-[16px] text-cuaderno-tinta mt-2 leading-relaxed">
                  Las cuentas contables de las remuneraciones ya no se editan aquí. Se configuran una sola vez en
                  {' '}<strong>Contabilidad → Libro Diario → Importar → Centralizar remuneraciones (RRHH)</strong>, que
                  arma cada mes el asiento de centralización con las mismas liquidaciones y el mismo motor del Libro de
                  Remuneraciones Electrónico, y guarda a qué cuenta del plan contable va cada concepto (gasto de
                  remuneraciones, leyes sociales, AFP, salud, AFC, mutual, impuesto único, líquido por pagar…).
                </p>
                <p className="text-[14px] text-cuaderno-grafito mt-2">
                  El editor que había antes no guardaba los cambios y no lo usaba ningún informe. La pestaña
                  {' '}"Asientos contables" sigue mostrando el resumen del período para revisión.
                </p>
              </div>
              <button
                onClick={() => {
                  try {
                    localStorage.setItem('selectedApp', 'contabilidad');
                    sessionStorage.setItem('contabilidad:vista', 'diario');
                  } catch { /* almacenamiento bloqueado: se abre en la vista por defecto */ }
                  window.location.assign('/contabilidad');
                }}
                className="px-4 py-2 text-[16px] rounded-md bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja transition-colors">
                Ir a Contabilidad → Libro Diario
              </button>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
function PreviredAvanzadoSection() { return <ContabilidadSection initialTab="previred" />; }
function ArchivoPagoSection() { return <ContabilidadSection initialTab="pago" />; }

export { AnexosSection, ImpuestosSection, Organigrama, BandasSection, CentrosCostoSection, OrganizacionSection, ReportesSection, ContabilidadSection, PreviredAvanzadoSection, ArchivoPagoSection };