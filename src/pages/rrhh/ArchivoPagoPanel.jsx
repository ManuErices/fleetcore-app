/**
 * ArchivoPagoPanel.jsx — src/pages/rrhh/ArchivoPagoPanel.jsx
 * ─────────────────────────────────────────────────────────────────────────────
 * Nómina de transferencias en formato Pagos Masivos del Banco de Chile.
 *
 * Reemplaza al CSV genérico que ningún portal aceptaba. Además, generar la
 * nómina ahora ES el acto de pago: deja el registro en `nominas_pago` y marca
 * lo pagado. Antes el estado 'pagado' se leía en la tabla pero no lo escribía
 * nadie, así que la misma gente reaparecía en cada archivo.
 */

import { useState, useMemo, useEffect } from 'react';
import { db } from '../../lib/firebase';
import { useEmpresa } from '../../lib/useEmpresa';
import { collection, onSnapshot } from 'firebase/firestore';
import { MESES, codigoBanco, codigoTipoCuenta } from './shared';
import { liquidacionDe, calcularIUT, calcularRentaTributable } from './calculo';
import { useAnticipos } from './anticipos';
import { useContextoPeriodo, liquidacionDelPeriodo, esBorrador } from './periodo';
import { Cifra } from '../finanzas/cuaderno';
import {
  prepararNomina, descargarNominaBancoChile, registrarNomina, nombreDeNomina,
} from './nominaBanco';

const fmt = n => `$${Math.round(n || 0).toLocaleString('es-CL')}`;

export default function ArchivoPagoPanel({ liqEnriquecidas = [], trabajadores = [], mes, anio, utm, onSaved }) {
  const { empresaId } = useEmpresa();
  const { anticipos } = useAnticipos(empresaId);
  // Contexto completo del período: anticipos, licencias Y ausencias. Antes
  // faltaban las ausencias, así que se transfería el día que el PDF descontaba.
  const ctx = useContextoPeriodo(empresaId);

  const [tipo, setTipo]         = useState('sueldo');   // 'sueldo' | 'anticipo'
  const [generando, setGen]     = useState(false);
  const [resultado, setResult]  = useState(null);
  const [historial, setHist]    = useState([]);

  const periodo = `${MESES[parseInt(mes) - 1] || mes} ${anio}`;

  // Historial de nóminas ya emitidas
  useEffect(() => {
    if (!empresaId) return;
    return onSnapshot(collection(db, 'empresas', empresaId, 'nominas_pago'), snap => {
      setHist(
        snap.docs.map(d => ({ id: d.id, ...d.data() }))
          .filter(n => n.mes === mes && n.anio === anio)
          .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')))
      );
    }, () => {});
  }, [empresaId, mes, anio]);

  // ── Pagos candidatos según el tipo elegido ──
  const pagos = useMemo(() => {
    if (tipo === 'anticipo') {
      return (anticipos || [])
        .filter(a => a.mes === mes && a.anio === anio && a.estado === 'pendiente')
        .map(a => {
          const t = trabajadores.find(x => x.id === a.trabajadorId);
          return {
            key: a.id, anticipoId: a.id, trabajador: t,
            monto: a.monto,
            glosa: a.glosa || `ANTICIPO ${periodo}`,
            descripcion: `Anticipo ${periodo}`,
          };
        })
        .filter(p => p.trabajador);
    }

    // Sueldos: solo lo que no se ha pagado y ya fue aprobado. Un borrador de
    // "Generar Nómina" no lo ha revisado nadie: antes entraba igual al archivo.
    return liqEnriquecidas
      .filter(({ liq }) => liq.estado !== 'pagado' && !esBorrador(liq))
      .map(({ trabajador, contrato, liq, calc }) => {
        // Mismo cálculo que la tabla y el PDF (contexto completo, IUT del motor).
        const c = calc || liquidacionDelPeriodo(trabajador, contrato, liq, ctx);
        return {
          key: liq.id, liquidacionId: liq.id, trabajador,
          monto: Math.max(0, c.liquidoFinal),
          glosa: `REMUNERACION ${periodo}`,
          descripcion: `Liquidacion ${periodo}`,
        };
      });
  }, [tipo, liqEnriquecidas, anticipos, ctx, trabajadores, mes, anio, periodo]);

  const { lineas, errores, total } = useMemo(() => prepararNomina(pagos), [pagos]);

  // Índice para mostrar el monto junto a cada persona sin recalcular
  const montoPorTrabajador = useMemo(() => {
    const m = {};
    pagos.forEach(p => { m[p.trabajador?.id] = (m[p.trabajador?.id] || 0) + p.monto; });
    return m;
  }, [pagos]);

  const generar = async () => {
    if (!lineas.length || !empresaId) return;
    setGen(true); setResult(null);
    try {
      // El registro va primero: si falla, no se descarga nada. Un archivo en
      // el disco del usuario sin su contraparte en Firestore sería plata
      // transferida que el sistema no sabe que salió.
      await registrarNomina(empresaId, {
        tipo, mes, anio, lineas, total,
        glosa: nombreDeNomina(tipo, mes, anio),
        marcarLiq: tipo === 'sueldo'
          ? pagos.filter(p => lineas.some(l => l.trabajadorId === p.trabajador?.id))
              .map(p => ({ id: p.liquidacionId, montoPagado: p.monto }))
          : [],
        marcarAnt: tipo === 'anticipo'
          ? pagos.filter(p => lineas.some(l => l.trabajadorId === p.trabajador?.id))
              .map(p => p.anticipoId)
          : [],
      });
      descargarNominaBancoChile(lineas, nombreDeNomina(tipo, mes, anio));
      setResult({ ok: true, cantidad: lineas.length, total });
      onSaved?.();
    } catch (e) {
      setResult({ ok: false, msg: e.message });
    }
    setGen(false);
  };

  return (
    <div className="space-y-4">

      {/* ── Cabecera ── */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <p className="text-[14px] text-cuaderno-grafito ">
            Nómina de transferencias — {periodo}
          </p>
          <p className="text-[14px] text-cuaderno-grafito mt-0.5">
            Formato Pagos Masivos del Banco de Chile (XLSX)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-md overflow-hidden border border-cuaderno-renglon">
            {[['sueldo', 'Sueldos'], ['anticipo', 'Anticipos']].map(([id, label]) => (
              <button key={id} onClick={() => { setTipo(id); setResult(null); }}
                className={`px-4 py-2 text-[14px] transition-colors ${
                  tipo === id ? 'bg-cuaderno-tinta text-cuaderno-hoja' : 'bg-cuaderno-hoja text-cuaderno-grafito hover:bg-cuaderno-papel'}`}>
                {label}
              </button>
            ))}
          </div>
          <button onClick={generar} disabled={!lineas.length || generando}
            className="flex items-center gap-1.5 px-4 py-2 bg-cuaderno-tinta text-cuaderno-hoja text-[16px] rounded-md hover:opacity-90 disabled:opacity-40">
            {generando
              ? <><span className="w-3.5 h-3.5 rounded-full border-2 border-cuaderno-columna border-t-cuaderno-columna animate-spin inline-block" /> Generando…</>
              : <>Generar nómina ({lineas.length})</>}
          </button>
        </div>
      </div>

      {/* ── Resultado ── */}
      {resultado && (
        <div className={`rounded-md px-4 py-3 border ${resultado.ok
          ? 'bg-cuaderno-menta/60 border-cuaderno-columna' : 'bg-cuaderno-rosa/60 border-cuaderno-columna'}`}>
          {resultado.ok ? (
            <p className="text-[14px] text-cuaderno-verde">
              Nómina emitida: {resultado.cantidad} {resultado.cantidad === 1 ? 'pago' : 'pagos'} por <Cifra valor={resultado.total} escala="pesos" color="heredar" vacio="0" />.
              Quedaron marcados como pagados y registrados en el historial.
            </p>
          ) : (
            <p className="text-[14px] text-cuaderno-roja">No se pudo emitir: {resultado.msg}</p>
          )}
        </div>
      )}

      {/* ── Advertencia: descargar es pagar ── */}
      {lineas.length > 0 && (
        <div className="bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-4 py-3">
          <p className="text-[14px] text-cuaderno-tinta leading-snug">
            <strong>Generar la nómina marca estos {lineas.length} pagos como pagados</strong> y los deja
            registrados en el historial. Dejan de aparecer en la próxima nómina del período. Si
            necesitas corregir algo, hazlo antes de generar.
          </p>
        </div>
      )}

      {/* ── Errores de datos bancarios ── */}
      {errores.length > 0 && (
        <div className="bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-4 py-3">
          <p className="text-[14px] text-cuaderno-margen mb-1.5">
            {errores.length} {errores.length === 1 ? 'persona queda' : 'personas quedan'} fuera del archivo
          </p>
          <p className="text-[14px] text-cuaderno-margen mb-2 leading-snug">
            El portal rechaza el archivo completo si un registro viene incompleto, así que estas
            líneas no se incluyen. Completa los datos en la ficha del trabajador y vuelve a generar.
          </p>
          <div className="space-y-1">
            {errores.map((e, i) => (
              <div key={i} className="flex items-center gap-2 text-[14px]">
                <span className=" text-cuaderno-margen min-w-[160px]">{e.nombre || '—'}</span>
                <span className="text-cuaderno-margen">falta: {e.faltan.join(', ')}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Tabla ── */}
      {pagos.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-cuaderno-grafito bg-cuaderno-papel rounded-md">
          <span className="text-[32px] mb-3"></span>
          <p className="">
            {tipo === 'anticipo'
              ? `Sin anticipos por pagar en ${periodo}`
              : `Sin liquidaciones pendientes de pago en ${periodo}`}
          </p>
          <p className="text-[14px] mt-1">
            {tipo === 'anticipo'
              ? 'Los anticipos se registran en la pestaña Anticipos.'
              : 'Todas las liquidaciones del período ya fueron pagadas.'}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border border-cuaderno-renglon">
          <table className="w-full text-[16px]">
            <thead>
              <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                {['Trabajador', 'RUT', 'Banco', 'Tipo', 'N° Cuenta', 'Monto', ''].map(h => (
                  <th key={h} className="px-3 py-2.5 text-[13px] text-cuaderno-grafito text-left">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cuaderno-renglon">
              {pagos.map(p => {
                const t   = p.trabajador;
                const cod = codigoBanco(t?.banco);
                const tc  = codigoTipoCuenta(t?.tipoCuenta);
                const ok  = cod && tc && t?.nroCuenta && t?.rut;
                return (
                  <tr key={p.key} className={`hover:bg-cuaderno-papel ${!ok ? 'bg-cuaderno-durazno/60' : ''}`}>
                    <td className="px-3 py-2.5 text-cuaderno-tinta">
                      {t?.nombre} {t?.apellidoPaterno}
                    </td>
                    <td className="px-3 py-2.5 text-cuaderno-grafito text-[14px]">{t?.rut || '—'}</td>
                    <td className="px-3 py-2.5 text-cuaderno-grafito text-[14px]">
                      {cod
                        ? <span className="">{cod}</span>
                        : <span className="text-cuaderno-margen ">Sin banco</span>}
                    </td>
                    <td className="px-3 py-2.5 text-cuaderno-grafito text-[14px]">
                      {tc || <span className="text-cuaderno-margen ">—</span>}
                    </td>
                    <td className="px-3 py-2.5 text-cuaderno-grafito text-[14px]">{t?.nroCuenta || '—'}</td>
                    <td className="px-3 py-2.5 text-cuaderno-verde"><Cifra valor={p.monto} escala="pesos" color="heredar" vacio="0" /></td>
                    <td className="px-3 py-2.5">
                      {!ok && <span className="text-[13px] px-2 text-cuaderno-margen resaltado resaltado-durazno">Sin datos</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                <td colSpan={5} className="px-3 py-2.5 text-right text-[14px] text-cuaderno-tinta">
                  TOTAL A TRANSFERIR ({lineas.length} de {pagos.length})
                </td>
                <td className="px-3 py-2.5 text-cuaderno-verde"><Cifra valor={total} escala="pesos" color="heredar" vacio="0" /></td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {/* ── Historial del período ── */}
      <div>
        <p className="text-[14px] text-cuaderno-grafito mb-2">
          Nóminas emitidas en {periodo}
        </p>
        {historial.length === 0 ? (
          <p className="text-[14px] text-cuaderno-grafito py-3">Todavía no se ha emitido ninguna nómina este período.</p>
        ) : (
          <div className="rounded-md border border-cuaderno-renglon divide-y divide-cuaderno-renglon">
            {historial.map(n => (
              <div key={n.id} className="flex items-center gap-3 px-3 py-2.5 text-[14px]">
                <span className={`text-[13px] px-2 py-0.5 rounded-full ${
                  n.tipo === 'anticipo' ? 'bg-cuaderno-papel text-cuaderno-tinta' : 'bg-cuaderno-papel text-cuaderno-tinta'}`}>
                  {n.tipo === 'anticipo' ? 'Anticipos' : 'Sueldos'}
                </span>
                <span className="text-cuaderno-grafito ">
                  {String(n.fecha || '').slice(0, 10)} {String(n.fecha || '').slice(11, 16)}
                </span>
                <span className="flex-1 text-cuaderno-grafito">
                  {n.cantidad} {n.cantidad === 1 ? 'pago' : 'pagos'}
                </span>
                <span className=" text-cuaderno-tinta"><Cifra valor={n.total} escala="pesos" color="heredar" vacio="0" /></span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
