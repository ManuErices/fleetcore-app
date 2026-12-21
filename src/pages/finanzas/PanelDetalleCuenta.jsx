import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { textoTransferencia, hrefTelefono } from "../../lib/proveedores";
import SelectorProveedor from "./SelectorProveedor";
import { cargarSubcontratos, epsDeTercero } from "../../lib/subcontratosEP";
import { cargarCobrosRental, cargarPagosRRHH } from "../../lib/finanzas/referenciasDatos";
import { cobrosDeCuenta, tipoCuentaRRHH, resumirSueldos, sumarMeses } from "../../lib/finanzas/referencias";
import { mesActualISO } from "../../lib/fechas";
import ModalProveedor from "./ModalProveedor";
import { desgloseDe } from "../../lib/finanzas/facturasCelda.js";
import {
  Cifra, Titulo, Resaltado, LineaGuia, Boton, VistoBueno,
  IconoCerrar, IconoCopiar, IconoExterno, casoOracion, casoTitulo,
} from "./cuaderno";

/*
 * Panel lateral con el detalle de una cuenta de egreso del flujo de caja:
 * cómo se paga, a quién contactar y qué montos tiene en las semanas
 * visibles. Los datos de pago y contacto viven en el maestro de
 * proveedores; la cuenta solo guarda `proveedorId`.
 *
 * Se ve como una tarjeta índice: papel claro, doble línea roja bajo el
 * título y renglones azules.
 *
 * Capas: este panel va en z-[65], sobre el modo ampliado del flujo (z-[60])
 * y bajo ModalCuenta (z-[70]) y ModalProveedor (z-[80]). Mientras alguno de
 * esos modales está abierto, el panel ignora Escape para no cerrarse por
 * debajo.
 *
 * Props:
 *  - empresaId
 *  - cuenta, proveedor (ficha resuelta o null), proveedores (lista del maestro)
 *  - weekColumns, payments, paymentsPaid, paymentNotas
 *  - paymentFacturas: desglose en facturas por celda (se lista por separado)
 *  - bloqueado: true si hay un modal del flujo abierto encima
 *  - onClose(), onEditarCuenta(cuenta)
 *  - onVincularProveedor(cuentaId, proveedorId): async, lanza si falla
 *  - obraId: obra elegida en el selector ("todos" o null = todas)
 *
 * También abre cuentas de INGRESOS: ahí no hay proveedor que mostrar, solo los
 * montos y, como referencia, los estados de pago de Rental de ese cliente.
 * En cuentas de sueldos/Previred/impuesto único se muestra lo que dice RRHH.
 * Ninguna referencia escribe en el flujo: se sigue anotando a mano.
 */
const MESES_RRHH = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const nombreMesRRHH = (mes) => `${MESES_RRHH[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`;
const fechaCortaRef = (iso) => iso ? iso.split("-").reverse().join("/") : "sin fecha";

const MEDIO_ETIQUETA = {
  transferencia: "por transferencia",
  web: "por portal web",
  automatico: "cargo automático",
};

async function copiarTexto(texto) {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    // Respaldo para navegadores sin Clipboard API o contextos no seguros
    const ta = document.createElement("textarea");
    ta.value = texto;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  }
}

// ─── Piezas ───────────────────────────────────────────────────────────────────
function Seccion({ titulo, extra, children }) {
  return (
    <section className="px-6 py-4 border-t border-cuaderno-azul first:border-t-0">
      <div className="flex items-center justify-between gap-3 mb-1">
        <Titulo as="h3" tamano="sm">{titulo}</Titulo>
        {extra}
      </div>
      {children}
    </section>
  );
}

function BotonCopiar({ id, texto, copiado, onCopiar, etiqueta }) {
  const hecho = copiado === id;
  return (
    <button type="button" onClick={() => onCopiar(id, texto)}
      aria-label={hecho ? "Copiado" : `Copiar ${etiqueta}`} title={hecho ? "Copiado" : "Copiar"}
      className={`w-11 h-11 rounded-md flex items-center justify-center flex-shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-cuaderno-tinta/40 ${
        hecho ? "text-cuaderno-verde" : "text-cuaderno-grafito hover:text-cuaderno-tinta hover:bg-cuaderno-hoja"}`}>
      {hecho ? <VistoBueno tamano={16} titulo="Copiado" /> : <IconoCopiar />}
    </button>
  );
}

// Renglón etiqueta / valor, con enlace opcional y botón de copiar
function Fila({ etiqueta, valor, href, copiable = true, id, copiado, onCopiar }) {
  if (!valor) return null;
  return (
    <div className="grid grid-cols-[7.5rem_1fr_2.75rem] items-center min-h-[44px] border-b border-cuaderno-azul">
      <dt className="text-[15px] text-cuaderno-grafito">{etiqueta}</dt>
      <dd className="m-0 min-w-0 text-[17px] truncate">
        {href
          ? <a href={href} className="text-cuaderno-tinta underline decoration-cuaderno-azul underline-offset-4 hover:decoration-cuaderno-tinta">{valor}</a>
          : valor}
      </dd>
      {copiable ? <BotonCopiar id={id} texto={valor} copiado={copiado} onCopiar={onCopiar} etiqueta={etiqueta.toLowerCase()} /> : <span />}
    </div>
  );
}

function Pendiente({ children, accion, onAccion }) {
  return (
    <p className="m-0 text-[16px] text-cuaderno-grafito">
      {children}{" "}
      <Boton variante="texto" className="min-h-0 text-[16px]" onClick={onAccion}>{accion}</Boton>
    </p>
  );
}

// ─── Panel ────────────────────────────────────────────────────────────────────
export default function PanelDetalleCuenta({
  empresaId, cuenta, proveedor, proveedores,
  weekColumns, payments, paymentsPaid, paymentNotas, paymentFacturas = {},
  bloqueado = false, onClose, onEditarCuenta, onVincularProveedor, obraId = null,
}) {
  const esIngreso = cuenta.categoria === "INGRESOS";
  const [visible, setVisible] = useState(false);
  const [editandoFicha, setEditandoFicha] = useState(false);
  const [cambiando, setCambiando] = useState(false);
  const [vinculando, setVinculando] = useState(false);
  const [errorVincular, setErrorVincular] = useState(null);
  const [copiado, setCopiado] = useState(null);
  const timerCopiado = useRef(null);
  const botonCerrar = useRef(null);

  // Estados de pago del subcontratista en Oficina Técnica (solo referencia)
  const [eps, setEps] = useState(null);
  useEffect(() => {
    if (!empresaId || !proveedor) { setEps(null); return; }
    let vivo = true;
    cargarSubcontratos(empresaId)
      .then(filas => { if (vivo) setEps(epsDeTercero(filas, proveedor)); })
      .catch(() => { if (vivo) setEps(null); });
    return () => { vivo = false; };
  }, [empresaId, proveedor?.id]);

  // Cobros de Rental del cliente de esta cuenta de ingreso (solo referencia)
  const [cobros, setCobros] = useState(null);
  useEffect(() => {
    setCobros(null);
    if (!empresaId || !esIngreso) return;
    let vivo = true;
    cargarCobrosRental(empresaId)
      .then(lista => { if (vivo) setCobros(cobrosDeCuenta(lista, cuenta)); })
      .catch(() => { if (vivo) setCobros(null); });
    return () => { vivo = false; };
  }, [empresaId, esIngreso, cuenta.id, cuenta.nombre, cuenta.cliente, cuenta.detalle]);

  // Sueldos / Previred / impuesto único según RRHH, mes en curso y siguiente (solo referencia)
  const tipoRRHH = tipoCuentaRRHH(cuenta);
  const [rrhh, setRrhh] = useState(null);
  useEffect(() => {
    setRrhh(null);
    if (!empresaId || !tipoRRHH) return;
    let vivo = true;
    const actual = mesActualISO();
    // Se carga también el mes anterior: su Previred e impuesto se pagan en el
    // mes en curso, y sirve para estimar si el mes aún no tiene liquidaciones.
    const meses = [sumarMeses(actual, -1), actual, sumarMeses(actual, 1)];
    const obra = obraId && obraId !== "todos" ? obraId : null;
    cargarPagosRRHH(empresaId, meses)
      .then(d => { if (vivo) setRrhh(resumirSueldos(d.filas, d.nominas, meses, { projectId: obra })); })
      .catch(() => { if (vivo) setRrhh(null); });
    return () => { vivo = false; };
  }, [empresaId, tipoRRHH, obraId]);

  // Entrada: montar fuera de pantalla y deslizar en el siguiente frame
  useEffect(() => {
    const raf = requestAnimationFrame(() => setVisible(true));
    botonCerrar.current?.focus({ preventScroll: true });
    return () => { cancelAnimationFrame(raf); clearTimeout(timerCopiado.current); };
  }, []);

  const cerrar = useCallback(() => {
    setVisible(false);
    setTimeout(onClose, 200);
  }, [onClose]);

  useEffect(() => {
    const fn = e => { if (e.key === "Escape" && !bloqueado && !editandoFicha) cerrar(); };
    document.addEventListener("keydown", fn);
    return () => document.removeEventListener("keydown", fn);
  }, [cerrar, bloqueado, editandoFicha]);

  // Al cambiar de cuenta con el panel abierto, volver al estado base
  useEffect(() => { setCambiando(false); setErrorVincular(null); }, [cuenta.id]);

  const onCopiar = useCallback(async (id, texto) => {
    const ok = await copiarTexto(texto);
    if (!ok) return;
    setCopiado(id);
    clearTimeout(timerCopiado.current);
    timerCopiado.current = setTimeout(() => setCopiado(null), 1800);
  }, []);

  async function vincular(proveedorId) {
    setVinculando(true);
    setErrorVincular(null);
    try {
      await onVincularProveedor(cuenta.id, proveedorId);
      setCambiando(false);
    } catch (e) {
      console.error("Error vinculando proveedor:", e);
      setErrorVincular("No se pudo guardar el cambio. Revisa tu conexión e intenta de nuevo.");
    }
    setVinculando(false);
  }

  // ── Montos de la cuenta en las semanas visibles ───────────────────────────
  const semanas = useMemo(() => weekColumns
    .map(w => {
      const key = `${cuenta.id}-${w.key}`;
      const monto = payments[key] || 0;
      return { ...w, monto, pagado: !!paymentsPaid[key], nota: paymentNotas[key] || "", facturas: desgloseDe(monto, paymentFacturas[key]) };
    })
    .filter(w => w.monto !== 0),
  [weekColumns, payments, paymentsPaid, paymentNotas, paymentFacturas, cuenta.id]);

  const totalFlujo = semanas.reduce((s, w) => s + w.monto, 0);
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const proximo = semanas.find(w => !w.pagado && w.endDate >= hoy);

  const p = proveedor;
  const t = p?.transferencia || {};
  const subtitulo = [casoOracion(cuenta.subcategoria), cuenta.detalle && cuenta.detalle.toLowerCase()].filter(Boolean).join(", ");
  const tieneContacto = p && (p.contacto?.email || p.contacto?.telefono || p.ejecutivo?.nombre || p.ejecutivo?.email || p.ejecutivo?.telefono);

  return (
    <div className="cuaderno fixed inset-0 z-[65]" role="presentation">
      {/* Fondo */}
      <div onClick={cerrar}
        className={`absolute inset-0 bg-cuaderno-tinta/25 backdrop-blur-[2px] transition-opacity duration-200 motion-reduce:transition-none ${visible ? "opacity-100" : "opacity-0"}`} />

      {/* Tarjeta */}
      <aside role="dialog" aria-modal="true" aria-labelledby="panel-cuenta-titulo"
        className={`absolute top-0 right-0 h-full w-full sm:w-[460px] bg-cuaderno-tarjeta border-l border-cuaderno-columna/70 flex flex-col transition-transform duration-200 ease-out motion-reduce:transition-none shadow-[-20px_0_40px_-20px_rgb(var(--cuaderno-tinta)/0.35)] ${visible ? "translate-x-0" : "translate-x-full"}`}>

        {/* Encabezado */}
        <header className="px-6 pt-5 pb-3 border-b-[3px] border-double border-cuaderno-margen flex-shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              {subtitulo && <p className="m-0 text-[15px] text-cuaderno-grafito truncate">{subtitulo}</p>}
              <Titulo as="h2" tamano="lg" id="panel-cuenta-titulo" className="break-words">{casoTitulo(cuenta.nombre)}</Titulo>
            </div>
            <Boton ref={botonCerrar} variante="icono" onClick={cerrar} aria-label="Cerrar detalle"><IconoCerrar /></Boton>
          </div>
        </header>

        {/* Resumen */}
        <div className="px-6 py-3 border-b border-cuaderno-azul flex-shrink-0">
          <LineaGuia etiqueta={esIngreso ? "Próximo cobro" : "Próximo pago"} className="text-[18px]">
            {proximo ? <Cifra valor={proximo.monto} escala="pesos" /> : <span className="text-cuaderno-grafito">sin pendientes</span>}
          </LineaGuia>
          {proximo && <p className="m-0 -mt-1.5 text-right text-[14px] text-cuaderno-grafito">{proximo.label}, del {proximo.dateRange}</p>}
          <LineaGuia etiqueta="Total en el flujo" className="text-[18px]">
            <Cifra valor={totalFlujo} escala="pesos" vacio="$0" raya="doble" />
          </LineaGuia>
        </div>

        {/* Cuerpo */}
        <div className="flex-1 overflow-y-auto">

          {/* Proveedor (las cuentas de ingreso no tienen) */}
          {!esIngreso && <Seccion titulo="Proveedor"
            extra={p && !cambiando && (
              <div className="flex items-center gap-4">
                <Boton variante="texto" className="text-[16px] text-cuaderno-grafito" onClick={() => setCambiando(true)}>Cambiar</Boton>
                <Boton variante="texto" className="text-[16px]" onClick={() => setEditandoFicha(true)}>Editar ficha</Boton>
              </div>
            )}>
            {p && !cambiando ? (
              <div className="pb-1">
                <p className="m-0 text-[19px]">{p.razonSocial}</p>
                <p className="m-0 text-[15px] text-cuaderno-grafito">{p.rut ? `RUT ${p.rut}` : "Sin RUT"}</p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {!p && (
                  <p className="m-0 text-[16px] text-cuaderno-grafito leading-snug">
                    Vincula un proveedor para tener a mano cómo pagarle y a quién contactar.
                  </p>
                )}
                <div className={vinculando ? "opacity-60 pointer-events-none" : ""}>
                  <SelectorProveedor empresaId={empresaId} proveedores={proveedores}
                    value={cambiando ? (cuenta.proveedorId || "") : ""}
                    onChange={id => vincular(id || "")}
                    nombreSugerido={casoTitulo(cuenta.nombre)}
                    autoFocus={cambiando} />
                </div>
                {cambiando && (
                  <Boton variante="texto" className="text-[16px] text-cuaderno-grafito" onClick={() => setCambiando(false)}>Cancelar</Boton>
                )}
              </div>
            )}
            {errorVincular && <p className="m-0 mt-2 text-[15px] text-cuaderno-roja">{errorVincular}</p>}
          </Seccion>}

          {/* Cómo pagar */}
          {p && !esIngreso && (
            <Seccion titulo="Cómo pagar"
              extra={p.medioPago && <Resaltado color="lavanda" className="text-[16px]">{MEDIO_ETIQUETA[p.medioPago]}</Resaltado>}>
              {p.medioPago === "transferencia" && (
                <>
                  <dl className="m-0">
                    <Fila etiqueta="Titular"        valor={t.titular || p.razonSocial} id="titular" copiado={copiado} onCopiar={onCopiar} />
                    <Fila etiqueta="RUT"            valor={t.rutTitular || p.rut} id="rut" copiado={copiado} onCopiar={onCopiar} />
                    <Fila etiqueta="Banco"          valor={t.banco} copiable={false} />
                    <Fila etiqueta="Tipo de cuenta" valor={t.tipoCuenta} copiable={false} />
                    <Fila etiqueta="N° de cuenta"   valor={t.numeroCuenta} id="numero" copiado={copiado} onCopiar={onCopiar} />
                    <Fila etiqueta="Comprobante a"  valor={t.emailComprobante} href={`mailto:${t.emailComprobante}`} id="emailComp" copiado={copiado} onCopiar={onCopiar} />
                  </dl>
                  <Boton variante={copiado === "todo" ? "secundario" : "primario"} className="w-full mt-4"
                    onClick={() => onCopiar("todo", textoTransferencia(p))}>
                    {copiado === "todo" ? <><VistoBueno tamano={16} titulo="" /> Datos copiados</> : <><IconoCopiar /> Copiar datos de transferencia</>}
                  </Boton>
                  <Boton variante="texto" className="w-full mt-1 text-[15px] text-cuaderno-grafito" onClick={() => setEditandoFicha(true)}>
                    ¿Cambió la cuenta? Editar datos de transferencia
                  </Boton>
                </>
              )}

              {p.medioPago === "web" && (
                <>
                  <dl className="m-0">
                    <Fila etiqueta="Portal" valor={(() => { try { return new URL(p.web?.url).hostname; } catch { return p.web?.url; } })()} copiable={false} />
                    <Fila etiqueta="N° de cliente" valor={p.web?.numeroCliente} id="cliente" copiado={copiado} onCopiar={onCopiar} />
                  </dl>
                  {p.web?.url && (
                    <a href={p.web.url} target="_blank" rel="noopener noreferrer"
                      className="mt-4 w-full min-h-[46px] rounded-md bg-cuaderno-tinta text-cuaderno-hoja text-[18px] flex items-center justify-center gap-2 hover:bg-cuaderno-tinta/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-cuaderno-tinta/40 focus-visible:ring-offset-2">
                      Ir a pagar <IconoExterno />
                    </a>
                  )}
                </>
              )}

              {p.medioPago === "automatico" && (
                <div className="py-1">
                  <p className="m-0 text-[17px]">Se carga en {p.automatico?.cargoEn}.</p>
                  <p className="m-0 text-[15px] text-cuaderno-grafito">No hay que pagarlo a mano. Revisa que el cargo aparezca en la cartola.</p>
                </div>
              )}

              {!p.medioPago && (
                <Pendiente accion="Agregar medio de pago" onAccion={() => setEditandoFicha(true)}>La ficha no tiene un medio de pago.</Pendiente>
              )}
            </Seccion>
          )}

          {/* Contacto */}
          {p && !esIngreso && (
            <Seccion titulo="Contacto">
              {tieneContacto ? (
                <div className="space-y-3">
                  {(p.contacto?.email || p.contacto?.telefono) && (
                    <dl className="m-0">
                      <Fila etiqueta="Correo"   valor={p.contacto?.email} href={`mailto:${p.contacto?.email}`} id="cEmail" copiado={copiado} onCopiar={onCopiar} />
                      <Fila etiqueta="Teléfono" valor={p.contacto?.telefono} href={hrefTelefono(p.contacto?.telefono)} id="cTel" copiado={copiado} onCopiar={onCopiar} />
                    </dl>
                  )}
                  {(p.ejecutivo?.nombre || p.ejecutivo?.email || p.ejecutivo?.telefono) && (
                    <div>
                      <p className="m-0 text-[16px] underline decoration-cuaderno-azul underline-offset-[5px]">Ejecutivo de cuenta</p>
                      <dl className="m-0">
                        <Fila etiqueta="Nombre"   valor={p.ejecutivo?.nombre} copiable={false} />
                        <Fila etiqueta="Correo"   valor={p.ejecutivo?.email} href={`mailto:${p.ejecutivo?.email}`} id="eEmail" copiado={copiado} onCopiar={onCopiar} />
                        <Fila etiqueta="Teléfono" valor={p.ejecutivo?.telefono} href={hrefTelefono(p.ejecutivo?.telefono)} id="eTel" copiado={copiado} onCopiar={onCopiar} />
                      </dl>
                    </div>
                  )}
                </div>
              ) : (
                <Pendiente accion="Agregar contacto" onAccion={() => setEditandoFicha(true)}>Sin datos de contacto.</Pendiente>
              )}
            </Seccion>
          )}

          {/* Pagos en el flujo */}
          <Seccion titulo={esIngreso ? "Montos en el flujo" : "Pagos en el flujo"}>
            {semanas.length ? (
              <ul className="m-0 p-0 list-none">
                {semanas.map(w => (
                  <li key={w.key} className={`grid grid-cols-[5.5rem_1fr_auto] items-center gap-2 min-h-[50px] border-b border-cuaderno-azul ${w.isCurrentWeek ? "bg-cuaderno-durazno/40 -mx-2 px-2" : ""}`}>
                    <div className="leading-tight">
                      <div className="text-[17px]">{w.label}</div>
                      <div className="text-[13px] text-cuaderno-grafito">{w.isCurrentWeek ? "esta semana" : w.dateRange}</div>
                    </div>
                    <div className="min-w-0">
                      {w.pagado && <Resaltado color="menta" className="text-[15px]">pagado</Resaltado>}
                      {w.nota && <p className="m-0 text-[14px] text-cuaderno-grafito leading-snug">* {w.nota}</p>}
                      {w.facturas?.length > 1 && (
                        <ul className="m-0 p-0 list-none text-[14px] text-cuaderno-grafito leading-snug">
                          {w.facturas.map((f, i) => (
                            <li key={i} className="flex justify-between gap-2">
                              <span className="truncate">{f.documento || `Factura ${i + 1}`}</span>
                              <Cifra valor={esIngreso ? f.monto : -f.monto} escala="pesos" color="grafito" />
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <span className="inline-flex items-center gap-1 text-[17px]">
                      <Cifra valor={w.monto} escala="pesos" color={w.pagado ? "grafito" : "auto"} />
                      {w.pagado && <VistoBueno tamano={13} />}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-[16px] text-cuaderno-grafito">Esta cuenta no tiene montos en las semanas visibles.</p>
            )}
          </Seccion>

          {/* Estados de pago de Oficina Técnica: referencia, no escribe en el flujo */}
          {eps?.eps.length > 0 && (
            <Seccion titulo="Estados de pago en Oficina Técnica">
              <p className="m-0 mb-2 text-[14px] text-cuaderno-grafito">Solo referencia para anotar el flujo; no lo modifica.</p>
              <ul className="m-0 p-0 list-none">
                {eps.eps.slice(0, 8).map(e => (
                  <li key={`${e.numeroSC}-${e.numeroEP}`} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-2 min-h-[46px] border-b border-cuaderno-azul">
                    <div className="text-[15px] leading-tight">{e.fechaEP ? e.fechaEP.split("-").reverse().join("/") : "sin fecha"}</div>
                    <div className="min-w-0 leading-tight">
                      <div className="text-[15px] truncate">EP {e.numeroEP} · SC {e.numeroSC}</div>
                      {e.estado && <div className="text-[13px] text-cuaderno-grafito">{casoOracion(e.estado)}</div>}
                    </div>
                    <Cifra valor={e.totalPagoNeto} escala="pesos" color="tinta" />
                  </li>
                ))}
              </ul>
              {eps.eps.length > 8 && <p className="m-0 mt-1 text-[13px] text-cuaderno-grafito">Y {eps.eps.length - 8} estados de pago anteriores.</p>}
              {eps.saldoPorPagar > 0 && (
                <LineaGuia etiqueta="Saldo por pagar de sus contratos" className="mt-2 text-[16px]">
                  <Cifra valor={eps.saldoPorPagar} escala="pesos" color="tinta" />
                </LineaGuia>
              )}
            </Seccion>
          )}

          {/* Cobros de Rental del cliente: referencia, no escribe en el flujo */}
          {esIngreso && cobros?.length > 0 && (
            <Seccion titulo="Estados de pago de Rental por cobrar">
              <p className="m-0 mb-2 text-[14px] text-cuaderno-grafito">Del cliente cuyo nombre calza con esta cuenta. Solo referencia; no modifica el flujo.</p>
              <ul className="m-0 p-0 list-none">
                {cobros.slice(0, 8).map(c => (
                  <li key={c.id} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-2 min-h-[46px] border-b border-cuaderno-azul">
                    <div className="text-[15px] leading-tight">{fechaCortaRef(c.fecha)}</div>
                    <div className="min-w-0 leading-tight">
                      <div className="text-[15px] truncate">EEPP {c.numero || "s/n"}{c.factura ? ` · factura ${c.factura}` : ""}</div>
                      <div className="text-[13px] text-cuaderno-grafito truncate">{casoTitulo(c.cliente)}{c.estimada ? " · fecha estimada" : ""}{c.estado === "abonado" ? " · abonado" : ""}</div>
                    </div>
                    <Cifra valor={c.saldo} escala="pesos" color="tinta" />
                  </li>
                ))}
              </ul>
              {cobros.length > 8 && <p className="m-0 mt-1 text-[13px] text-cuaderno-grafito">Y {cobros.length - 8} más.</p>}
              <LineaGuia etiqueta="Total por cobrar" className="mt-2 text-[16px]">
                <Cifra valor={cobros.reduce((s, c) => s + c.saldo, 0)} escala="pesos" color="tinta" />
              </LineaGuia>
            </Seccion>
          )}

          {/* RRHH: referencia, no escribe en el flujo */}
          {tipoRRHH && rrhh && (
            <Seccion titulo="Según RRHH">
              <p className="m-0 mb-2 text-[14px] text-cuaderno-grafito">
                {tipoRRHH === "previred" ? "Previred (cotizaciones + aportes del empleador − asignación familiar), se paga el 13 del mes siguiente."
                  : tipoRRHH === "impuesto" ? "Impuesto único retenido, se paga con el F29 el 20 del mes siguiente."
                  : "Líquido a pagar de las liquidaciones del mes."} Solo referencia; no modifica el flujo.
              </p>
              {rrhh.map(m => {
                const concepto = tipoRRHH === "previred" ? "previred" : tipoRRHH === "impuesto" ? "impuestoUnico" : "liquido";
                const pago = m.pagos.find(x => x.concepto === concepto);
                return (
                  <div key={m.mes}>
                    <LineaGuia etiqueta={`De ${nombreMesRRHH(m.mes)}`} className="text-[16px]">
                      {pago?.monto ? <Cifra valor={-pago.monto} escala="pesos" /> : <span className="text-cuaderno-grafito">—</span>}
                    </LineaGuia>
                    <p className="m-0 -mt-1.5 text-right text-[13px] text-cuaderno-grafito">
                      {m.estimadoCon ? `estimado con ${nombreMesRRHH(m.estimadoCon)} · ` : !m.liquidaciones ? "sin liquidaciones · " : ""}
                      {concepto === "liquido" && m.liquidoPagado > 0 && !m.liquidoPendiente ? "pagado por nómina" : `paga ${fechaCortaRef(pago?.fecha)}`}
                    </p>
                  </div>
                );
              })}
            </Seccion>
          )}

          {/* Notas del proveedor */}
          {p?.notas && (
            <Seccion titulo="Notas">
              <p className="m-0 text-[17px] text-cuaderno-tinta whitespace-pre-line leading-relaxed">{p.notas}</p>
            </Seccion>
          )}
        </div>

        {/* Pie */}
        <footer className="px-6 py-4 border-t border-cuaderno-azul flex-shrink-0">
          <Boton className="w-full" onClick={() => onEditarCuenta(cuenta)}>Editar cuenta</Boton>
        </footer>
      </aside>

      {editandoFicha && p && (
        <ModalProveedor empresaId={empresaId} proveedor={p}
          onClose={() => setEditandoFicha(false)} />
      )}
    </div>
  );
}
