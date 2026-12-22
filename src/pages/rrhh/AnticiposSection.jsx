/**
 * AnticiposSection.jsx — src/pages/rrhh/AnticiposSection.jsx
 * ─────────────────────────────────────────────────────────────────────────────
 * Registro de anticipos de remuneración del período.
 *
 * Un trabajador puede tener varios en un mismo mes (quincenas, adelantos
 * puntuales). Cada uno se paga con su propia nómina y la liquidación del mes
 * los descuenta todos automáticamente: nadie tiene que volver a escribir el
 * monto a mano.
 *
 * Los anticipos NO llevan cotizaciones ni impuesto — son un adelanto contra la
 * remuneración que se devengará, no una remuneración en sí.
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import { db } from '../../lib/firebase';
import { useEmpresa } from '../../lib/useEmpresa';
import { collection, getDocs } from 'firebase/firestore';
import { inp, MESES } from './shared';
import {
  useAnticipos, crearAnticipo, actualizarAnticipo, eliminarAnticipo, ESTADOS_ANTICIPO,
  quincenasPendientes, generarQuincenasDelMes,
} from './anticipos';
import { hoyISO } from '../../lib/fechas';

import { Cifra } from '../finanzas/cuaderno';
const fmt = n => `$${Math.round(n || 0).toLocaleString('es-CL')}`;
const soloNum = v => String(v ?? '').replace(/[^\d]/g, '');
const formatCLP = v => { const n = soloNum(v); return n ? Number(n).toLocaleString('es-CL') : ''; };

export default function AnticiposSection() {
  const { empresaId } = useEmpresa();
  const { anticipos, loading } = useAnticipos(empresaId);

  const [trabajadores, setTrabajadores] = useState([]);
  const [mes,  setMes]  = useState(String(new Date().getMonth() + 1).padStart(2, '0'));
  const [anio, setAnio] = useState(String(new Date().getFullYear()));
  const [busqueda, setBusqueda] = useState('');

  // Formulario de alta
  const [trabajadorId, setTrabajadorId] = useState('');
  const [monto, setMonto]   = useState('');
  const [glosa, setGlosa]   = useState('');
  const [fecha, setFecha]   = useState(() => hoyISO());
  const [guardando, setGuardando] = useState(false);
  const [error, setError]   = useState(null);
  const [confirmar, setConfirmar] = useState(null);
  const [generando, setGenerando] = useState(false);
  const [aviso, setAviso] = useState(null);

  const load = useCallback(async () => {
    if (!empresaId) return;
    const snap = await getDocs(collection(db, 'empresas', empresaId, 'trabajadores'));
    setTrabajadores(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }, [empresaId]);
  useEffect(() => { load(); }, [load]);

  const activos = useMemo(
    () => trabajadores.filter(t => t.estado === 'activo')
      .sort((a, b) => (a.apellidoPaterno || '').localeCompare(b.apellidoPaterno || '')),
    [trabajadores]
  );

  const delPeriodo = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return anticipos
      .filter(a => a.mes === mes && a.anio === anio)
      .map(a => ({ ...a, _t: trabajadores.find(t => t.id === a.trabajadorId) }))
      .filter(a => {
        if (!q) return true;
        const t = a._t;
        return `${t?.nombre} ${t?.apellidoPaterno} ${t?.rut}`.toLowerCase().includes(q);
      })
      .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
  }, [anticipos, trabajadores, mes, anio, busqueda]);

  // Quincenas pactadas en la ficha que todavía no existen como anticipo del mes.
  // El monto de la ficha es una plantilla: sin un documento no tiene fecha, no
  // se puede pagar y no entra a ninguna nómina.
  const pendientes = useMemo(
    () => quincenasPendientes(trabajadores, anticipos, mes, anio),
    [trabajadores, anticipos, mes, anio]);

  const totalPendiente = useMemo(
    () => pendientes.reduce((s, p) => s + p.monto, 0), [pendientes]);

  const generar = async () => {
    setError(null); setAviso(null); setGenerando(true);
    try {
      const r = await generarQuincenasDelMes(empresaId, trabajadores, anticipos, mes, anio);
      setAviso(r.fallidos
        ? `Se generaron ${r.creados} de ${r.total}. ${r.fallidos} fallaron.`
        : `${r.creados} ${r.creados === 1 ? 'anticipo generado' : 'anticipos generados'}.`);
    } catch (e) { setError(e.message); }
    setGenerando(false);
  };

  const totales = useMemo(() => ({
    pendiente: delPeriodo.filter(a => a.estado === 'pendiente').reduce((s, a) => s + (a.monto || 0), 0),
    pagado:    delPeriodo.filter(a => a.estado === 'pagado').reduce((s, a) => s + (a.monto || 0), 0),
    personas:  new Set(delPeriodo.filter(a => a.estado !== 'anulado').map(a => a.trabajadorId)).size,
  }), [delPeriodo]);

  const agregar = async () => {
    setError(null);
    if (!trabajadorId || !soloNum(monto)) { setError('Selecciona el trabajador e ingresa un monto.'); return; }
    setGuardando(true);
    try {
      await crearAnticipo(empresaId, { trabajadorId, mes, anio, monto: soloNum(monto), glosa, fecha });
      setTrabajadorId(''); setMonto(''); setGlosa('');
    } catch (e) { setError(e.message); }
    setGuardando(false);
  };

  const quitar = async (a) => {
    try { await eliminarAnticipo(empresaId, a); } catch (e) { setError(e.message); }
    setConfirmar(null);
  };

  const restaurar = async (a) => {
    try { await actualizarAnticipo(empresaId, a.id, { estado: 'pendiente' }); }
    catch (e) { setError(e.message); }
  };

  return (
    <div className="space-y-5">

      {/* ── Filtros de período ── */}
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <p className="text-[13px] text-cuaderno-grafito mb-1">Mes</p>
          <select className={inp} value={mes} onChange={e => setMes(e.target.value)}>
            {MESES.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
          </select>
        </div>
        <div>
          <p className="text-[13px] text-cuaderno-grafito mb-1">Año</p>
          <select className={inp} value={anio} onChange={e => setAnio(e.target.value)}>
            {[2024, 2025, 2026, 2027].map(y => <option key={y}>{y}</option>)}
          </select>
        </div>
        <div className="flex-1 min-w-[200px]">
          <p className="text-[13px] text-cuaderno-grafito mb-1">Buscar</p>
          <input className={inp} placeholder="Nombre o RUT…" value={busqueda}
            onChange={e => setBusqueda(e.target.value)} />
        </div>
      </div>

      {/* ── KPIs ── */}
      <div className="grid grid-cols-3 gap-3">
        {[
          ['Por pagar', fmt(totales.pendiente), 'text-cuaderno-margen', 'bg-cuaderno-durazno/60'],
          ['Pagado', fmt(totales.pagado), 'text-cuaderno-verde', 'bg-cuaderno-menta/60'],
          ['Personas', totales.personas, 'text-cuaderno-tinta', 'bg-cuaderno-papel'],
        ].map(([l, v, c, bg]) => (
          <div key={l} className={`${bg} rounded-md px-3 py-3 border border-cuaderno-renglon`}>
            <p className="text-[13px] text-cuaderno-grafito ">{l}</p>
            <p className={`text-[18px] ${c} mt-0.5`}>{v}</p>
          </div>
        ))}
      </div>

      {/* ── Quincenas pactadas por generar ── */}
      {pendientes.length > 0 && (
        <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja p-4">
          <p className="text-[14px] text-cuaderno-tinta">
            {pendientes.length} {pendientes.length === 1 ? 'persona tiene' : 'personas tienen'} quincena
            pactada sin generar en {MESES[parseInt(mes) - 1]} {anio}
          </p>
          <p className="text-[14px] text-cuaderno-tinta mt-1 mb-3 leading-snug">
            El monto de la ficha del trabajador es el acuerdo, no el anticipo. Hasta que no se genera
            el documento no tiene fecha, no se puede pagar en una nómina ni se descuenta en la
            liquidación. Total a generar: <strong><Cifra valor={totalPendiente} escala="pesos" color="heredar" vacio="0" /></strong>.
          </p>
          <div className="flex flex-wrap gap-1.5 mb-3">
            {pendientes.slice(0, 8).map(p => (
              <span key={p.trabajadorId}
                className="text-[13px] px-2 py-1 rounded-md bg-cuaderno-hoja text-cuaderno-tinta border border-cuaderno-columna">
                {p.trabajador.apellidoPaterno} {p.trabajador.nombre} · <Cifra valor={p.monto} escala="pesos" color="heredar" vacio="0" />
              </span>
            ))}
            {pendientes.length > 8 && (
              <span className="text-[13px] px-2 py-1 text-cuaderno-tinta">
                y {pendientes.length - 8} más
              </span>
            )}
          </div>
          <button onClick={generar} disabled={generando}
            className="px-4 py-2 rounded-md text-[14px] bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja disabled:opacity-40">
            {generando ? 'Generando…' : `Generar las ${pendientes.length} quincenas del mes`}
          </button>
        </div>
      )}

      {aviso && (
        <div className="rounded-md bg-cuaderno-hoja border border-cuaderno-columna px-4 py-3">
          <p className="text-[14px] text-cuaderno-verde">{aviso}</p>
        </div>
      )}

      {/* ── Alta ── */}
      <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja p-4 space-y-3">
        <p className="text-[13px] text-cuaderno-tinta ">
          Nuevo anticipo — {MESES[parseInt(mes) - 1]} {anio}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-[2fr_1fr_1fr_1.5fr_auto] gap-2">
          <select className={inp} value={trabajadorId} onChange={e => setTrabajadorId(e.target.value)}>
            <option value="">Trabajador…</option>
            {activos.map(t => (
              <option key={t.id} value={t.id}>{t.apellidoPaterno} {t.nombre}</option>
            ))}
          </select>
          <input className={inp} placeholder="Monto" value={formatCLP(monto)}
            onChange={e => setMonto(soloNum(e.target.value))} />
          <input type="date" className={inp} value={fecha} onChange={e => setFecha(e.target.value)} />
          <input className={inp} placeholder="Glosa — ej: 1ª quincena" maxLength={30}
            value={glosa} onChange={e => setGlosa(e.target.value)} />
          <button onClick={agregar} disabled={guardando}
            className="px-4 py-2.5 rounded-md text-[16px] bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja disabled:opacity-40 whitespace-nowrap transition-colors">
            Agregar
          </button>
        </div>
        {error && <p className="text-[14px] text-cuaderno-roja">{error}</p>}
        <p className="text-[14px] text-cuaderno-grafito leading-snug">
          Se descuenta automáticamente en la liquidación del período, sin cotizaciones ni impuesto.
          Una persona puede tener varios anticipos en el mismo mes. El pago se emite desde
          Archivo de Pago, pestaña Anticipos.
        </p>
      </div>

      {/* ── Listado ── */}
      {loading ? (
        <p className="text-[14px] text-cuaderno-grafito py-6 text-center">Cargando…</p>
      ) : delPeriodo.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-cuaderno-grafito bg-cuaderno-papel rounded-md">
          <span className="text-[32px] mb-3"></span>
          <p className="">Sin anticipos en {MESES[parseInt(mes) - 1]} {anio}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-cuaderno-renglon">
          <table className="w-full text-[16px]">
            <thead>
              <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                {['Trabajador', 'RUT', 'Fecha', 'Glosa', 'Monto', 'Estado', ''].map(h => (
                  <th key={h} className="px-3 py-2.5 text-[13px] text-cuaderno-grafito text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cuaderno-renglon">
              {delPeriodo.map(a => {
                const est = ESTADOS_ANTICIPO[a.estado] || ESTADOS_ANTICIPO.pendiente;
                return (
                  <tr key={a.id} className={`hover:bg-cuaderno-papel ${a.estado === 'anulado' ? 'opacity-50' : ''}`}>
                    <td className="px-3 py-2.5 text-cuaderno-tinta">
                      {a._t?.nombre} {a._t?.apellidoPaterno}
                    </td>
                    <td className="px-3 py-2.5 text-cuaderno-grafito text-[14px]">{a._t?.rut || '—'}</td>
                    <td className="px-3 py-2.5 text-cuaderno-grafito text-[14px]">{a.fecha || '—'}</td>
                    <td className="px-3 py-2.5 text-cuaderno-grafito text-[14px]">{a.glosa || '—'}</td>
                    <td className="px-3 py-2.5 text-cuaderno-tinta"><Cifra valor={a.monto} escala="pesos" color="heredar" vacio="0" /></td>
                    <td className="px-3 py-2.5">
                      <span className={`text-[13px] px-2 py-0.5 rounded-full ${est.bg} ${est.color}`}>
                        {est.label}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      {a.estado === 'anulado' ? (
                        <button onClick={() => restaurar(a)}
                          className="text-[14px] text-cuaderno-tinta hover:text-cuaderno-tinta px-2">
                          Restaurar
                        </button>
                      ) : (
                        <button onClick={() => setConfirmar(a)}
                          className="text-[14px] text-cuaderno-grafito hover:text-cuaderno-roja px-2">
                          {a.estado === 'pagado' ? 'Anular' : 'Eliminar'}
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

      {/* ── Confirmación ── */}
      {confirmar && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={() => setConfirmar(null)} />
          <div className="relative bg-cuaderno-hoja rounded-md p-6 max-w-sm w-full">
            <h3 className="text-[18px] text-cuaderno-tinta">
              {confirmar.estado === 'pagado' ? '¿Anular este anticipo?' : '¿Eliminar este anticipo?'}
            </h3>
            <p className="text-[14px] text-cuaderno-grafito mt-2 leading-snug">
              {confirmar.estado === 'pagado'
                ? 'Ya fue pagado en una nómina, así que no se borra: queda anulado y deja de descontarse en la liquidación del período. El registro del pago se conserva.'
                : 'Todavía no se ha pagado, así que se elimina por completo.'}
            </p>
            <div className="flex gap-2 mt-4">
              <button onClick={() => quitar(confirmar)}
                className="flex-1 px-4 py-2.5 rounded-md text-[16px] bg-cuaderno-roja hover:bg-cuaderno-roja text-cuaderno-hoja">
                {confirmar.estado === 'pagado' ? 'Anular' : 'Eliminar'}
              </button>
              <button onClick={() => setConfirmar(null)}
                className="flex-1 px-4 py-2.5 rounded-md text-[16px] bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta">
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
