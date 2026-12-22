import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { onSnapshot, collection, getDocs, addDoc, updateDoc, deleteDoc, doc, setDoc, getDoc, query, orderBy, serverTimestamp, writeBatch, where, documentId } from "firebase/firestore";
import { rellenarRecurrentes, saldosProyectados } from "../../lib/finanzas/caja.js";
import { desgloseDe, documentoCelda } from "../../lib/finanzas/facturasCelda.js";
import { cuentaEsDeObra } from "../../lib/finanzas/ingresos.js";
import { db } from "../../lib/firebase";
import { useEmpresa } from "../../lib/useEmpresa";
import { useFinanzas, ProyectoSelector } from "./FinanzasContext";
import { irASeccionFinanzas } from "../../lib/finanzas/navegacion";
import { useUserRole } from "../../lib/useUserRole";
import { cuentasNuevas, esEditable, listarCambios, ESTADOS_PROPUESTA, PREFIJO_CUENTA_NUEVA } from "../../lib/finanzas/propuestas.js";
import {
  listarPropuestas, cargarPropuesta, crearPropuesta, guardarCeldasPropuesta,
  agregarCuentaNueva, quitarCuentaNueva, cambiarEstado, aplicarPropuesta, mensajeErrorPropuesta,
} from "../../lib/finanzas/propuestasDatos.js";
import { useTransicion, ControlTransicion, lerp } from "./transicion";
import { escucharProveedores } from "../../lib/proveedores";
import SelectorProveedor from "./SelectorProveedor";
import SelectorCliente from "./SelectorCliente";
import PanelDetalleCuenta from "./PanelDetalleCuenta";
import ReferenciaSubcontratos, { DESCRIPCION_SUBCONTRATOS } from "./ReferenciaSubcontratos";
import ReferenciaCobrosYSueldos, { DESCRIPCION_COBROS } from "./ReferenciaCobrosYSueldos";
import { cargarReales, cargarSaldosBancos } from "../../lib/banco/importacion.js";
import {
  Cifra, Titulo, Resaltado, Nota, LineaGuia, Boton, Campo, VistoBueno,
  ModalCuaderno, Segmentado, Casilla,
  IconoBajar, IconoMas, IconoLapiz, IconoBorrar, IconoNota,
  casoOracion, casoTitulo,
} from "./cuaderno";

// ─── Diseño ─────────────────────────────────────────────────────────────────
// Tema cuaderno: ver cuaderno.jsx y el bloque TEMA CUADERNO de index.css.
// Toda cifra pasa por <Cifra>; los colores salen de los tokens cuaderno-*.

// ─── Utilidades ─────────────────────────────────────────────────────────────
const MESES      = ["Ene","Feb","Mar","Abr","May","Jun","Jul","Ago","Sep","Oct","Nov","Dic"];
const MESES_FULL = ["Enero","Febrero","Marzo","Abril","Mayo","Junio","Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];
// Subcategorías por defecto (solo si Firestore está vacío)
const SUBCATS_EGRESO_DEFAULT  = ["REMUNERACIONES","AUTOMOTRIZ","OPERACIONAL","FINANCIERO","ADMINISTRATIVO","OTRO"];
const SUBCATS_INGRESO_DEFAULT = ["VENTAS","CONTRATOS","ANTICIPOS","OTRO"];

// Hook para cargar/gestionar subcategorías desde Firestore
function useSubcategorias(empresaId) {
  const [subcatsEgreso,  setSubcatsEgreso]  = useState(SUBCATS_EGRESO_DEFAULT);
  const [subcatsIngreso, setSubcatsIngreso] = useState(SUBCATS_INGRESO_DEFAULT);

  useEffect(() => {
    if (!empresaId) return;
    const ref = doc(db, 'empresas', empresaId, 'flujo_config', 'subcategorias');
    const unsub = onSnapshot(ref, snap => {
      if (snap.exists()) {
        const data = snap.data();
        if (data.egreso?.length)  setSubcatsEgreso(data.egreso);
        if (data.ingreso?.length) setSubcatsIngreso(data.ingreso);
      }
    });
    return unsub;
  }, [empresaId]);

  const agregarSubcat = async (tipo, nombre) => {
    const val = nombre.trim().toUpperCase();
    if (!val) return;
    const ref = doc(db, 'empresas', empresaId, 'flujo_config', 'subcategorias');
    const snap = await getDoc(ref);
    const actual = snap.exists() ? snap.data() : { egreso: SUBCATS_EGRESO_DEFAULT, ingreso: SUBCATS_INGRESO_DEFAULT };
    const lista = actual[tipo] || [];
    if (lista.includes(val)) return;
    await setDoc(ref, { ...actual, [tipo]: [...lista, val] }, { merge: true });
  };

  const eliminarSubcat = async (tipo, nombre) => {
    const ref = doc(db, 'empresas', empresaId, 'flujo_config', 'subcategorias');
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const actual = snap.data();
    const lista = (actual[tipo] || []).filter(s => s !== nombre);
    await setDoc(ref, { ...actual, [tipo]: lista }, { merge: true });
  };

  return { subcatsEgreso, subcatsIngreso, agregarSubcat, eliminarSubcat };
}

function fmtCLP(n) {
  if (!n && n !== 0) return "";
  const abs = Math.abs(Math.round(n));
  return (n < 0 ? "-$" : "$") + abs.toLocaleString("es-CL");
}
function fmtInput(val) {
  const nums = val.toString().replace(/\D/g, "");
  return nums ? parseInt(nums).toLocaleString("es-CL") : "";
}
function parseInput(val) {
  const nums = val.toString().replace(/\D/g, "");
  return nums ? parseInt(nums) : 0;
}
function fmtCompact(n) {
  const a = Math.abs(n || 0);
  if (a >= 1e9) return (n < 0 ? "-$" : "$") + (a/1e9).toFixed(1).replace(".",",") + "B";
  if (a >= 1e6) return (n < 0 ? "-$" : "$") + (a/1e6).toFixed(1).replace(".",",") + "M";
  if (a >= 1e3) return (n < 0 ? "-$" : "$") + (a/1e3).toFixed(0) + "K";
  return fmtCLP(n);
}

// Horizonte móvil: parte en la primera semana del mes en curso (para revisar
// y marcar lo recién pasado) y llega siempre a 13 semanas por delante de la
// semana actual, igual que la proyección de "La semana". Cada semana pertenece
// al mes de su lunes; la primera, si su lunes cae en el mes anterior, cuenta
// como del mes en curso. monthIndex numera los meses a la vista (0 = en curso).
const SEMANAS_ADELANTE = 13;

function getWeekColumns() {
  const cols = [];
  const today = new Date();
  const lunesDe = (d) => {
    const x = new Date(d); x.setHours(0, 0, 0, 0);
    const dow = x.getDay();
    x.setDate(x.getDate() + (dow === 0 ? -6 : 1 - dow));
    return x;
  };
  const primeroDelMes = new Date(today.getFullYear(), today.getMonth(), 1);
  const inicio = lunesDe(primeroDelMes);
  const fin = lunesDe(today); fin.setDate(fin.getDate() + 7 * (SEMANAS_ADELANTE - 1));
  const meses = [];
  let wNum = 1;
  for (let cur = new Date(inicio); cur <= fin; cur.setDate(cur.getDate() + 7)) {
    const ws = new Date(cur);
    const we = new Date(ws); we.setDate(ws.getDate() + 6);
    const mesRef = ws < primeroDelMes ? primeroDelMes : ws;
    const claveMes = `${mesRef.getFullYear()}-${mesRef.getMonth()}`;
    if (!meses.includes(claveMes)) meses.push(claveMes);
    const key = `${ws.getFullYear()}-${String(ws.getMonth()+1).padStart(2,"0")}-${String(ws.getDate()).padStart(2,"0")}`;
    // Comparación inclusiva: la semana cubre desde ws 00:00 hasta el final del día de we
    const weEnd = new Date(we); weEnd.setHours(23, 59, 59, 999);
    const isCurrentWeek = today >= ws && today <= weEnd;
    cols.push({
      key, label: `S${wNum}`,
      monthLabel: MESES[mesRef.getMonth()],
      monthIndex: meses.indexOf(claveMes),
      monthName: MESES_FULL[mesRef.getMonth()],
      monthYear: mesRef.getFullYear(),
      startDate: ws, endDate: we,
      dateRange: `${ws.getDate()}/${ws.getMonth()+1}–${we.getDate()}/${we.getMonth()+1}`,
      isCurrentWeek,
    });
    wNum++;
  }
  return cols;
}

// ─── Modal: Nueva / Editar Cuenta ──────────────────────────────────────────
function ModalCuenta({ onSave, onClose, editando, proveedores = [] }) {
  const { empresaId } = useEmpresa();
  const { proyectos = [] } = useFinanzas();
  const { subcatsEgreso, subcatsIngreso, agregarSubcat, eliminarSubcat } = useSubcategorias(empresaId);
  const [form, setForm] = useState(editando || {
    categoria: "EGRESOS", nombre: "", subcategoria: "OPERACIONAL",
    detalle: "", proyectoId: "", cliente: "", clienteId: "", clienteRut: "", presupuestoMensual: "",
    recurrente: false, frecuenciaRecurrente: "mensual", montoRecurrente: "",
    proveedorId: "",
  });
  const [nuevaSubcat, setNuevaSubcat] = useState("");
  const [errorNombre, setErrorNombre] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [errorGuardar, setErrorGuardar] = useState(null);

  const guardar = async () => {
    if (!form.nombre.trim()) { setErrorNombre(true); return; }
    setGuardando(true);
    setErrorGuardar(null);
    try {
      await onSave(form);
    } catch (e) {
      console.error("Error guardando cuenta:", e);
      setErrorGuardar("No se pudo guardar la cuenta. Revisa tu conexión e intenta de nuevo.");
      setGuardando(false);
    }
  };
  const [agregandoSubcat, setAgregandoSubcat] = useState(false);
  const [gestionandoSubcat, setGestionandoSubcat] = useState(false);
  const [editandoSubcat, setEditandoSubcat] = useState(null);
  const [valorEditSubcat, setValorEditSubcat] = useState("");
  const isIngreso = form.categoria === "INGRESOS";
  const subcats = isIngreso ? subcatsIngreso : subcatsEgreso;

  const handleAgregarSubcat = async () => {
    if (!nuevaSubcat.trim()) return;
    await agregarSubcat(isIngreso ? "ingreso" : "egreso", nuevaSubcat);
    setForm(f => ({...f, subcategoria: nuevaSubcat.trim().toUpperCase()}));
    setNuevaSubcat("");
    setAgregandoSubcat(false);
  };

  const handleEliminarSubcat = async (nombre) => {
    if (!window.confirm(`¿Eliminar subcategoría "${nombre}"?`)) return;
    await eliminarSubcat(isIngreso ? "ingreso" : "egreso", nombre);
    if (form.subcategoria === nombre) setForm(f => ({...f, subcategoria: subcats.find(s => s !== nombre) || ""}));
  };

  const handleGuardarEditSubcat = async (nombreOriginal) => {
    const nuevoNombre = valorEditSubcat.trim().toUpperCase();
    if (!nuevoNombre || nuevoNombre === nombreOriginal) { setEditandoSubcat(null); return; }
    const tipo = isIngreso ? "ingreso" : "egreso";
    // Agregar el nuevo y eliminar el viejo
    await agregarSubcat(tipo, nuevoNombre);
    await eliminarSubcat(tipo, nombreOriginal);
    if (form.subcategoria === nombreOriginal) setForm(f => ({...f, subcategoria: nuevoNombre}));
    setEditandoSubcat(null);
  };

  return (
    <ModalCuaderno
      titulo={editando ? "Editar cuenta" : "Nueva cuenta"}
      subtitulo="Qué es, cómo se agrupa y si se repite"
      onClose={onClose}
      bloqueado={guardando}
      pie={
        <div className="space-y-3">
          {errorGuardar && <Nota etiqueta="Ojo:">{errorGuardar}</Nota>}
          <div className="flex gap-2">
            <Boton className="flex-1" onClick={onClose} disabled={guardando}>Cancelar</Boton>
            <Boton variante="primario" className="flex-1" onClick={guardar} disabled={guardando}>
              {guardando ? "Guardando…" : editando ? "Guardar cambios" : "Crear cuenta"}
            </Boton>
          </div>
        </div>
      }>

      <Segmentado
        etiqueta="Tipo"
        opciones={[{ id: "INGRESOS", label: "Ingreso" }, { id: "EGRESOS", label: "Egreso" }]}
        valor={form.categoria}
        onCambiar={id => setForm(f => ({ ...f, categoria: id, subcategoria: id === "INGRESOS" ? "VENTAS" : "OPERACIONAL" }))}
      />

      <Campo
        etiqueta="Nombre"
        value={form.nombre}
        onChange={e => { setForm(f => ({...f, nombre: e.target.value.toUpperCase()})); if (errorNombre) setErrorNombre(false); }}
        placeholder="Ej: sueldo base, contrato cliente ABC"
        error={errorNombre ? "Escribe el nombre de la cuenta" : null}
      />

      {/* Proveedor — solo egresos. Los datos de pago y contacto viven en el maestro */}
      {!isIngreso && (
        <div>
          <div className="text-sm text-cuaderno-grafito mb-1">Proveedor o beneficiario</div>
          <SelectorProveedor empresaId={empresaId} proveedores={proveedores}
            value={form.proveedorId || ""}
            onChange={id => setForm(f => ({ ...f, proveedorId: id }))}
            nombreSugerido={casoTitulo(form.nombre)} />
          <p className="m-0 mt-1 text-[13px] text-cuaderno-grafito">Guarda cómo se le paga y a quién contactar. Es opcional.</p>
        </div>
      )}

      {/* Subcategoría */}
      <div>
        <div className="flex items-end justify-between gap-3">
          <Campo as="select" etiqueta="Subcategoría" className="flex-1"
            value={form.subcategoria} onChange={e => setForm(f => ({...f, subcategoria: e.target.value}))}>
            {subcats.map(s => <option key={s} value={s}>{casoOracion(s)}</option>)}
          </Campo>
          <div className="flex gap-3 flex-shrink-0">
            <Boton variante="texto" className="text-[16px]" onClick={() => { setAgregandoSubcat(v => !v); setGestionandoSubcat(false); }}>Nueva</Boton>
            <Boton variante="texto" className="text-[16px]" onClick={() => { setGestionandoSubcat(v => !v); setAgregandoSubcat(false); }}>Ordenar</Boton>
          </div>
        </div>

        {agregandoSubcat && (
          <div className="flex items-end gap-2 mt-3">
            <Campo etiqueta="Nombre de la subcategoría" className="flex-1" autoFocus
              value={nuevaSubcat} onChange={e => setNuevaSubcat(e.target.value.toUpperCase())}
              onKeyDown={e => e.key === "Enter" && handleAgregarSubcat()}
              placeholder="Ej: subcontratos" />
            <Boton variante="primario" className="min-h-[40px] text-[16px]" onClick={handleAgregarSubcat}>Agregar</Boton>
            <Boton variante="texto" className="text-[16px]" onClick={() => { setAgregandoSubcat(false); setNuevaSubcat(""); }}>Cancelar</Boton>
          </div>
        )}

        {gestionandoSubcat && (
          <div className="mt-3 border border-cuaderno-azul rounded-md px-3 py-1">
            <div className="text-[14px] text-cuaderno-grafito pt-1.5 pb-1">
              {isIngreso ? "Subcategorías de ingreso" : "Subcategorías de egreso"}
            </div>
            {subcats.map(s => (
              <div key={s} className="flex items-center gap-2 min-h-[44px] border-t border-cuaderno-azul">
                {editandoSubcat === s ? (
                  <>
                    <input
                      value={valorEditSubcat}
                      onChange={e => setValorEditSubcat(e.target.value.toUpperCase())}
                      onKeyDown={e => {
                        if (e.key === 'Enter') handleGuardarEditSubcat(s);
                        if (e.key === 'Escape') setEditandoSubcat(null);
                      }}
                      aria-label={`Nuevo nombre para ${casoOracion(s)}`}
                      className="flex-1 min-h-[36px] bg-transparent border-0 border-b-[1.5px] border-cuaderno-tinta text-[17px] focus:outline-none"
                      autoFocus
                    />
                    <Boton variante="texto" className="text-[16px]" onClick={() => handleGuardarEditSubcat(s)}>Guardar</Boton>
                    <Boton variante="texto" className="text-[16px] text-cuaderno-grafito" onClick={() => setEditandoSubcat(null)}>Cancelar</Boton>
                  </>
                ) : (
                  <>
                    <span className="flex-1 text-[17px]">{casoOracion(s)}</span>
                    <button type="button" aria-label={`Renombrar ${casoOracion(s)}`}
                      onClick={() => { setEditandoSubcat(s); setValorEditSubcat(s); }}
                      className="w-9 h-9 rounded-md flex items-center justify-center text-cuaderno-grafito hover:text-cuaderno-tinta hover:bg-cuaderno-hoja">
                      <IconoLapiz tamano={15} />
                    </button>
                    <button type="button" aria-label={`Eliminar ${casoOracion(s)}`}
                      onClick={() => handleEliminarSubcat(s)}
                      className="w-9 h-9 rounded-md flex items-center justify-center text-cuaderno-grafito hover:text-cuaderno-roja hover:bg-cuaderno-rosa/40">
                      <IconoBorrar tamano={15} />
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <Campo
        etiqueta="Detalle o agrupador"
        value={form.detalle}
        onChange={e => setForm(f => ({...f, detalle: e.target.value.toUpperCase()}))}
        placeholder="Ej: sueldos, combustible, EP01"
      />

      {!isIngreso && (
        <Campo
          etiqueta="Presupuesto mensual"
          inputMode="numeric"
          value={form.presupuestoMensual}
          onChange={e => setForm(f => ({...f, presupuestoMensual: fmtInput(e.target.value)}))}
          placeholder="$ 0"
          ayuda="Tope de gasto del mes. En la tabla se ve como una línea bajo el nombre."
        />
      )}

      {isIngreso && (
        <div className="grid grid-cols-2 gap-4">
          {/* Se guarda el id del proyecto (antes texto libre, que el filtro
              por obra no lograba calzar). Un texto antiguo se sigue mostrando. */}
          <Campo as="select" etiqueta="Proyecto" value={form.proyectoId || ""}
            onChange={e => {
              const p = proyectos.find(x => x.id === e.target.value);
              // Si la cuenta aún no tiene cliente, se toma el mandante de la obra
              setForm(f => ({ ...f, proyectoId: e.target.value,
                ...(!f.clienteId && p?.clienteId ? { clienteId: p.clienteId, clienteRut: "", cliente: p.mandante || f.cliente } : {}) }));
            }}>
            <option value="">Sin proyecto</option>
            {proyectos.map(p => <option key={p.id} value={p.id}>{p.name || p.nombre}</option>)}
            {form.proyectoId && !proyectos.some(p => p.id === form.proyectoId) && (
              <option value={form.proyectoId}>{form.proyectoId}</option>
            )}
          </Campo>
        </div>
      )}
      {isIngreso && (
        // Cliente del maestro por RUT: así los cobros de Rental y los estados
        // de pago se asocian a la cuenta por su ficha, no adivinando el nombre.
        <SelectorCliente
          empresaId={empresaId}
          valor={{ clienteId: form.clienteId, cliente: form.cliente }}
          sugerencia={form.cliente || form.nombre}
          onCambiar={c => setForm(f => ({ ...f, ...c }))}
        />
      )}

      {/* Recurrencia */}
      <div className="border-t border-cuaderno-azul pt-4">
        <Casilla
          marcada={form.recurrente}
          onCambiar={v => setForm(f => ({...f, recurrente: v}))}
          descripcion={form.recurrente ? "Se anota sola en las semanas futuras vacías" : "Márcala si el monto se repite"}>
          Cuenta recurrente
        </Casilla>
        {form.recurrente && (
          <div className="mt-4 ml-9 space-y-3">
            <div className="grid grid-cols-2 gap-4">
              <Campo as="select" etiqueta="Frecuencia" value={form.frecuenciaRecurrente}
                onChange={e => setForm(f => ({...f, frecuenciaRecurrente: e.target.value}))}>
                <option value="semanal">Cada semana</option>
                <option value="quincenal">Cada 2 semanas</option>
                <option value="mensual">Una vez al mes</option>
              </Campo>
              <Campo etiqueta="Monto fijo" inputMode="numeric" value={form.montoRecurrente}
                onChange={e => setForm(f => ({...f, montoRecurrente: fmtInput(e.target.value)}))}
                placeholder="$ 0" />
            </div>
            <p className="m-0 text-[14px] text-cuaderno-grafito">
              Solo llena semanas futuras sin monto. Lo que hayas escrito a mano no se toca.
            </p>
          </div>
        )}
      </div>
    </ModalCuaderno>
  );
}

// ─── Modal: Saldo bancario ─────────────────────────────────────────────────
function ModalSaldo({ saldo, onSave, onClose }) {
  const [val, setVal] = useState(fmtInput(saldo || ""));
  return (
    <ModalCuaderno
      titulo="Saldo del banco"
      subtitulo="Desde aquí parte el saldo acumulado"
      ancho="max-w-sm"
      onClose={onClose}
      cerrarAlClicFuera
      pie={
        <div className="flex gap-2">
          <Boton className="flex-1" onClick={onClose}>Cancelar</Boton>
          <Boton variante="primario" className="flex-1" onClick={() => onSave(parseInput(val))}>Guardar</Boton>
        </div>
      }>
      <Campo
        etiqueta="Saldo disponible hoy, en pesos"
        inputMode="numeric"
        value={val}
        onChange={e => setVal(fmtInput(e.target.value))}
        onKeyDown={e => e.key === "Enter" && onSave(parseInput(val))}
        placeholder="0"
        autoFocus
        className="[&_input]:text-right [&_input]:text-[22px]"
      />
    </ModalCuaderno>
  );
}

// ─── Columnas del libro ─────────────────────────────────────────────────────
// Ancho de cada semana. Lo usa también scrollToMonth para saltar de mes.
const ANCHO_SEMANA = 104;

// Borde izquierdo de cada columna semanal: doble línea roja de margen antes de
// la primera semana, línea de columna al cambiar de mes y línea fina entre
// semanas del mismo mes.
function bordeSemana(i, weeks) {
  if (i === 0) return "border-l-[3px] border-double border-l-cuaderno-margen";
  if (weeks[i].monthIndex !== weeks[i - 1].monthIndex) return "border-l border-l-cuaderno-columna";
  return "border-l border-l-cuaderno-linea";
}

// ─── Modal: varias facturas en la misma semana ──────────────────────────────
// Cada factura queda en su renglón dentro de la celda; el flujo sigue sumando
// la celda para el saldo (ver lib/finanzas/facturasCelda.js).
const LINEA_VACIA = () => ({ monto: "", documento: "" });

function ModalFacturas({ titulo, subtitulo, inicial, isEgreso, onSave, onClose }) {
  const [lineas, setLineas] = useState(() => (inicial?.length ? inicial : [LINEA_VACIA(), LINEA_VACIA()]));
  const [enfocar, setEnfocar] = useState(null);
  const refsMonto = useRef([]);

  useEffect(() => {
    // Al abrir: el primer monto vacío; al agregar: el renglón nuevo.
    const i = enfocar ? enfocar.i : Math.max(0, lineas.findIndex(l => !l.monto));
    refsMonto.current[i]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enfocar]);

  const cambiar = (i, campo, valor) => setLineas(ls => ls.map((l, j) => (j === i ? { ...l, [campo]: valor } : l)));
  const agregar = () => { setLineas(ls => [...ls, LINEA_VACIA()]); setEnfocar({ i: lineas.length }); };
  const quitar = (i) => setLineas(ls => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [LINEA_VACIA()]));
  const total = lineas.reduce((s, l) => s + parseInput(l.monto), 0);
  const conMonto = lineas.filter(l => parseInput(l.monto) > 0).length;
  const guardar = () => onSave(documentoCelda(lineas, isEgreso));

  return (
    <ModalCuaderno titulo={titulo} subtitulo={subtitulo} ancho="max-w-md" onClose={onClose}
      pie={
        <div className="flex gap-2">
          <Boton className="flex-1" onClick={onClose}>Cancelar</Boton>
          <Boton variante="primario" className="flex-1" onClick={guardar}>
            {conMonto > 1 ? `Guardar ${conMonto} facturas` : "Guardar"}
          </Boton>
        </div>
      }>
      <div>
        <div className="grid grid-cols-[1fr_9rem_2.75rem] gap-x-3 text-[14px] text-cuaderno-grafito">
          <span>N° de factura o detalle</span><span className="text-right pr-1">Monto</span><span />
        </div>
        {lineas.map((l, i) => (
          <div key={i} className="grid grid-cols-[1fr_9rem_2.75rem] gap-x-3 items-end">
            <Campo aria-label={`Documento de la factura ${i + 1}`} value={l.documento} maxLength={40}
              onChange={e => cambiar(i, "documento", e.target.value)} placeholder={`Factura ${i + 1}`} />
            <Campo ref={el => { refsMonto.current[i] = el; }} aria-label={`Monto de la factura ${i + 1}`}
              inputMode="numeric" value={l.monto} placeholder="0"
              onChange={e => cambiar(i, "monto", fmtInput(e.target.value))}
              onKeyDown={e => {
                if (e.key === "Enter") { e.preventDefault(); guardar(); }
                // "+" en el monto agrega otra factura, igual que en la celda
                if (e.key === "+") { e.preventDefault(); agregar(); }
              }}
              className="[&_input]:text-right" />
            <Boton variante="icono" className="!w-9 !h-9 border-0 text-cuaderno-grafito hover:text-cuaderno-roja"
              aria-label={`Quitar factura ${i + 1}`} title="Quitar" onClick={() => quitar(i)}>
              <IconoBorrar tamano={13} />
            </Boton>
          </div>
        ))}
        <Boton variante="texto" className="mt-3 text-[16px]" onClick={agregar}>
          <IconoMas tamano={13} /> Agregar otra factura
        </Boton>
      </div>
      <LineaGuia etiqueta="Total de la semana" className="text-[18px]">
        <Cifra valor={isEgreso ? -total : total} escala="pesos" vacio="$0" raya="doble" />
      </LineaGuia>
      <p className="m-0 -mt-3 text-[13px] text-cuaderno-grafito">
        En la celda se ve cada factura por separado; el saldo usa el total. Escribe "+" en un monto para agregar otra.
      </p>
    </ModalCuaderno>
  );
}

// ─── Celda editable ─────────────────────────────────────────────────────────
function PaymentCell({ value, real, paid, nota, isEgreso, isCurrentWeek, borde,
  onSave, onTogglePaid, onNota,
  isDragging, isDragOver, onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd,
  enPropuesta = false, cambiada = false, original = 0, t = 1,
  facturas = null, onGuardarFacturas, tituloFacturas = "", subtituloFacturas = "" }) {

  const [editing, setEditing]   = useState(false);
  const [inputVal, setInputVal] = useState("");
  const [showNota, setShowNota] = useState(false);
  const [notaVal, setNotaVal]   = useState(nota || "");
  // null = cerrado; si no, las líneas con que se abre el modal de facturas
  const [facturasIniciales, setFacturasIniciales] = useState(null);
  const saltarCommit = useRef(false);
  const inputRef = useRef(null);
  // Las facturas son del flujo real: en una propuesta solo se ensayan totales.
  const puedeDesglosar = !enPropuesta && !!onGuardarFacturas;
  const abrirFacturas = (lineas) => setFacturasIniciales(lineas);
  const desdeDesglose = () => facturas.map(f => ({ monto: fmtInput(f.monto), documento: f.documento }));

  const isEmpty = !value || value === 0;
  // Modo propuesta: `value` es lo propuesto y `original` lo que hay hoy. En el
  // extremo "Actual" (t≈0) la celda muestra el original; al avanzar, la
  // corrección: el actual tachado abajo y el propuesto escrito encima.
  const corrigiendo = enPropuesta && cambiada && t > 0.02;
  const mostrado = enPropuesta && t <= 0.02 ? original : value;
  const avanceTachado = Math.min(1, t * 1.6);
  const avanceEscrito = Math.max(0, Math.min(1, (t - 0.3) / 0.7));

  const startEdit = () => {
    // Una celda con varias facturas se edita factura por factura
    if (puedeDesglosar && facturas) { abrirFacturas(desdeDesglose()); return; }
    saltarCommit.current = false;
    setInputVal(value ? fmtInput(Math.abs(value)) : "");
    setEditing(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const commit = () => {
    if (saltarCommit.current) { saltarCommit.current = false; return; }
    const n = parseInput(inputVal);
    onSave(isEgreso ? -n : n);
    setEditing(false);
  };
  // "+" mientras se escribe un monto: pasa a varias facturas, con lo escrito
  // como la primera.
  const pasarAFacturas = () => {
    saltarCommit.current = true;
    setEditing(false);
    abrirFacturas([{ monto: inputVal, documento: "" }, LINEA_VACIA()]);
  };

  return (
    <td
      draggable={!isEmpty}
      onDragStart={!isEmpty ? onDragStart : undefined}
      onDragOver={e => onDragOver(e)}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      className={`relative ${borde} border-b border-b-cuaderno-renglon select-none ${isDragging ? "opacity-30" : ""} ${
        isDragOver
          ? "bg-cuaderno-durazno/60 outline-dashed outline-[1.5px] -outline-offset-2 outline-cuaderno-tinta z-10"
          : isCurrentWeek ? "bg-cuaderno-durazno/40" : ""}`}
      style={{
        width: ANCHO_SEMANA, minWidth: ANCHO_SEMANA, height: 44, cursor: editing ? "text" : "default",
        ...(enPropuesta && cambiada && !isDragOver ? { backgroundColor: `rgb(var(--cuaderno-lavanda) / ${0.55 * t})` } : {}),
      }}>

      {editing ? (
        <div className="flex items-center h-full px-2">
          <input ref={inputRef} value={inputVal} inputMode="numeric"
            aria-label="Monto en pesos"
            onChange={e => setInputVal(fmtInput(e.target.value))}
            onBlur={commit}
            onKeyDown={e => {
              if (e.key === "+" && puedeDesglosar) { e.preventDefault(); pasarAFacturas(); return; }
              if (e.key==="Enter"||e.key==="Tab") { e.preventDefault(); commit(); }
              if (e.key==="Escape") { saltarCommit.current = true; setEditing(false); }
            }}
            className="w-full min-w-0 text-right text-[16px] bg-cuaderno-tarjeta border-0 border-b-[1.5px] border-cuaderno-tinta text-cuaderno-tinta focus:outline-none px-1"/>
        </div>
      ) : (
        <div className={`group/celda relative flex items-center justify-end h-full px-2 cursor-pointer hover:bg-cuaderno-hoja/80 ${real !== undefined ? "pt-2" : ""}`} onClick={startEdit}>
          {/* Lo real del banco: ✓ si calza con lo planeado (diferencia bajo $1.000), si no el monto */}
          {real !== undefined && (
            Math.abs(real - (value || 0)) < 1000
              ? <span className="absolute top-1 left-1.5 leading-none" title="Calza con el banco"><VistoBueno tamano={10} titulo="Calza con el banco" /></span>
              : <span className="absolute top-1 left-1.5 text-[11px] leading-none text-cuaderno-grafito whitespace-nowrap"
                  title={`En el banco: $${Math.round(real).toLocaleString("es-CL")}`}>
                  banco <Cifra valor={real} color="heredar" />
                </span>
          )}
          {corrigiendo ? (
            <span className="flex flex-col items-end leading-none gap-[3px]">
              <span className="text-[16px]" style={{ clipPath: `inset(0 ${(1 - avanceEscrito) * 100}% 0 0)` }}>
                {value ? <Cifra valor={value} /> : <span className="text-[13px] text-cuaderno-grafito">sin monto</span>}
              </span>
              <span className="relative text-[12px]">
                {original ? <Cifra valor={original} color="grafito" /> : <span className="text-cuaderno-grafito">—</span>}
                {!!original && (
                  <svg aria-hidden="true" className="absolute inset-0 w-full h-full overflow-visible pointer-events-none" viewBox="0 0 100 20" preserveAspectRatio="none">
                    <path d="M-3 12 C 25 9, 60 12, 103 7" fill="none" stroke="rgb(var(--cuaderno-roja))" strokeWidth="1.8"
                      strokeLinecap="round" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - avanceTachado} vectorEffect="non-scaling-stroke" />
                  </svg>
                )}
              </span>
            </span>
          ) : !!mostrado && facturas?.length > 1 ? (
            // Varias facturas: cada una en su renglón, sin sumar. Al pasar el
            // mouse (o al llegar con el teclado) la celda muestra el total.
            <span className="flex flex-col items-end"
              title={[
                ...facturas.map(f => `${f.documento || "Factura"}: $${f.monto.toLocaleString("es-CL")}`),
                `Total: $${Math.abs(mostrado).toLocaleString("es-CL")}`,
              ].join("\n")}>
              <span className="flex flex-col items-end leading-[1.15] py-1 text-[14px] group-hover/celda:hidden group-focus-within/celda:hidden">
                {(facturas.length > 3 ? facturas.slice(0, 2) : facturas).map((f, i) => (
                  <span key={i} className="inline-flex items-center gap-0.5">
                    {i === 0 && nota && <span className="text-[13px] text-cuaderno-grafito" title={nota}>*</span>}
                    <Cifra valor={isEgreso ? -f.monto : f.monto} color={paid ? "grafito" : "auto"} />
                    {paid && i === 0 && <VistoBueno tamano={11} />}
                  </span>
                ))}
                {facturas.length > 3 && <span className="text-[12px] text-cuaderno-grafito">y {facturas.length - 2} más</span>}
              </span>
              <span className="hidden group-hover/celda:flex group-focus-within/celda:flex flex-col items-end leading-none gap-[3px] pb-3">
                <span className="text-[12px] text-cuaderno-grafito">total {facturas.length} facturas</span>
                <span className="inline-flex items-center gap-0.5 text-[16px]">
                  <Cifra valor={mostrado} color={paid ? "grafito" : "auto"} />
                  {paid && <VistoBueno tamano={12} />}
                </span>
              </span>
            </span>
          ) : !!mostrado && (
            <span className="inline-flex items-center gap-0.5 text-[16px]"
              title={facturas?.[0]?.documento ? `Factura ${facturas[0].documento}` : undefined}>
              {nota && <span className="text-[14px] text-cuaderno-grafito" title={nota}>*</span>}
              <Cifra valor={mostrado} color={paid ? "grafito" : "auto"} />
              {paid && <VistoBueno tamano={12} />}
            </span>
          )}
          {/* Acciones al pasar el mouse: no desplazan la cifra. En una
              propuesta solo se ensayan montos: pagado y notas son del flujo real. */}
          {!isEmpty && !enPropuesta && (
            <div className="absolute bottom-0.5 left-1/2 -translate-x-1/2 flex gap-0.5 opacity-0 group-hover/celda:opacity-100 focus-within:opacity-100">
              <button onClick={e => { e.stopPropagation(); onTogglePaid(); }}
                title={paid ? "Marcar pendiente" : "Marcar pagado"} aria-label={paid ? "Marcar pendiente" : "Marcar pagado"}
                className={`w-[18px] h-[18px] rounded-[3px] border flex items-center justify-center bg-cuaderno-tarjeta ${
                  paid ? "border-cuaderno-verde text-cuaderno-verde" : "border-cuaderno-renglon text-cuaderno-grafito hover:border-cuaderno-tinta"}`}>
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 8.6 L6.4 12 L13 4.2"/></svg>
              </button>
              <button onClick={e => { e.stopPropagation(); setNotaVal(nota||""); setShowNota(true); }}
                title="Nota" aria-label={nota ? "Editar nota" : "Agregar nota"}
                className={`w-[18px] h-[18px] rounded-[3px] border flex items-center justify-center bg-cuaderno-tarjeta ${
                  nota ? "border-cuaderno-tinta text-cuaderno-tinta" : "border-cuaderno-renglon text-cuaderno-grafito hover:border-cuaderno-tinta"}`}>
                <IconoNota tamano={10} />
              </button>
              {puedeDesglosar && (
                <button onClick={e => { e.stopPropagation(); abrirFacturas(facturas ? desdeDesglose() : [{ monto: fmtInput(Math.abs(value)), documento: "" }, LINEA_VACIA()]); }}
                  title="Separar en varias facturas" aria-label="Separar en varias facturas"
                  className={`w-[18px] h-[18px] rounded-[3px] border flex items-center justify-center bg-cuaderno-tarjeta ${
                    facturas?.length > 1 ? "border-cuaderno-tinta text-cuaderno-tinta" : "border-cuaderno-renglon text-cuaderno-grafito hover:border-cuaderno-tinta"}`}>
                  <IconoMas tamano={10} />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {facturasIniciales && (
        <ModalFacturas titulo={tituloFacturas || "Facturas de la semana"} subtitulo={subtituloFacturas}
          inicial={facturasIniciales} isEgreso={isEgreso}
          onClose={() => setFacturasIniciales(null)}
          onSave={docu => { onGuardarFacturas(docu); setFacturasIniciales(null); }} />
      )}

      {/* Nota de la celda */}
      {showNota && (
        <>
          <div className="fixed inset-0 z-30" onClick={e => { e.stopPropagation(); setShowNota(false); }}/>
          <div className="absolute z-40 top-0 left-full ml-1 w-56 bg-cuaderno-tarjeta border border-cuaderno-columna rounded-md p-3 shadow-[0_12px_28px_-12px_rgb(var(--cuaderno-tinta)/0.4)]" onClick={e => e.stopPropagation()}>
            <label className="block text-[14px] text-cuaderno-grafito mb-1">
              Nota
              <textarea value={notaVal} onChange={e => setNotaVal(e.target.value)}
                rows={2} placeholder="Escribe una nota…" autoFocus
                className="mt-1 w-full text-[16px] text-cuaderno-tinta bg-transparent border-0 border-b-[1.5px] border-cuaderno-tinta/70 resize-none focus:outline-none focus:border-cuaderno-tinta"/>
            </label>
            <div className="flex justify-end gap-2 mt-2">
              <Boton variante="texto" className="min-h-[36px] text-[15px] text-cuaderno-grafito" onClick={() => setShowNota(false)}>Cancelar</Boton>
              <Boton variante="primario" className="min-h-[36px] px-3 text-[15px]" onClick={() => { onNota(notaVal); setShowNota(false); }}>Guardar</Boton>
            </div>
          </div>
        </>
      )}
    </td>
  );
}

// ─── Fila de cuenta ─────────────────────────────────────────────────────────
function AccountRow({ account, weekColumns, payments, paymentsPaid, paymentNotas, reales = {},
  paymentFacturas = {}, onFacturas,
  onPayment, onTogglePaid, onNota, onEdit, onDelete, proyectoId,
  draggedPayment, dragOverKey, onDragStart, onDragOver, onDragLeave, onDrop, onDragEnd,
  mesActualWeeks, onOpenDetalle, sangria = "pl-8",
  enPropuesta = false, pagosCeldas = null, pagosOriginal = {}, cambiadas = null, t = 1 }) {

  const isEgreso = account.categoria === "EGRESOS";
  // Egresos e ingresos abren el panel de detalle: los egresos con datos de pago
  // y contacto; los ingresos con los cobros de Rental de ese cliente (referencia).
  const abreDetalle = !!onOpenDetalle;
  const propsDetalle = abreDetalle ? {
    role: "button",
    tabIndex: 0,
    title: isEgreso ? "Ver cómo pagar y contacto" : "Ver detalle y cobros esperados",
    onClick: () => onOpenDetalle(account),
    onKeyDown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenDetalle(account); } },
  } : {};
  // El filtro por obra ya lo hace cuentasFiltradas (con cuentaEsDeObra); aquí
  // comparaba el texto libre con el id del proyecto y escondía filas de más.

  const rowTotal = weekColumns.reduce((s, w) => s + (payments[`${account.id}-${w.key}`] || 0), 0);

  // ── Presupuesto vs Real ────────────────────────────────────────────────────
  const budget = parseInput(account.presupuestoMensual || "0");
  const gastoMesActual = isEgreso && budget > 0 && mesActualWeeks
    ? Math.abs(mesActualWeeks.reduce((s, w) => s + (payments[`${account.id}-${w.key}`] || 0), 0))
    : 0;
  const budgetPct   = budget > 0 ? Math.min((gastoMesActual / budget) * 100, 100) : 0;
  const budgetOver  = budget > 0 && gastoMesActual > budget;
  const budgetWarn  = budget > 0 && budgetPct >= 80 && !budgetOver;
  const showBudget  = isEgreso && budget > 0;

  return (
    <tr className="group">
      {/* Nombre */}
      <td className={`sticky left-0 z-10 bg-cuaderno-hoja group-hover:bg-cuaderno-papel border-b border-b-cuaderno-renglon ${sangria} pr-2`}
        style={{ width: 248, minWidth: 248, height: 44 }}>
        <div className="flex items-center justify-between gap-1 h-full">
          <div className={`group/nombre min-w-0 flex-1 py-1 ${abreDetalle ? "cursor-pointer rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-cuaderno-tinta/40" : ""}`}
            {...propsDetalle}>
            <div className="flex items-center gap-1.5">
              <p className={`m-0 text-[17px] leading-tight truncate ${abreDetalle ? "decoration-cuaderno-columna underline-offset-4 group-hover/nombre:underline" : ""}`}>
                {casoTitulo(account.nombre)}
              </p>
              {account.recurrente && (
                <span className="flex-shrink-0 text-[14px] text-cuaderno-grafito" title={`Recurrente, ${account.frecuenciaRecurrente || "mensual"}`}>↺</span>
              )}
              {account.esNueva && <Resaltado color="lavanda" className="flex-shrink-0 text-[13px]">nueva</Resaltado>}
              {budgetOver && <Resaltado color="rosa" className="flex-shrink-0 text-[13px]">excedido</Resaltado>}
              {budgetWarn && <Resaltado color="durazno" className="flex-shrink-0 text-[13px]">80%</Resaltado>}
            </div>
            {account.detalle && <p className="m-0 text-[13px] leading-tight text-cuaderno-grafito truncate">{casoOracion(account.detalle)}</p>}
            {showBudget && (
              <div className="mt-1 flex items-center gap-1.5" title={`Presupuesto del mes: ${Math.round(budgetPct)}%`}>
                <div className="flex-1 h-[2px] bg-cuaderno-renglon">
                  <div className={`h-full ${budgetOver ? "bg-cuaderno-roja" : budgetWarn ? "bg-cuaderno-roja/60" : "bg-cuaderno-verde"}`}
                    style={{ width: `${budgetPct}%` }}/>
                </div>
                <span className={`text-[11px] flex-shrink-0 ${budgetOver ? "text-cuaderno-roja" : "text-cuaderno-grafito"}`}>{Math.round(budgetPct)}%</span>
              </div>
            )}
          </div>
          <div className="flex items-center opacity-0 group-hover:opacity-100 focus-within:opacity-100 flex-shrink-0">
            <button onClick={() => onEdit(account)} aria-label={`Editar ${casoTitulo(account.nombre)}`} title="Editar cuenta"
              className="w-7 h-7 rounded-md flex items-center justify-center text-cuaderno-grafito hover:text-cuaderno-tinta hover:bg-cuaderno-hoja">
              <IconoLapiz tamano={13} />
            </button>
            <button onClick={() => onDelete(account.id)} aria-label={`Eliminar ${casoTitulo(account.nombre)}`} title="Eliminar cuenta"
              className="w-7 h-7 rounded-md flex items-center justify-center text-cuaderno-grafito hover:text-cuaderno-roja hover:bg-cuaderno-rosa/40">
              <IconoBorrar tamano={13} />
            </button>
          </div>
        </div>
      </td>

      {/* Celdas semanales */}
      {weekColumns.map((week, i) => {
        const key = `${account.id}-${week.key}`;
        const valorCelda = (pagosCeldas || payments)[key] || 0;
        return (
          <PaymentCell key={key}
            value={valorCelda}
            facturas={desgloseDe(valorCelda, paymentFacturas[key])}
            onGuardarFacturas={onFacturas ? docu => onFacturas(key, docu) : undefined}
            tituloFacturas={casoTitulo(account.nombre)}
            subtituloFacturas={`Semana ${week.label}, ${week.dateRange}`}
            enPropuesta={enPropuesta}
            cambiada={!!cambiadas?.has(key)}
            original={pagosOriginal[key] || 0}
            t={t}
            real={reales[key]}
            paid={!!paymentsPaid[key]}
            nota={paymentNotas[key] || ""}
            isEgreso={isEgreso}
            isCurrentWeek={week.isCurrentWeek}
            borde={bordeSemana(i, weekColumns)}
            onSave={val => onPayment(key, val)}
            onTogglePaid={() => onTogglePaid(key)}
            onNota={nota => onNota(key, nota)}
            isDragging={draggedPayment?.sourceKey === key}
            isDragOver={dragOverKey === key}
            onDragStart={() => onDragStart(account.id, week.key)}
            onDragOver={e => onDragOver(e, key)}
            onDragLeave={onDragLeave}
            onDrop={() => onDrop(account.id, week.key)}
            onDragEnd={onDragEnd}
          />
        );
      })}

      {/* Total fila */}
      <td className="sticky right-0 z-10 bg-cuaderno-hoja group-hover:bg-cuaderno-papel border-b border-b-cuaderno-renglon border-l border-l-cuaderno-columna px-3 text-right text-[16px]"
        style={{ width: 128, minWidth: 128 }}>
        <Cifra valor={rowTotal} />
      </td>
    </tr>
  );
}

// ─── Componente principal ────────────────────────────────────────────────────
export default function FinanzasFlujoCaja() {
  const { proyectoId, proyecto, proyectos = [] } = useFinanzas();
  const { empresaId, empresa } = useEmpresa();
  const { subcatsEgreso, subcatsIngreso, eliminarSubcat } = useSubcategorias(empresaId);
  const weekColumns = useMemo(() => getWeekColumns(), []);
  // El mismo "hoy" con que se armaron las columnas (recurrencias y saldo).
  const hoyRef = useMemo(() => new Date(), []);
  const tableRef = useRef(null);

  const [cuentas,      setCuentas]      = useState([]);
  // Lo que muestra el flujo hoy (con recurrencias) y lo escrito en flujo_pagos.
  // `payments` (más abajo) es lo que se dibuja: el actual, la propuesta o un
  // punto intermedio de la transición.
  const [pagosGuardados, setPagosGuardados] = useState({});
  const [paymentsPaid, setPaymentsPaid] = useState({});
  const [paymentNotas, setPaymentNotas] = useState({});
  // Desglose en facturas de las celdas que lo tienen: { key: [{ monto, documento }] }
  const [paymentFacturas, setPaymentFacturas] = useState({});
  const [saldoBanco,   setSaldoBanco]   = useState(0);
  // Lo que de verdad pasó en el banco (pantalla Bancos): por cuenta y semana, y los saldos.
  const [reales,       setReales]       = useState({});
  const [bancos,       setBancos]       = useState(null);
  const [loading,      setLoading]      = useState(true);
  // Se deriva siempre de lo escrito + marcas de pagado, con la misma función
  // que "La semana" (caja.js). Así, escribir un monto en otra semana del mes o
  // marcar ✓ quita al tiro la recurrencia mensual repetida.
  const pagosActual = useMemo(
    () => rellenarRecurrentes(cuentas, pagosGuardados, weekColumns, hoyRef, paymentsPaid),
    [cuentas, pagosGuardados, weekColumns, hoyRef, paymentsPaid]);

  const [showModalCuenta, setShowModalCuenta] = useState(false);
  const [editandoCuenta,  setEditandoCuenta]  = useState(null);
  const [showModalSaldo,  setShowModalSaldo]  = useState(false);
  const [busqueda,        setBusqueda]        = useState("");
  const [collapsed,       setCollapsed]       = useState({});
  const [tabActiva,       setTabActiva]       = useState("tabla");
  const [draggedPayment,  setDraggedPayment]  = useState(null);
  const [dragOverKey,     setDragOverKey]     = useState(null);
  const [showExportMenu,  setShowExportMenu]  = useState(false);
  const [exportando,      setExportando]      = useState(null); // null | "excel" | "pdf"
  const [expandido,       setExpandido]       = useState(false); // modo pantalla ampliada (oculta sidebar + KPIs)
  const [referencia,      setReferencia]      = useState(null);  // "subcontratos" | "cobros" | null — panel de referencia abierto bajo el libro
  // En la vista ampliada el libro manda: el panel de la propuesta (arriba) y
  // las referencias (abajo) quedan plegados en una línea con su flechita.
  const [verPanelProp,    setVerPanelProp]    = useState(false);
  const [verReferencias,  setVerReferencias]  = useState(false);
  useEffect(() => { setVerPanelProp(false); setVerReferencias(false); }, [expandido]);
  const panelPropVisible = !expandido || verPanelProp;
  const referenciasVisibles = !expandido || verReferencias;
  const [proveedores,     setProveedores]     = useState([]);    // maestro de proveedores, en vivo
  const [cuentaDetalleId, setCuentaDetalleId] = useState(null);  // cuenta abierta en el panel lateral

  // ── Modo propuesta ─────────────────────────────────────────────────────────
  // Con una propuesta activa, la planilla se trabaja igual que siempre pero
  // cada edición se guarda en la propuesta (flujo_propuestas), no en el flujo.
  // El deslizador Actual ⇄ Propuesta anima celdas, totales y acumulado.
  const { role } = useUserRole();
  const esAdmin = role === "superadmin" || role === "admin_contrato";
  const clavePropuesta = `finanzas:propuestaActiva:${empresaId}`;
  const [propuesta, setPropuesta] = useState(null);
  const propuestaRef = useRef(null);
  propuestaRef.current = propuesta;
  const [menuPropuestas, setMenuPropuestas] = useState(null);   // null | lista de abiertas
  // "Armar una propuesta" (La semana) llega con el formulario ya abierto.
  const [modalNuevaProp, setModalNuevaProp] = useState(() => {
    try {
      const pedida = sessionStorage.getItem("finanzas:nuevaPropuesta") === "1";
      sessionStorage.removeItem("finanzas:nuevaPropuesta");
      return pedida;
    } catch { return false; }
  });
  const [nuevaProp, setNuevaProp] = useState({ nombre: "", motivo: "" });
  const [modalCierre, setModalCierre] = useState(null);          // null | "aprobar" | "descartar" | "rechazar"
  const [comentarioCierre, setComentarioCierre] = useState("");
  const [trabajandoProp, setTrabajandoProp] = useState(false);
  const [errorProp, setErrorProp] = useState("");
  const { t, irA, fijar } = useTransicion(1);

  const activarPropuesta = useCallback(async (id) => {
    try {
      const p = await cargarPropuesta(empresaId, id);
      setPropuesta(p); setErrorProp(""); setMenuPropuestas(null);
      try { sessionStorage.setItem(clavePropuesta, id); } catch { /* sin almacenamiento */ }
      // Se muestra primero el flujo actual y se "corrige" solo.
      fijar(0); setTimeout(() => irA(1, 1400), 400);
    } catch (e) { setErrorProp(mensajeErrorPropuesta(e)); }
  }, [empresaId, clavePropuesta, fijar, irA]);

  const salirPropuesta = useCallback(() => {
    setPropuesta(null); setErrorProp("");
    try { sessionStorage.removeItem(clavePropuesta); } catch { /* sin almacenamiento */ }
  }, [clavePropuesta]);

  const recargarPropuesta = useCallback(async () => {
    if (!propuestaRef.current) return;
    setPropuesta(await cargarPropuesta(empresaId, propuestaRef.current.id));
  }, [empresaId]);

  // Retomar la propuesta en la que se estaba trabajando (o la que pidió abrir
  // la pantalla Propuestas).
  useEffect(() => {
    if (!empresaId) return;
    let id = null;
    try { id = sessionStorage.getItem(clavePropuesta); } catch { /* sin almacenamiento */ }
    if (id) activarPropuesta(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [empresaId]);

  // El asistente puede pedir abrir una propuesta con el flujo ya en pantalla.
  useEffect(() => {
    const alPedir = (e) => activarPropuesta(e.detail);
    window.addEventListener("agente:propuestaFlujo", alPedir);
    return () => window.removeEventListener("agente:propuestaFlujo", alPedir);
  }, [activarPropuesta]);

  const abrirMenuPropuestas = async () => {
    if (menuPropuestas) { setMenuPropuestas(null); return; }
    try { setMenuPropuestas((await listarPropuestas(empresaId)).filter(esEditable)); }
    catch (e) { setErrorProp(mensajeErrorPropuesta(e)); }
  };

  const crearYActivar = async () => {
    try {
      const id = await crearPropuesta(empresaId, nuevaProp);
      setModalNuevaProp(false); setNuevaProp({ nombre: "", motivo: "" });
      await activarPropuesta(id);
    } catch (e) { setErrorProp(mensajeErrorPropuesta(e)); }
  };

  // handlePayment y handleDrop están memorizados; llaman a esta función a
  // través de la ref para usar siempre los montos más recientes.
  const guardarEnPropuestaRef = useRef(null);
  const guardarEnPropuesta = (celdas) => guardarEnPropuestaRef.current?.(celdas);
  guardarEnPropuestaRef.current = async (celdas) => {
    const p = propuestaRef.current;
    if (!p || !esEditable(p)) return;
    irA(1);
    try {
      const pagos = await guardarCeldasPropuesta(empresaId, p, celdas, { actuales: pagosActual, guardados: pagosGuardados });
      // Se muestra al tiro y luego se relee: si se editan dos celdas muy
      // seguido, Firestore tiene ambas aunque la respuesta local llegue cruzada.
      setPropuesta(prev => prev && prev.id === p.id ? { ...prev, cambios: { ...prev.cambios, pagos } } : prev);
      await recargarPropuesta();
    } catch (e) { setErrorProp(mensajeErrorPropuesta(e)); }
  };

  const cerrarPropuesta = async () => {
    const p = propuestaRef.current;
    setTrabajandoProp(true);
    try {
      if (modalCierre === "aprobar") await aplicarPropuesta(empresaId, p, comentarioCierre);
      else await cambiarEstado(empresaId, p, modalCierre === "rechazar" ? "rechazada" : "descartada", comentarioCierre);
      setModalCierre(null); setComentarioCierre("");
      salirPropuesta();
      await cargar();
    } catch (e) { setErrorProp(mensajeErrorPropuesta(e)); }
    finally { setTrabajandoProp(false); }
  };


  // Salir del modo expandido con Escape — salvo que haya un panel o modal
  // encima: en ese caso Escape cierra esa capa y no el modo ampliado.
  useEffect(() => {
    if (!expandido) return;
    const fn = e => {
      if (e.key === "Escape" && !cuentaDetalleId && !showModalCuenta && !showModalSaldo) setExpandido(false);
    };
    document.addEventListener("keydown", fn);
    return () => document.removeEventListener("keydown", fn);
  }, [expandido, cuentaDetalleId, showModalCuenta, showModalSaldo]);

  // Maestro de proveedores — suscripción en vivo para que el panel y el
  // modal de cuenta reflejen al instante una ficha creada o editada.
  useEffect(() => escucharProveedores(empresaId, setProveedores), [empresaId]);

  // ── Autorrelleno de recurrentes ────────────────────────────────────────────
  // En memoria, nunca se guarda: rellenarRecurrentes (caja.js), la misma
  // regla de "La semana".

  const cuentasProp = useMemo(() => (propuesta ? cuentasNuevas(propuesta) : []), [propuesta]);
  const cuentasVista = useMemo(() => (propuesta ? [...cuentas, ...cuentasProp] : cuentas), [propuesta, cuentas, cuentasProp]);

  // En la propuesta, una partida cambiada deja de estar pagada (igual que
  // datosConPropuesta y aplicarPropuesta).
  const pagadosPropuesta = useMemo(() => {
    if (!propuesta) return null;
    const m = { ...paymentsPaid };
    for (const k of Object.keys(propuesta.cambios?.pagos || {})) delete m[k];
    return m;
  }, [propuesta, paymentsPaid]);

  // La propuesta completa: lo escrito en el flujo + los cambios, con las
  // mismas reglas de recurrencia que el flujo actual.
  const pagosPropuesta = useMemo(() => {
    if (!propuesta) return null;
    const raw = { ...pagosGuardados };
    for (const [k, c] of Object.entries(propuesta.cambios?.pagos || {})) raw[k] = c.valor || 0;
    return rellenarRecurrentes(cuentasVista, raw, weekColumns, hoyRef, pagadosPropuesta);
  }, [propuesta, pagosGuardados, cuentasVista, weekColumns, hoyRef, pagadosPropuesta]);

  const cambiadas = useMemo(() => {
    const set = new Set();
    if (!pagosPropuesta) return set;
    for (const k of new Set([...Object.keys(pagosActual), ...Object.keys(pagosPropuesta)])) {
      if ((pagosPropuesta[k] || 0) !== (pagosActual[k] || 0)) set.add(k);
    }
    return set;
  }, [pagosActual, pagosPropuesta]);

  const payments = useMemo(() => {
    if (!pagosPropuesta || t >= 0.999) return pagosPropuesta || pagosActual;
    if (t <= 0.001) return pagosActual;
    const m = { ...pagosActual };
    for (const k of cambiadas) m[k] = lerp(pagosActual[k] || 0, pagosPropuesta[k] || 0, t);
    return m;
  }, [pagosActual, pagosPropuesta, cambiadas, t]);

  // ── Firebase ───────────────────────────────────────────────────────────────
  const cargar = useCallback(async () => {
    if (!empresaId) { setLoading(false); return; }
    setLoading(true);
    try {
      const [snapC, snapP, snapPaid, snapNotas, snapCfg] = await Promise.all([
        getDocs(collection(db, "empresas", empresaId, "flujo_cuentas")),
        getDocs(collection(db, "empresas", empresaId, "flujo_pagos")),
        getDocs(collection(db, "empresas", empresaId, "flujo_pagados")),
        getDocs(collection(db, "empresas", empresaId, "flujo_notas")),
        getDocs(collection(db, "empresas", empresaId, "flujo_config")),
      ]);
      const cuentasList = snapC.docs.map(d => ({ id: d.id, ...d.data() }));
      setCuentas(cuentasList);
      const pMap = {}, fMap = {};
      snapP.docs.forEach(d => {
        const data = d.data();
        pMap[d.id] = data.valor || 0;
        if (Array.isArray(data.facturas) && data.facturas.length) fMap[d.id] = data.facturas;
      });
      setPagosGuardados(pMap); setPaymentFacturas(fMap);
      // Las recurrencias se rellenan en memoria (pagosActual), no se guardan.
      const weeksSnap = getWeekColumns();
      const paidMap = {}; snapPaid.docs.forEach(d => { paidMap[d.id] = true; }); setPaymentsPaid(paidMap);
      const notaMap = {}; snapNotas.docs.forEach(d => { notaMap[d.id] = d.data().texto || ""; }); setPaymentNotas(notaMap);
      snapCfg.docs.forEach(d => { if (d.id === "saldo_banco") setSaldoBanco(d.data().valor || 0); });
      // Lo real del banco. Va aparte: si todavía no hay cartolas, el flujo sigue igual.
      try {
        const semanas = weeksSnap.map(w => w.key);
        const [r, b] = await Promise.all([
          cargarReales(empresaId, semanas[0], semanas[semanas.length - 1]),
          cargarSaldosBancos(empresaId),
        ]);
        setReales(r); setBancos(b.cuentas.length ? b : null);
      } catch (e) { console.warn("Flujo sin datos del banco:", e); }
    } catch(e) { console.error(e); }
    finally { setLoading(false); }
  }, [empresaId]);

  useEffect(() => { cargar(); }, [cargar]);

  const handlePayment = useCallback(async (key, valor) => {
    if (propuestaRef.current) return guardarEnPropuesta({ [key]: valor });
    setPagosGuardados(prev => ({ ...prev, [key]: valor }));
    // Un monto escrito a mano reemplaza el desglose en facturas (setDoc sin merge)
    setPaymentFacturas(prev => { if (!(key in prev)) return prev; const next = { ...prev }; delete next[key]; return next; });
    try { await setDoc(doc(db, "empresas", empresaId, "flujo_pagos", key), { valor, updatedAt: new Date().toISOString() }); } catch(e) {}
  }, [empresaId]);

  // Varias facturas en la misma celda. `docu` = { valor, facturas? } de
  // documentoCelda: el valor es la suma, las facturas se muestran por separado.
  const handleFacturas = useCallback(async (key, docu) => {
    if (propuestaRef.current) return guardarEnPropuesta({ [key]: docu.valor });
    setPagosGuardados(prev => ({ ...prev, [key]: docu.valor }));
    setPaymentFacturas(prev => {
      const next = { ...prev };
      if (docu.facturas) next[key] = docu.facturas; else delete next[key];
      return next;
    });
    try {
      await setDoc(doc(db, "empresas", empresaId, "flujo_pagos", key), { ...docu, updatedAt: new Date().toISOString() });
    } catch (e) {
      console.error(e);
      window.alert("No se pudieron guardar las facturas. Revisa tu conexión e intenta de nuevo.");
    }
  }, [empresaId]);

  const handleTogglePaid = useCallback(async (key) => {
    if (propuestaRef.current) return;
    const nuevo = !paymentsPaid[key];
    setPaymentsPaid(prev => ({ ...prev, [key]: nuevo }));
    try {
      if (nuevo) await setDoc(doc(db, "empresas", empresaId, "flujo_pagados", key), { paidAt: new Date().toISOString() });
      else await deleteDoc(doc(db, "empresas", empresaId, "flujo_pagados", key));
    } catch(e) {}
  }, [paymentsPaid, empresaId]);

  const handleNota = useCallback(async (key, texto) => {
    if (propuestaRef.current) return;
    setPaymentNotas(prev => ({ ...prev, [key]: texto }));
    try {
      if (texto) await setDoc(doc(db, "empresas", empresaId, "flujo_notas", key), { texto, updatedAt: new Date().toISOString() });
      else await deleteDoc(doc(db, "empresas", empresaId, "flujo_notas", key));
    } catch(e) {}
  }, [empresaId]);

  // ── Drag & Drop ────────────────────────────────────────────────────────────
  const handleDragStart = useCallback((cuentaId, weekKey) => {
    const key = `${cuentaId}-${weekKey}`;
    const valor = (pagosPropuesta || pagosActual)[key] || 0;
    if (!valor) return;
    setDraggedPayment({ cuentaId, weekKey, valor, sourceKey: key });
  }, [pagosPropuesta, pagosActual]);

  const handleDragOver = useCallback((e, key) => {
    e.preventDefault(); setDragOverKey(key);
  }, []);

  const handleDragLeave = useCallback(() => { setDragOverKey(null); }, []);

  const handleDrop = useCallback(async (cuentaId, weekKey) => {
    if (!draggedPayment) return;
    const { sourceKey, valor } = draggedPayment;
    const targetKey = `${cuentaId}-${weekKey}`;
    if (sourceKey === targetKey) { setDraggedPayment(null); setDragOverKey(null); return; }
    if (propuestaRef.current) {
      setDraggedPayment(null); setDragOverKey(null);
      return guardarEnPropuesta({ [targetKey]: valor, [sourceKey]: 0 });
    }
    setPagosGuardados(prev => ({ ...prev, [targetKey]: valor, [sourceKey]: 0 }));
    // Las facturas viajan con el monto (si el desglose sigue cuadrando)
    const facturasOrigen = desgloseDe(valor, paymentFacturas[sourceKey]);
    setPaymentFacturas(prev => {
      const next = { ...prev };
      delete next[sourceKey];
      if (facturasOrigen) next[targetKey] = facturasOrigen; else delete next[targetKey];
      return next;
    });
    if (paymentNotas[sourceKey]) {
      setPaymentNotas(prev => { const next = { ...prev, [targetKey]: prev[sourceKey] }; delete next[sourceKey]; return next; });
    }
    if (paymentsPaid[sourceKey]) {
      setPaymentsPaid(prev => { const next = { ...prev, [targetKey]: true }; delete next[sourceKey]; return next; });
    }
    try {
      await Promise.all([
        setDoc(doc(db, "empresas", empresaId, "flujo_pagos", targetKey), { valor, ...(facturasOrigen ? { facturas: facturasOrigen } : {}), updatedAt: new Date().toISOString() }),
        setDoc(doc(db, "empresas", empresaId, "flujo_pagos", sourceKey), { valor: 0, updatedAt: new Date().toISOString() }),
        ...(paymentNotas[sourceKey] ? [setDoc(doc(db, "empresas", empresaId, "flujo_notas", targetKey), { texto: paymentNotas[sourceKey] }), deleteDoc(doc(db, "empresas", empresaId, "flujo_notas", sourceKey))] : []),
        ...(paymentsPaid[sourceKey] ? [setDoc(doc(db, "empresas", empresaId, "flujo_pagados", targetKey), { paidAt: new Date().toISOString() }), deleteDoc(doc(db, "empresas", empresaId, "flujo_pagados", sourceKey))] : []),
      ]);
    } catch(e) {}
    setDraggedPayment(null); setDragOverKey(null);
  }, [draggedPayment, paymentNotas, paymentsPaid, paymentFacturas, empresaId]);

  const handleDragEnd = useCallback(() => { setDraggedPayment(null); setDragOverKey(null); }, []);

  // ── CRUD ───────────────────────────────────────────────────────────────────
  // Si Firestore falla, el error sube a ModalCuenta, que lo muestra y queda
  // abierto. Antes se tragaba en silencio y el modal se cerraba igual.
  const handleSaveCuenta = useCallback(async (form) => {
    if (propuestaRef.current) {
      // En una propuesta solo se agregan cuentas; cambiar una existente es
      // cambiar el flujo real.
      if (editandoCuenta) throw new Error("En una propuesta solo se agregan cuentas nuevas. Para editar una cuenta existente, sal de la propuesta.");
      await agregarCuentaNueva(empresaId, propuestaRef.current, {
        nombre: form.nombre, categoria: form.categoria, subcategoria: form.subcategoria, detalle: form.detalle,
        obra: form.proyectoId, cliente: form.cliente, clienteId: form.clienteId || "", clienteRut: form.clienteRut || "",
        montoRecurrente: form.recurrente ? parseInput(form.montoRecurrente || "0") : 0, frecuencia: form.frecuenciaRecurrente,
      });
      await recargarPropuesta();
      setShowModalCuenta(false); setEditandoCuenta(null);
      return;
    }
    if (editandoCuenta) {
      await updateDoc(doc(db, "empresas", empresaId, "flujo_cuentas", editandoCuenta.id), form);
      setCuentas(prev => prev.map(c => c.id === editandoCuenta.id ? { ...c, ...form } : c));
    } else {
      // creadoEn también en memoria: ancla las quincenales igual que al recargar.
      const nueva = { ...form, creadoEn: new Date().toISOString() };
      const ref = await addDoc(collection(db, "empresas", empresaId, "flujo_cuentas"), nueva);
      setCuentas(prev => [...prev, { id: ref.id, ...nueva }]);
    }
    // Las recurrentes se recalculan solas (pagosActual depende de `cuentas`).
    setShowModalCuenta(false); setEditandoCuenta(null);
  }, [editandoCuenta, empresaId]);

  const handleDeleteCuenta = useCallback(async (id) => {
    if (propuestaRef.current) {
      if (!id.startsWith(PREFIJO_CUENTA_NUEVA)) {
        window.alert("En una propuesta no se eliminan cuentas del flujo. Deja sus montos en 0, o sal de la propuesta.");
        return;
      }
      if (!window.confirm("¿Quitar esta cuenta nueva de la propuesta?")) return;
      try { await quitarCuentaNueva(empresaId, propuestaRef.current, id); await recargarPropuesta(); } catch (e) { setErrorProp(mensajeErrorPropuesta(e)); }
      return;
    }
    if (!window.confirm("¿Eliminar esta cuenta? Se perderán todos sus montos.")) return;
    try {
      // Montos, marcas ✓ y notas de la cuenta se borran con ella. Antes
      // quedaban huérfanos en flujo_pagos/flujo_pagados/flujo_notas y los
      // seguían leyendo otras pantallas. Las llaves son "<cuentaId>-<lunes>".
      const huerfanos = [];
      for (const nombre of ["flujo_pagos", "flujo_pagados", "flujo_notas"]) {
        const snap = await getDocs(query(collection(db, "empresas", empresaId, nombre),
          where(documentId(), ">=", `${id}-`), where(documentId(), "<", `${id}-\uf8ff`)));
        snap.docs.forEach(d => { if (d.id.slice(0, -11) === id) huerfanos.push(d.ref); });
      }
      // La cuenta va al final: si un lote falla, la cuenta sigue y se puede reintentar.
      const refs = [...huerfanos, doc(db, "empresas", empresaId, "flujo_cuentas", id)];
      // Lotes de 400 (el límite de Firestore es 500 escrituras por lote).
      for (let i = 0; i < refs.length; i += 400) {
        const batch = writeBatch(db);
        refs.slice(i, i + 400).forEach(r => batch.delete(r));
        await batch.commit();
      }
      setCuentas(prev => prev.filter(c => c.id !== id));
      const sinCuenta = (m) => Object.fromEntries(Object.entries(m).filter(([k]) => k.slice(0, -11) !== id));
      setPagosGuardados(sinCuenta); setPaymentsPaid(sinCuenta); setPaymentNotas(sinCuenta); setPaymentFacturas(sinCuenta);
    } catch(e) { console.error(e); window.alert("No se pudo eliminar la cuenta. Revisa tu conexión e intenta de nuevo."); }
  }, [empresaId]);

  // Vincula (o desvincula con "") un proveedor del maestro a una cuenta.
  // Lanza si falla, para que el panel muestre el error.
  const handleVincularProveedor = useCallback(async (cuentaId, proveedorId) => {
    await updateDoc(doc(db, "empresas", empresaId, "flujo_cuentas", cuentaId), { proveedorId });
    setCuentas(prev => prev.map(c => c.id === cuentaId ? { ...c, proveedorId } : c));
  }, [empresaId]);

  const cuentaDetalle = useMemo(
    () => cuentas.find(c => c.id === cuentaDetalleId) || null,
    [cuentas, cuentaDetalleId]
  );
  const abrirDetalle = useCallback(c => setCuentaDetalleId(c.id), []);

  const handleSaldoBanco = useCallback(async (val) => {
    setSaldoBanco(val); setShowModalSaldo(false);
    try { await setDoc(doc(db, "empresas", empresaId, "flujo_config", "saldo_banco"), { valor: val }); } catch(e) {}
  }, [empresaId]);

  // ── Cálculos ───────────────────────────────────────────────────────────────
  const cuentasFiltradas = useMemo(() => {
    let lista = cuentasVista;
    if (busqueda) lista = lista.filter(c => c.nombre?.toLowerCase().includes(busqueda.toLowerCase()));
    // Las cuentas guardan la obra como id (selector) o como texto libre
    // antiguo (código/nombre en mayúsculas); cuentaEsDeObra reconoce ambos.
    // Las cuentas sin obra son generales y se ven siempre.
    if (proyectoId !== "todos" && proyecto) lista = lista.filter(c => !c.proyectoId || cuentaEsDeObra(c, proyecto));
    return lista;
  }, [cuentasVista, busqueda, proyectoId, proyecto]);

  const mesActualWeeks = useMemo(() => weekColumns.filter(w => w.monthIndex === 0), [weekColumns]);

  const ingresos = useMemo(() => cuentasFiltradas.filter(c => c.categoria === "INGRESOS"), [cuentasFiltradas]);
  const egresos  = useMemo(() => cuentasFiltradas.filter(c => c.categoria === "EGRESOS"),  [cuentasFiltradas]);
  const subcatsEgresoActivas = useMemo(() => [...new Set(egresos.map(c => c.subcategoria).filter(Boolean))], [egresos]);

  function weekTotal(weekKey, lista) {
    return lista.reduce((s, c) => s + (payments[`${c.id}-${weekKey}`] || 0), 0);
  }

  // ── Exportación ────────────────────────────────────────────────────────────
  const cargarSheetJS = () => new Promise((resolve, reject) => {
    if (window.XLSX) { resolve(window.XLSX); return; }
    const s = document.createElement("script");
    s.src = "https://cdn.sheetjs.com/xlsx-0.20.1/package/dist/xlsx.full.min.js";
    s.onload = () => resolve(window.XLSX);
    s.onerror = reject;
    document.head.appendChild(s);
  });

  const exportarExcel = useCallback(async () => {
    setExportando("excel");
    try {
      const XLSX = await cargarSheetJS();
      const wb = XLSX.utils.book_new();
      const hoy = new Date();
      const mesLabel = `${hoy.getDate()}-${hoy.getMonth()+1}-${hoy.getFullYear()}`;

      // ── Hoja 1: Flujo semanal ──────────────────────────────────────────────
      const header1 = ["CUENTA", "CATEGORÍA", "SUBCATEGORÍA", ...weekColumns.map(w => `${w.label} (${w.dateRange})`), "TOTAL"];
      const rows1 = [];
      [...ingresos, ...egresos].forEach(c => {
        const row = [c.nombre, c.categoria, c.subcategoria || ""];
        let total = 0;
        weekColumns.forEach(w => {
          const v = payments[`${c.id}-${w.key}`] || 0;
          row.push(v !== 0 ? v : "");
          total += v;
        });
        row.push(total !== 0 ? total : "");
        rows1.push(row);
      });
      // Fila neto
      const netoRow = ["NETO SEMANAL", "", ""];
      let netoTotal = 0;
      weekColumns.forEach(w => {
        const n = weekTotal(w.key, ingresos) + weekTotal(w.key, egresos);
        netoRow.push(n !== 0 ? n : "");
        netoTotal += n;
      });
      netoRow.push(netoTotal);
      rows1.push([], netoRow);
      const ws1 = XLSX.utils.aoa_to_sheet([header1, ...rows1]);
      ws1["!cols"] = [{ wch: 28 }, { wch: 12 }, { wch: 16 }, ...weekColumns.map(() => ({ wch: 14 })), { wch: 14 }];
      XLSX.utils.book_append_sheet(wb, ws1, "Flujo Semanal");

      // ── Hoja 2: Resumen mensual ────────────────────────────────────────────
      const header2 = ["MES", "SEMANA", "RANGO", "INGRESOS", "EGRESOS", "NETO"];
      const rows2 = [];
      [...new Set(weekColumns.map(w => w.monthIndex))].forEach(mIdx => {
        const sems = weekColumns.filter(w => w.monthIndex === mIdx);
        if (!sems.length) return;
        const mesNombre = sems[0].monthName + " " + sems[0].monthYear;
        sems.forEach(w => {
          const wIng = weekTotal(w.key, ingresos);
          const wEgr = weekTotal(w.key, egresos);
          rows2.push([mesNombre, w.label, w.dateRange, wIng || "", wEgr || "", (wIng + wEgr) || ""]);
        });
        const mIng = sems.reduce((s,w) => s + weekTotal(w.key, ingresos), 0);
        const mEgr = sems.reduce((s,w) => s + weekTotal(w.key, egresos), 0);
        rows2.push([`TOTAL ${mesNombre.toUpperCase()}`, "", "", mIng, mEgr, mIng+mEgr], []);
      });
      const ws2 = XLSX.utils.aoa_to_sheet([header2, ...rows2]);
      ws2["!cols"] = [{ wch: 20 }, { wch: 8 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
      XLSX.utils.book_append_sheet(wb, ws2, "Resumen Mensual");

      // ── Hoja 3: Cuentas ───────────────────────────────────────────────────
      const header3 = ["NOMBRE", "CATEGORÍA", "SUBCATEGORÍA", "DETALLE", "RECURRENTE", "FRECUENCIA", "MONTO RECURRENTE", "PRESUPUESTO MENSUAL"];
      const rows3 = cuentas.map(c => [
        c.nombre, c.categoria, c.subcategoria || "", c.detalle || "",
        c.recurrente ? "Sí" : "No", c.frecuenciaRecurrente || "",
        c.montoRecurrente ? parseInput(c.montoRecurrente) : "",
        c.presupuestoMensual ? parseInput(c.presupuestoMensual) : "",
      ]);
      const ws3 = XLSX.utils.aoa_to_sheet([header3, ...rows3]);
      ws3["!cols"] = [{ wch: 28 }, { wch: 12 }, { wch: 16 }, { wch: 20 }, { wch: 12 }, { wch: 14 }, { wch: 18 }, { wch: 18 }];
      XLSX.utils.book_append_sheet(wb, ws3, "Cuentas");

      XLSX.writeFile(wb, `FlujoCaja_MPF_${mesLabel}.xlsx`);
    } catch(e) { console.error(e); alert("Error al exportar Excel"); }
    finally { setExportando(null); setShowExportMenu(false); }
  }, [ingresos, egresos, cuentas, weekColumns, payments]);

  const exportarPDF = useCallback(() => {
    setExportando("pdf");
    setShowExportMenu(false);
    const hoy = new Date();
    const mesLabel = MESES_FULL[hoy.getMonth()] + " " + hoy.getFullYear();

    // Construir tabla HTML para imprimir
    const allCuentas = [...ingresos, ...egresos];
    const filas = allCuentas.map(c => {
      const celdas = weekColumns.map(w => {
        const v = payments[`${c.id}-${w.key}`] || 0;
        const color = v > 0 ? "#059669" : v < 0 ? "#e11d48" : "#94a3b8";
        return `<td style="text-align:center;font-family:monospace;font-size:9px;padding:3px 4px;color:${color};border:0.5px solid #e2e8f0">${v !== 0 ? fmtCompact(v) : "—"}</td>`;
      }).join("");
      const total = weekColumns.reduce((s,w) => s + (payments[`${c.id}-${w.key}`]||0), 0);
      const totalColor = total > 0 ? "#059669" : total < 0 ? "#e11d48" : "#94a3b8";
      return `<tr>
        <td style="padding:3px 6px;font-size:9px;font-weight:600;color:#1e293b;border:0.5px solid #e2e8f0;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis">${c.nombre}</td>
        <td style="padding:3px 4px;font-size:8px;color:#64748b;border:0.5px solid #e2e8f0">${c.subcategoria||""}</td>
        ${celdas}
        <td style="text-align:center;font-family:monospace;font-size:9px;font-weight:700;padding:3px 4px;color:${totalColor};border:0.5px solid #e2e8f0">${total!==0?fmtCompact(total):"—"}</td>
      </tr>`;
    }).join("");

    const headerCols = weekColumns.map(w =>
      `<th style="padding:3px 4px;font-size:8px;font-weight:600;color:#475569;text-align:center;border:0.5px solid #e2e8f0;white-space:nowrap">${w.label}<br/><span style="font-weight:400;font-size:7px">${w.dateRange}</span></th>`
    ).join("");

    // Resumen KPIs
    const resumenHtml = [...new Set(weekColumns.map(w => w.monthIndex))].map(mIdx => {
      const sems = weekColumns.filter(w => w.monthIndex === mIdx);
      if (!sems.length) return "";
      const mIng = sems.reduce((s,w) => s + weekTotal(w.key, ingresos), 0);
      const mEgr = sems.reduce((s,w) => s + weekTotal(w.key, egresos), 0);
      const mNeto = mIng + mEgr;
      const mesNombre = sems[0].monthName + " " + sems[0].monthYear;
      return `<tr>
        <td style="padding:4px 8px;font-size:10px;font-weight:600;color:#1e293b;border:0.5px solid #e2e8f0">${mesNombre}</td>
        <td style="padding:4px 8px;font-size:10px;font-family:monospace;color:#059669;text-align:right;border:0.5px solid #e2e8f0">${fmtCLP(mIng)}</td>
        <td style="padding:4px 8px;font-size:10px;font-family:monospace;color:#e11d48;text-align:right;border:0.5px solid #e2e8f0">${fmtCLP(Math.abs(mEgr))}</td>
        <td style="padding:4px 8px;font-size:10px;font-family:monospace;font-weight:700;color:${mNeto>=0?"#059669":"#e11d48"};text-align:right;border:0.5px solid #e2e8f0">${fmtCLP(mNeto)}</td>
      </tr>`;
    }).join("");

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/>
    <title>Flujo de Caja MPF — ${mesLabel}</title>
    <style>
      @page { size: A4 landscape; margin: 12mm 10mm; }
      body { font-family: -apple-system, sans-serif; color: #1e293b; }
      h1 { font-size: 16px; font-weight: 700; margin: 0 0 2px; color: #1e293b; }
      .sub { font-size: 10px; color: #64748b; margin: 0 0 12px; }
      .section { font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: #7c3aed; margin: 12px 0 4px; }
      table { width: 100%; border-collapse: collapse; }
      @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
    </style></head><body>
    <h1>Flujo de Caja${empresa?.nombre || empresa?.razonSocial ? " — " + (empresa.nombre || empresa.razonSocial) : ""}</h1>
    <p class="sub">Generado el ${hoy.toLocaleDateString("es-CL", {weekday:"long", year:"numeric", month:"long", day:"numeric"})}</p>

    <div class="section">Resumen mensual</div>
    <table><thead><tr>
      <th style="padding:4px 8px;font-size:9px;text-align:left;border:0.5px solid #e2e8f0;background:#f8fafc">Mes</th>
      <th style="padding:4px 8px;font-size:9px;text-align:right;border:0.5px solid #e2e8f0;background:#f8fafc">Ingresos</th>
      <th style="padding:4px 8px;font-size:9px;text-align:right;border:0.5px solid #e2e8f0;background:#f8fafc">Egresos</th>
      <th style="padding:4px 8px;font-size:9px;text-align:right;border:0.5px solid #e2e8f0;background:#f8fafc">Neto</th>
    </tr></thead><tbody>${resumenHtml}</tbody></table>

    <div class="section">Detalle semanal</div>
    <table><thead><tr>
      <th style="padding:3px 6px;font-size:9px;text-align:left;border:0.5px solid #e2e8f0;background:#f8fafc;min-width:140px">Cuenta</th>
      <th style="padding:3px 4px;font-size:8px;border:0.5px solid #e2e8f0;background:#f8fafc">Subcategoría</th>
      ${headerCols}
      <th style="padding:3px 4px;font-size:9px;text-align:center;border:0.5px solid #e2e8f0;background:#f8fafc;font-weight:700">Total</th>
    </tr></thead><tbody>${filas}</tbody></table>
    </body></html>`;

    const w = window.open("", "_blank", "width=900,height=700");
    w.document.write(html);
    w.document.close();
    w.onload = () => { w.print(); setExportando(null); };
    setTimeout(() => setExportando(null), 2000);
  }, [ingresos, egresos, weekColumns, payments, empresa]);

  // Saldo acumulado = la misma proyección de "La semana" (caja.js): parte del
  // saldo de hoy en la semana en curso y suma solo lo pendiente (sin ✓ y, en
  // la semana en curso, lo que el banco aún no muestra). Antes partía del
  // saldo de hoy y le volvía a sumar las semanas pasadas ya pagadas. Las
  // semanas pasadas quedan sin saldo proyectado.
  const pagadosVista = pagadosPropuesta && t > 0.5 ? pagadosPropuesta : paymentsPaid;
  const acumulados = useMemo(() => saldosProyectados({
    cuentas: [...ingresos, ...egresos], plan: payments, pagados: pagadosVista, reales,
    saldoInicial: saldoBanco, semanas: weekColumns, hoy: hoyRef,
  }), [weekColumns, ingresos, egresos, payments, pagadosVista, reales, saldoBanco, hoyRef]);

  const kpiIngresos = useMemo(() => ingresos.reduce((s, c) => s + weekColumns.reduce((ws, w) => ws + (payments[`${c.id}-${w.key}`] || 0), 0), 0), [ingresos, payments, weekColumns]);
  const kpiEgresos  = useMemo(() => egresos.reduce((s, c)  => s + weekColumns.reduce((ws, w) => ws + (payments[`${c.id}-${w.key}`] || 0), 0), 0), [egresos,  payments, weekColumns]);
  const kpiNeto     = kpiIngresos + kpiEgresos;
  const kpiPendiente = useMemo(() => egresos.reduce((s, c) => s + weekColumns.reduce((ws, w) => {
    const key = `${c.id}-${w.key}`;
    const v = payments[key] || 0;
    return ws + (v < 0 && !paymentsPaid[key] ? Math.abs(v) : 0);
  }, 0), 0), [egresos, weekColumns, payments, paymentsPaid]);

  const semanasNegativas = useMemo(() =>
    weekColumns.filter(w => weekTotal(w.key, ingresos) + weekTotal(w.key, egresos) < 0).length,
  // eslint-disable-next-line
  [weekColumns, ingresos, egresos, payments]);
  // Lo que de verdad importa: la primera semana en que la caja (saldo del banco
  // más lo acumulado) queda bajo cero.
  const semanaBajoCero = useMemo(() => weekColumns.find(w => (acumulados[w.key] ?? 0) < 0) || null, [weekColumns, acumulados]);

  const toggleCollapse = (key) => setCollapsed(p => ({ ...p, [key]: !p[key] }));
  const scrollToMonth  = (idx) => {
    const target = weekColumns.find(w => w.monthIndex === idx);
    if (!target || !tableRef.current) return;
    tableRef.current.scrollTo({ left: weekColumns.indexOf(target) * ANCHO_SEMANA, behavior: "smooth" });
  };

  if (loading) return (
    <div className="cuaderno flex items-center justify-center h-64 text-[18px] text-cuaderno-grafito">
      Abriendo el cuaderno…
    </div>
  );

  // ── Datos solo de presentación ─────────────────────────────────────────────
  const fechaHoy = casoOracion(new Date().toLocaleDateString("es-CL", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).replace(",", ""));
  const mesesVisibles = weekColumns.filter((w, i, arr) => arr.findIndex(x => x.monthIndex === w.monthIndex) === i);
  const nombresMeses = mesesVisibles.length > 2
    ? `de ${mesesVisibles[0].monthName.toLowerCase()} a ${mesesVisibles[mesesVisibles.length - 1].monthName.toLowerCase()}`
    : mesesVisibles.map(w => w.monthName.toLowerCase()).join(" y ");
  const gruposMes = [];
  weekColumns.forEach((w, i) => {
    const last = gruposMes[gruposMes.length - 1];
    if (!last || last.name !== w.monthName) gruposMes.push({ name: w.monthName, idx: w.monthIndex, inicio: i, count: 1 });
    else last.count++;
  });
  const acumuladoFinal = acumulados[weekColumns[weekColumns.length - 1]?.key] || 0;
  const totalIngresos  = weekColumns.reduce((s, w) => s + weekTotal(w.key, ingresos), 0);
  const totalEgresos   = weekColumns.reduce((s, w) => s + weekTotal(w.key, egresos), 0);
  // Caja al final de las semanas visibles, en cada versión (para la franja de la propuesta)
  // (misma regla que el saldo acumulado: desde hoy y solo lo pendiente)
  const acumuladoFinalDe = (mapa, pagados) => {
    const s = saldosProyectados({ cuentas: [...ingresos, ...egresos], plan: mapa, pagados, reales, saldoInicial: saldoBanco, semanas: weekColumns, hoy: hoyRef });
    return s[weekColumns[weekColumns.length - 1]?.key] ?? saldoBanco;
  };
  const acumuladoFinalActual = propuesta ? acumuladoFinalDe(pagosActual, paymentsPaid) : 0;
  const acumuladoFinalPropuesta = propuesta ? acumuladoFinalDe(pagosPropuesta, pagadosPropuesta) : 0;

  // Botón para empezar o retomar una propuesta
  const botonPropuestas = (
    <div className="relative">
      <Boton className={expandido ? "min-h-[38px] text-[16px]" : ""} onClick={abrirMenuPropuestas} aria-expanded={!!menuPropuestas} aria-haspopup="menu"
        title="Trabaja una versión propuesta del flujo sin tocar el actual">
        Proponer cambios <IconoBajar tamano={14} />
      </Boton>
      {menuPropuestas && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setMenuPropuestas(null)} />
          <div role="menu" className="absolute right-0 top-full mt-1 z-50 w-72 bg-cuaderno-tarjeta border border-cuaderno-columna rounded-md py-1 shadow-[0_12px_28px_-12px_rgb(var(--cuaderno-tinta)/0.4)]">
            <button role="menuitem" onClick={() => { setMenuPropuestas(null); setModalNuevaProp(true); }} className="w-full text-left px-4 py-2.5 hover:bg-cuaderno-hoja">
              <span className="block text-[17px]">Nueva propuesta</span>
              <span className="block text-[13px] text-cuaderno-grafito">Copia el flujo actual para ensayar cambios</span>
            </button>
            {menuPropuestas.length > 0 && <div className="mx-4 border-t border-cuaderno-azul" />}
            {menuPropuestas.map(pr => (
              <button key={pr.id} role="menuitem" onClick={() => activarPropuesta(pr.id)} className="w-full text-left px-4 py-2 hover:bg-cuaderno-hoja">
                <span className="block text-[16px] truncate">{pr.nombre}</span>
                <span className="block text-[13px] text-cuaderno-grafito">
                  {ESTADOS_PROPUESTA[pr.estado]?.label} · {Object.keys(pr.cambios?.pagos || {}).length} cambios · {pr.creadaPor || "—"}
                </span>
              </button>
            ))}
            <div className="mx-4 border-t border-cuaderno-azul" />
            <button role="menuitem" onClick={() => { setMenuPropuestas(null); irASeccionFinanzas("propuestas"); }} className="w-full text-left px-4 py-2.5 hover:bg-cuaderno-hoja text-[15px] text-cuaderno-grafito">
              Ver todas las propuestas
            </button>
          </div>
        </>
      )}
    </div>
  );

  const filaProps = {
    weekColumns, payments, paymentsPaid, paymentNotas, reales,
    paymentFacturas, onFacturas: handleFacturas,
    onPayment: handlePayment, onTogglePaid: handleTogglePaid, onNota: handleNota,
    onEdit: c => {
      if (propuesta) {
        window.alert(c.esNueva
          ? "Las cuentas nuevas de una propuesta se ajustan anotando sus montos, o se quitan con el basurero."
          : "En una propuesta no se editan las cuentas del flujo: solo sus montos. Para editar la cuenta, sal de la propuesta.");
        return;
      }
      setEditandoCuenta(c); setShowModalCuenta(true);
    },
    enPropuesta: !!propuesta,
    pagosCeldas: pagosPropuesta,
    pagosOriginal: pagosActual,
    cambiadas,
    t,
    onDelete: handleDeleteCuenta, proyectoId,
    draggedPayment, dragOverKey,
    onDragStart: handleDragStart, onDragOver: handleDragOver,
    onDragLeave: handleDragLeave, onDrop: handleDrop, onDragEnd: handleDragEnd,
    mesActualWeeks,
  };

  // Celdas comunes del libro
  const celdaNombre = "sticky left-0 z-10 bg-cuaderno-hoja";
  const celdaTotal  = "sticky right-0 z-10 bg-cuaderno-hoja border-l border-l-cuaderno-columna px-3 text-right";

  // ── Render ──────────────────────────────────────────────────────────────────
  return (
    <div className={
      expandido
        ? "cuaderno fixed inset-0 z-[60] flex flex-col h-screen bg-cuaderno-papel"
        : "cuaderno flex flex-col h-full"
    }>

      {/* ── Encabezado de la hoja ───────────────────────────────────────────── */}
      {!expandido && (
      <div className="px-8 pt-5 pb-3 flex-shrink-0">
        <div className="flex justify-end text-[16px] text-cuaderno-grafito">
          <span className="border-b border-cuaderno-columna px-1 pb-0.5">{fechaHoy}</span>
        </div>

        <header className="flex flex-wrap justify-between items-end gap-5 mt-1">
          <div>
            <Titulo>Flujo de caja</Titulo>
            <p className="m-0 text-[17px] text-cuaderno-grafito">
              Semana a semana, {nombresMeses}. Cifras en miles de pesos.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <ProyectoSelector variante="cuaderno" />
            <Campo etiqueta="Buscar" type="search" className="w-44"
              value={busqueda} onChange={e => setBusqueda(e.target.value)}
              placeholder="Nombre de la cuenta" />
            <Boton onClick={() => setShowModalSaldo(true)}>
              {saldoBanco ? <>Saldo <Cifra valor={saldoBanco} color="heredar" /></> : "Saldo del banco"}
            </Boton>
            <div className="relative">
              <Boton onClick={() => setShowExportMenu(v => !v)} aria-expanded={showExportMenu} aria-haspopup="menu">
                {exportando ? "Exportando…" : "Exportar"}
                <IconoBajar tamano={14} />
              </Boton>
              {showExportMenu && (
                <div role="menu" className="absolute right-0 top-full mt-1 z-50 w-60 bg-cuaderno-tarjeta border border-cuaderno-columna rounded-md py-1 shadow-[0_12px_28px_-12px_rgb(var(--cuaderno-tinta)/0.4)]">
                  <button role="menuitem" onClick={exportarExcel} className="w-full text-left px-4 py-2.5 hover:bg-cuaderno-hoja">
                    <span className="block text-[17px]">Excel</span>
                    <span className="block text-[13px] text-cuaderno-grafito">Tres hojas con todo el detalle</span>
                  </button>
                  <div className="mx-4 border-t border-cuaderno-azul" />
                  <button role="menuitem" onClick={exportarPDF} className="w-full text-left px-4 py-2.5 hover:bg-cuaderno-hoja">
                    <span className="block text-[17px]">PDF o imprimir</span>
                    <span className="block text-[13px] text-cuaderno-grafito">Resumen en una hoja A4</span>
                  </button>
                </div>
              )}
            </div>
            {/* Cerrar el menú al hacer clic afuera */}
            {showExportMenu && <div className="fixed inset-0 z-40" onClick={() => setShowExportMenu(false)}/>}
            {!propuesta && botonPropuestas}
            <Boton variante="primario" onClick={() => { setEditandoCuenta(null); setShowModalCuenta(true); }}>
              <IconoMas tamano={14} /> Nueva cuenta
            </Boton>
          </div>
        </header>

        {/* Resumen con puntos guía y notas al margen */}
        <section aria-label="Resumen del período" className="flex flex-wrap items-start gap-x-14 gap-y-4 mt-5">
          <div className="flex-[0_1_430px] min-w-[280px]">
            <Titulo as="h2" tamano="md"><Resaltado color="durazno">Resumen</Resaltado></Titulo>
            <LineaGuia etiqueta="Ingresos"><Cifra valor={kpiIngresos} vacio="0" /></LineaGuia>
            <LineaGuia etiqueta="Egresos"><Cifra valor={kpiEgresos} vacio="0" /></LineaGuia>
            <LineaGuia etiqueta="Por pagar"><Cifra valor={-kpiPendiente} vacio="0" /></LineaGuia>
            <LineaGuia etiqueta="Neto del período"><Cifra valor={kpiNeto} vacio="0" raya="doble" /></LineaGuia>
          </div>
          <div className="flex-[1_1_260px] max-w-sm flex flex-col gap-2.5 sm:pt-12">
            {bancos && Math.round(bancos.total) !== Math.round(saldoBanco) ? (
              <Nota etiqueta="Banco:" tono="grafito">
                las cartolas dicen <Cifra valor={bancos.total} escala="pesos" color="heredar" /> en total
                {bancos.alMasAntiguo && ` al ${new Date(bancos.alMasAntiguo + "T12:00").toLocaleDateString("es-CL", { day: "numeric", month: "short" }).replace(".", "")}`}.{" "}
                <Boton variante="texto" className="min-h-0 text-[inherit] align-baseline" onClick={() => handleSaldoBanco(Math.round(bancos.total))}>Usar ese saldo</Boton>
              </Nota>
            ) : !saldoBanco && (
              <Nota>falta anotar el saldo del banco. El acumulado está partiendo de cero.</Nota>
            )}
            {semanaBajoCero && (
              <Nota etiqueta="Ojo:">
                la caja queda bajo cero la semana del {semanaBajoCero.startDate.getDate()}/{semanaBajoCero.startDate.getMonth() + 1}, en <Cifra valor={acumulados[semanaBajoCero.key]} escala="pesos" color="heredar" />.
              </Nota>
            )}
            {semanasNegativas > 0 && (
              <Nota etiqueta="Nota:" tono="grafito">
                {semanasNegativas === 1
                  ? "una semana cierra con más egresos que ingresos."
                  : `${semanasNegativas} semanas cierran con más egresos que ingresos.`}
              </Nota>
            )}
          </div>
        </section>
      </div>
      )}

      {/* ── Propuesta activa ────────────────────────────────────────────────── */}
      {propuesta && !panelPropVisible && (
        <div className="flex-shrink-0 mx-4 mt-3 mb-1 rounded-md border-[1.5px] border-dashed border-cuaderno-tinta/50 bg-cuaderno-lavanda/30 px-3 py-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[15px]">
          <button type="button" onClick={() => setVerPanelProp(true)} aria-expanded="false"
            title="Mostrar el panel de la propuesta" className="inline-flex items-center gap-2 min-h-[32px]">
            <span aria-hidden="true">▸</span>
            <span className="text-cuaderno-grafito">Propuesta</span>
            <span>{propuesta.nombre}</span>
            <Resaltado color={propuesta.estado === "en_revision" ? "durazno" : esEditable(propuesta) ? "lavanda" : "rosa"} className="text-[13px]">
              {ESTADOS_PROPUESTA[propuesta.estado]?.label || propuesta.estado}
            </Resaltado>
          </button>
          <span className="text-[13px] text-cuaderno-grafito">
            {cambiadas.size} {cambiadas.size === 1 ? "celda cambiada" : "celdas cambiadas"}
            {t < 1 ? " · mostrando el flujo actual" : ""}
          </span>
          <span className="ml-auto inline-flex items-baseline gap-1.5">
            <span className="text-cuaderno-grafito">Caja al final</span>
            <Cifra valor={acumuladoFinalActual} color="grafito" vacio="0" />
            <span className="text-cuaderno-grafito">→</span>
            <Cifra valor={acumuladoFinalPropuesta} vacio="0" />
          </span>
          {errorProp && <span className="w-full text-[13px] text-cuaderno-roja">{errorProp}</span>}
        </div>
      )}
      {propuesta && panelPropVisible && (
        <div className={`flex-shrink-0 mb-1 rounded-md border-[1.5px] border-dashed border-cuaderno-tinta/50 bg-cuaderno-lavanda/30 px-4 py-3 space-y-2 ${expandido ? "mx-4 mt-3" : "mx-8"}`}>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <div className="min-w-[15rem] flex-[0_1_22rem]">
              <p className="m-0 text-[13px] text-cuaderno-grafito">Estás trabajando en la propuesta</p>
              <p className="m-0 text-[20px] leading-tight">
                {propuesta.nombre}{" "}
                <Resaltado color={propuesta.estado === "en_revision" ? "durazno" : esEditable(propuesta) ? "lavanda" : "rosa"} className="text-[14px]">
                  {ESTADOS_PROPUESTA[propuesta.estado]?.label || propuesta.estado}
                </Resaltado>
              </p>
              <p className="m-0 text-[13px] text-cuaderno-grafito">
                {cambiadas.size} {cambiadas.size === 1 ? "celda cambiada" : "celdas cambiadas"}
                {cuentasProp.length ? ` · ${cuentasProp.length} ${cuentasProp.length === 1 ? "cuenta nueva" : "cuentas nuevas"}` : ""}
                . {esEditable(propuesta) ? "Edita la tabla como siempre: el flujo actual no cambia." : "Está cerrada: se puede ver, no editar."}
              </p>
            </div>
            <div className="flex-1 min-w-[18rem]">
              <ControlTransicion t={t} irA={irA} fijar={fijar} etiquetas={["Actual", "Propuesta"]} pistas={["el flujo de hoy", "con la propuesta"]} />
            </div>
            <div className="text-[15px] min-w-[12rem]">
              <LineaGuia etiqueta="Caja al final" className="min-h-0 text-[15px]">
                <span className="inline-flex items-baseline gap-1.5">
                  <Cifra valor={acumuladoFinalActual} color="grafito" vacio="0" />
                  <span className="text-cuaderno-grafito">→</span>
                  <Cifra valor={acumuladoFinalPropuesta} vacio="0" />
                </span>
              </LineaGuia>
              {acumuladoFinalPropuesta !== acumuladoFinalActual && (
                <p className={`m-0 text-right text-[14px] ${acumuladoFinalPropuesta > acumuladoFinalActual ? "text-cuaderno-verde" : "text-cuaderno-roja"}`}>
                  {acumuladoFinalPropuesta > acumuladoFinalActual ? "mejora " : "empeora "}
                  <Cifra valor={Math.abs(acumuladoFinalPropuesta - acumuladoFinalActual)} color="heredar" /> (miles)
                </p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {propuesta.estado === "borrador" && (
              <Boton className="min-h-[38px] text-[16px]" disabled={!cambiadas.size && !cuentasProp.length}
                onClick={async () => { try { await cambiarEstado(empresaId, propuesta, "en_revision"); await recargarPropuesta(); } catch (e) { setErrorProp(mensajeErrorPropuesta(e)); } }}>
                Enviar a revisión
              </Boton>
            )}
            {esEditable(propuesta) && esAdmin && (
              <Boton variante="primario" className="min-h-[38px] text-[16px]" onClick={() => setModalCierre("aprobar")}>Aprobar y aplicar</Boton>
            )}
            {esEditable(propuesta) && esAdmin && (
              <Boton variante="texto" className="text-[16px]" onClick={() => setModalCierre("rechazar")}>Rechazar</Boton>
            )}
            {esEditable(propuesta) && (
              <Boton variante="texto" className="text-[16px]" onClick={() => setModalCierre("descartar")}>Descartar</Boton>
            )}
            <Boton variante="texto" className="text-[16px]" onClick={() => {
              try { sessionStorage.setItem("agenteIA:propuestaFlujo", propuesta.id); } catch { /* sin almacenamiento */ }
              irASeccionFinanzas("propuestas");
            }}>Ver comparación semana a semana</Boton>
            <Boton variante="texto" className="text-[16px] ml-auto" onClick={salirPropuesta}>Volver al flujo actual</Boton>
            {expandido && (
              <Boton variante="texto" className="text-[16px]" onClick={() => setVerPanelProp(false)} aria-expanded="true"
                title="Plegar el panel para ver más filas">▴ Ocultar</Boton>
            )}
          </div>
          {errorProp && <Nota etiqueta="Ojo:">{errorProp}</Nota>}
        </div>
      )}
      {!propuesta && errorProp && <div className={expandido ? "mx-4" : "mx-8"}><Nota etiqueta="Ojo:">{errorProp}</Nota></div>}

      {/* ── Pestañas ────────────────────────────────────────────────────────── */}
      <div className={`flex flex-wrap items-center justify-between gap-3 py-2 flex-shrink-0 ${expandido ? "px-4" : "px-8"}`}>
        <div role="tablist" className="flex gap-6">
          {[["tabla", "Tabla"], ["resumen", "Resumen mensual"]].map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tabActiva === id} onClick={() => setTabActiva(id)}
              className={`min-h-[44px] px-0.5 text-[20px] border-b-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-cuaderno-tinta/40 ${
                tabActiva === id ? "border-cuaderno-tinta text-cuaderno-tinta" : "border-transparent text-cuaderno-grafito hover:text-cuaderno-tinta"}`}>
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[15px] text-cuaderno-grafito">
          {tabActiva === "tabla" && (
            <>
              <span>Ir a</span>
              {mesesVisibles.map(w => (
                <button key={w.monthIndex} onClick={() => scrollToMonth(w.monthIndex)}
                  className={`min-h-[38px] px-3 rounded-md border text-[16px] text-cuaderno-tinta ${
                    w.monthIndex === 0 ? "border-cuaderno-columna bg-cuaderno-hoja" : "border-transparent hover:bg-cuaderno-hoja"}`}>
                  {w.monthName.toLowerCase()}
                </button>
              ))}
            </>
          )}

          {expandido && !propuesta && botonPropuestas}

          {/* Nueva cuenta — solo en vista ampliada (la del encabezado queda oculta) */}
          {expandido && (
            <Boton variante="primario" className="min-h-[38px] text-[16px]" onClick={() => { setEditandoCuenta(null); setShowModalCuenta(true); }}>
              <IconoMas tamano={13} /> Nueva cuenta
            </Boton>
          )}

          <Boton variante="texto" className="text-[16px]" onClick={() => setExpandido(v => !v)}
            title={expandido ? "Volver a la vista normal (Esc)" : "Ver la tabla a pantalla completa"}>
            {expandido ? "Salir de la vista ampliada" : "Ampliar"}
          </Boton>
        </div>
      </div>

      {/* ── Libro semanal ───────────────────────────────────────────────────── */}
      {tabActiva === "tabla" && (
        <div ref={tableRef} className={`flex-1 overflow-auto border border-cuaderno-columna bg-cuaderno-hoja ${expandido ? "mx-4 mb-4" : "mx-8 mb-6"}`}>
          <table className="border-collapse" style={{ tableLayout: "fixed", minWidth: "100%" }}>

            <thead className="sticky top-0 z-20">
              {/* Meses */}
              <tr>
                <th className={`${celdaNombre} z-30`} style={{ width: 248, minWidth: 248 }}/>
                {gruposMes.map(g => (
                  <th key={g.name} colSpan={g.count}
                    className={`bg-cuaderno-hoja font-ligada font-light text-[18px] leading-[1.8] text-center text-cuaderno-tinta ${bordeSemana(g.inicio, weekColumns)}`}>
                    {g.name}
                  </th>
                ))}
                <th className={`${celdaTotal} z-30`} style={{ width: 128, minWidth: 128 }}/>
              </tr>
              {/* Semanas */}
              <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                <th className={`${celdaNombre} z-30 text-left font-normal pl-4 py-2 text-[17px] shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]`}>Cuenta</th>
                {weekColumns.map((w, i) => (
                  <th key={w.key}
                    className={`font-normal py-1.5 text-center shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))] ${bordeSemana(i, weekColumns)} ${w.isCurrentWeek ? "bg-cuaderno-durazno" : "bg-cuaderno-hoja"}`}
                    style={{ width: ANCHO_SEMANA, minWidth: ANCHO_SEMANA }}>
                    <div className="text-[16px] leading-tight">{w.label}</div>
                    <div className="text-[12.5px] leading-tight text-cuaderno-grafito">{w.dateRange}</div>
                  </th>
                ))}
                <th className={`${celdaTotal} z-30 font-normal text-[17px] shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]`}>Total</th>
              </tr>
            </thead>

            <tbody>
              {/* ────────── INGRESOS ────────── */}
              <tr className="cursor-pointer select-none" onClick={() => toggleCollapse("INGRESOS")} aria-expanded={!collapsed["INGRESOS"]}>
                <td className={`${celdaNombre} border-b border-b-cuaderno-renglon pl-4 pr-3 pt-3 pb-1`}>
                  <div className="flex items-center gap-2">
                    <IconoBajar tamano={14} className={`text-cuaderno-grafito transition-transform ${collapsed["INGRESOS"] ? "-rotate-90" : ""}`} />
                    <Titulo as="span" tamano="md"><Resaltado color="menta">Ingresos</Resaltado></Titulo>
                    <span className="text-[14px] text-cuaderno-grafito">{ingresos.length} cuenta{ingresos.length !== 1 ? "s" : ""}</span>
                  </div>
                </td>
                <td colSpan={weekColumns.length} className="border-b border-b-cuaderno-renglon border-l-[3px] border-double border-l-cuaderno-margen"/>
                <td className={`${celdaTotal} border-b border-b-cuaderno-renglon text-[16.5px]`}><Cifra valor={totalIngresos} /></td>
              </tr>

              {!collapsed["INGRESOS"] && ingresos.map(c => (
                <AccountRow key={c.id} account={c} {...filaProps} onOpenDetalle={abrirDetalle} />
              ))}

              {/* Subtotal ingresos */}
              {!collapsed["INGRESOS"] && (
                <tr>
                  <td className={`${celdaNombre} border-b border-b-cuaderno-renglon pl-8 py-2 text-[17px]`}>Subtotal ingresos</td>
                  {weekColumns.map((w, i) => {
                    const t = weekTotal(w.key, ingresos);
                    return (
                      <td key={w.key} className={`border-b border-b-cuaderno-renglon px-2 py-2 text-right text-[16px] ${bordeSemana(i, weekColumns)} ${w.isCurrentWeek ? "bg-cuaderno-durazno/40" : ""}`}>
                        {t > 0 && <Cifra valor={t} raya="total" />}
                      </td>
                    );
                  })}
                  <td className={`${celdaTotal} border-b border-b-cuaderno-renglon py-2 text-[16.5px]`}><Cifra valor={totalIngresos} raya="total" /></td>
                </tr>
              )}

              {/* ────────── EGRESOS ────────── */}
              <tr className="cursor-pointer select-none" onClick={() => toggleCollapse("EGRESOS")} aria-expanded={!collapsed["EGRESOS"]}>
                <td className={`${celdaNombre} border-b border-b-cuaderno-renglon pl-4 pr-3 pt-5 pb-1`}>
                  <div className="flex items-center gap-2">
                    <IconoBajar tamano={14} className={`text-cuaderno-grafito transition-transform ${collapsed["EGRESOS"] ? "-rotate-90" : ""}`} />
                    <Titulo as="span" tamano="md"><Resaltado color="rosa">Egresos</Resaltado></Titulo>
                    <span className="text-[14px] text-cuaderno-grafito">{egresos.length} cuenta{egresos.length !== 1 ? "s" : ""}</span>
                  </div>
                </td>
                <td colSpan={weekColumns.length} className="border-b border-b-cuaderno-renglon border-l-[3px] border-double border-l-cuaderno-margen"/>
                <td className={`${celdaTotal} border-b border-b-cuaderno-renglon text-[16.5px]`}><Cifra valor={totalEgresos} /></td>
              </tr>

              {!collapsed["EGRESOS"] && subcatsEgresoActivas.map(subcat => {
                const cuentasSubcat = egresos.filter(c => c.subcategoria === subcat);
                const totSubcat = weekColumns.reduce((s, w) => s + weekTotal(w.key, cuentasSubcat), 0);
                return (
                  <React.Fragment key={subcat}>
                    {/* Subcategoría */}
                    <tr className="cursor-pointer select-none" onClick={() => toggleCollapse("EGR-" + subcat)} aria-expanded={!collapsed["EGR-" + subcat]}>
                      <td className={`${celdaNombre} border-b border-b-cuaderno-renglon pl-6 pr-3 pt-3 pb-0.5`}>
                        <div className="flex items-center gap-2">
                          <IconoBajar tamano={12} className={`text-cuaderno-grafito transition-transform ${collapsed["EGR-"+subcat] ? "-rotate-90" : ""}`} />
                          <span className="text-[18px] underline decoration-cuaderno-columna decoration-[1.5px] underline-offset-[5px]">{casoOracion(subcat)}</span>
                          <span className="text-[13px] text-cuaderno-grafito">{cuentasSubcat.length} cuenta{cuentasSubcat.length !== 1 ? "s" : ""}</span>
                        </div>
                      </td>
                      <td colSpan={weekColumns.length} className="border-b border-b-cuaderno-renglon border-l-[3px] border-double border-l-cuaderno-margen"/>
                      <td className={`${celdaTotal} border-b border-b-cuaderno-renglon text-[15px]`}><Cifra valor={totSubcat} /></td>
                    </tr>
                    {!collapsed["EGR-" + subcat] && cuentasSubcat.map(c => (
                      <AccountRow key={c.id} account={c} {...filaProps} sangria="pl-11" onOpenDetalle={abrirDetalle} />
                    ))}
                  </React.Fragment>
                );
              })}

              {/* Egresos sin subcategoría */}
              {!collapsed["EGRESOS"] && egresos.filter(c => !c.subcategoria).map(c => (
                <AccountRow key={c.id} account={c} {...filaProps} onOpenDetalle={abrirDetalle} />
              ))}

              {/* Subtotal egresos */}
              {!collapsed["EGRESOS"] && (
                <tr>
                  <td className={`${celdaNombre} border-b border-b-cuaderno-renglon pl-8 py-2 text-[17px]`}>Subtotal egresos</td>
                  {weekColumns.map((w, i) => {
                    const t = weekTotal(w.key, egresos);
                    return (
                      <td key={w.key} className={`border-b border-b-cuaderno-renglon px-2 py-2 text-right text-[16px] ${bordeSemana(i, weekColumns)} ${w.isCurrentWeek ? "bg-cuaderno-durazno/40" : ""}`}>
                        {t < 0 && <Cifra valor={t} raya="total" />}
                      </td>
                    );
                  })}
                  <td className={`${celdaTotal} border-b border-b-cuaderno-renglon py-2 text-[16.5px]`}><Cifra valor={totalEgresos} raya="total" /></td>
                </tr>
              )}
            </tbody>

            {/* ── Cierre: queda pegado abajo al desplazar ── */}
            <tfoot className="sticky bottom-0 z-20">
              <tr>
                <td className={`${celdaNombre} z-30 pl-4 py-2.5 text-[18px] shadow-[inset_0_1.5px_0_rgb(var(--cuaderno-tinta))]`}>Neto de la semana</td>
                {weekColumns.map((w, i) => {
                  const neto = weekTotal(w.key, ingresos) + weekTotal(w.key, egresos);
                  return (
                    <td key={w.key} className={`px-2 py-2.5 text-right text-[16px] shadow-[inset_0_1.5px_0_rgb(var(--cuaderno-tinta))] ${bordeSemana(i, weekColumns)} ${w.isCurrentWeek ? "bg-cuaderno-durazno" : "bg-cuaderno-hoja"}`}>
                      <Cifra valor={neto} />
                    </td>
                  );
                })}
                <td className={`${celdaTotal} z-30 py-2.5 text-[16.5px] shadow-[inset_0_1.5px_0_rgb(var(--cuaderno-tinta))]`}><Cifra valor={kpiNeto} vacio="0" /></td>
              </tr>
              <tr>
                <td className={`${celdaNombre} z-30 pl-4 pt-1.5 pb-3`}>
                  <div className="text-[18px] leading-tight">Saldo acumulado</div>
                  {saldoBanco > 0
                    ? <div className="text-[13px] text-cuaderno-grafito">desde un saldo de <Cifra valor={saldoBanco} color="heredar" /></div>
                    : <div className="text-[13px] text-cuaderno-roja">saldo inicial sin anotar</div>}
                </td>
                {weekColumns.map((w, i) => (
                  <td key={w.key} className={`px-2 pt-1.5 pb-3 text-right text-[16px] ${bordeSemana(i, weekColumns)} ${w.isCurrentWeek ? "bg-cuaderno-durazno" : "bg-cuaderno-hoja"}`}>
                    {/* Semanas pasadas: sin saldo proyectado (ver acumulados) */}
                    {acumulados[w.key] !== undefined && <Cifra valor={acumulados[w.key]} vacio="0" />}
                  </td>
                ))}
                <td className={`${celdaTotal} z-30 pt-1.5 pb-3 text-[16.5px]`}><Cifra valor={acumuladoFinal} vacio="0" raya="doble" /></td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {/* ── Resumen mensual ─────────────────────────────────────────────────── */}
      {tabActiva === "resumen" && (
        <div className={`flex-1 overflow-y-auto pb-8 space-y-5 ${expandido ? "px-4" : "px-8"}`}>
          {[...new Set(weekColumns.map(w => w.monthIndex))].map(mIdx => {
            const semsMes = weekColumns.filter(w => w.monthIndex === mIdx);
            if (!semsMes.length) return null;
            const mesIng  = semsMes.reduce((s, w) => s + weekTotal(w.key, ingresos), 0);
            const mesEgr  = semsMes.reduce((s, w) => s + weekTotal(w.key, egresos),  0);
            const mesNeto = mesIng + mesEgr;
            const isActual = mIdx === 0;
            return (
              <section key={mIdx} className="bg-cuaderno-hoja border border-cuaderno-columna rounded-md max-w-4xl">
                {/* Mes */}
                <header className="flex flex-wrap items-end justify-between gap-3 px-6 pt-3 pb-2 border-b-[3px] border-double border-cuaderno-margen">
                  <div className="flex items-baseline gap-3">
                    <Titulo as="h2" tamano="lg">{semsMes[0].monthName} {semsMes[0].monthYear}</Titulo>
                    {isActual && <Resaltado color="durazno" className="text-[15px]">mes en curso</Resaltado>}
                    <span className="text-[14px] text-cuaderno-grafito">{semsMes.length} semanas</span>
                  </div>
                </header>

                <div className="px-6 py-4 grid gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                  {/* Cuentas del mes */}
                  <div>
                    <LineaGuia etiqueta="Ingresos"><Cifra valor={mesIng} vacio="0" /></LineaGuia>
                    <LineaGuia etiqueta="Egresos"><Cifra valor={mesEgr} vacio="0" /></LineaGuia>
                    <LineaGuia etiqueta="Neto"><Cifra valor={mesNeto} vacio="0" raya="doble" /></LineaGuia>
                    <LineaGuia etiqueta="Margen">
                      <span className={mesNeto >= 0 ? "text-cuaderno-tinta" : "text-cuaderno-roja"}>
                        {mesIng > 0 ? `${Math.round((mesNeto / mesIng) * 100)}%` : "—"}
                      </span>
                    </LineaGuia>
                  </div>

                  {/* Semana a semana */}
                  <div>
                    <div className="text-[15px] text-cuaderno-grafito">Semana a semana</div>
                    <div className="flex items-end gap-3 px-1 pb-1 text-[13px] text-cuaderno-grafito">
                      <span className="flex-1" />
                      <span className="w-20 text-right">ingresos</span>
                      <span className="w-20 text-right">egresos</span>
                      <span className="w-24 text-right">neto</span>
                    </div>
                    {semsMes.map(w => {
                      const wIng  = weekTotal(w.key, ingresos);
                      const wEgr  = weekTotal(w.key, egresos);
                      const wNeto = wIng + wEgr;
                      return (
                        <div key={w.key} className={`flex items-center gap-3 min-h-[38px] border-b border-cuaderno-renglon px-1 ${w.isCurrentWeek ? "bg-cuaderno-durazno/50" : ""}`}>
                          <span className="w-9 text-[16px] flex-shrink-0">{w.label}</span>
                          <span className="flex-1 min-w-0 text-[13px] text-cuaderno-grafito whitespace-nowrap">{w.dateRange}</span>
                          <span className="w-20 text-right text-[15px]"><Cifra valor={wIng} /></span>
                          <span className="w-20 text-right text-[15px]"><Cifra valor={wEgr} /></span>
                          <span className="w-24 text-right text-[16px]"><Cifra valor={wNeto} vacio="0" /></span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Presupuesto contra real — solo mes en curso y si hay cuentas con presupuesto */}
                {isActual && (() => {
                  const cuentasConBudget = egresos.filter(c => parseInput(c.presupuestoMensual || "0") > 0);
                  if (!cuentasConBudget.length) return null;
                  return (
                    <div className="px-6 pb-5">
                      <Titulo as="h3" tamano="sm" className="border-t border-cuaderno-renglon pt-3">Presupuesto contra real</Titulo>
                      <div className="space-y-3 mt-1">
                        {cuentasConBudget.map(c => {
                          const budget = parseInput(c.presupuestoMensual || "0");
                          const gasto  = Math.abs(semsMes.reduce((s, w) => s + (payments[`${c.id}-${w.key}`] || 0), 0));
                          const pct    = budget > 0 ? Math.min((gasto / budget) * 100, 100) : 0;
                          const over   = gasto > budget;
                          const warn   = pct >= 80 && !over;
                          return (
                            <div key={c.id}>
                              <div className="flex items-center justify-between gap-3 text-[16px]">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="truncate">{casoTitulo(c.nombre)}</span>
                                  {over && <Resaltado color="rosa" className="text-[13px]">excedido</Resaltado>}
                                  {warn && <Resaltado color="durazno" className="text-[13px]">80%</Resaltado>}
                                </div>
                                <span className="flex items-center gap-1.5 flex-shrink-0">
                                  <Cifra valor={gasto} color={over ? "roja" : "tinta"} vacio="0" />
                                  <span className="text-cuaderno-grafito">de</span>
                                  <Cifra valor={budget} color="grafito" />
                                </span>
                              </div>
                              <div className="mt-1 h-[2px] bg-cuaderno-renglon">
                                <div className={`h-full ${over ? "bg-cuaderno-roja" : warn ? "bg-cuaderno-roja/60" : "bg-cuaderno-verde"}`} style={{ width: `${pct}%` }}/>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {/* Compromisos que se repiten — solo mes siguiente */}
                {mIdx === 1 && (() => {
                  const recurrentes = [...ingresos, ...egresos].filter(c => c.recurrente && c.montoRecurrente);
                  if (!recurrentes.length) return null;
                  const totalEgr = recurrentes.filter(c=>c.categoria==="EGRESOS").reduce((s,c)=>{
                    const freq = c.frecuenciaRecurrente||"mensual";
                    const monto = Math.abs(parseInput(c.montoRecurrente));
                    const v = freq==="semanal"?semsMes.length:freq==="quincenal"?Math.ceil(semsMes.length/2):1;
                    return s+monto*v;
                  },0);
                  return (
                    <div className="px-6 pb-5">
                      <div className="flex items-end justify-between border-t border-cuaderno-renglon pt-3">
                        <Titulo as="h3" tamano="sm">Compromisos que se repiten</Titulo>
                        <span className="text-[16px] pb-1"><Cifra valor={-totalEgr} /></span>
                      </div>
                      {recurrentes.map(c => {
                        const freq = c.frecuenciaRecurrente || "mensual";
                        const monto = Math.abs(parseInput(c.montoRecurrente));
                        const veces = freq === "semanal" ? semsMes.length : freq === "quincenal" ? Math.ceil(semsMes.length/2) : 1;
                        const total = monto * veces;
                        const isEgr = c.categoria === "EGRESOS";
                        const freqLabel = freq === "semanal" ? `${veces} semanas` : freq === "quincenal" ? `${veces} quincenas` : "una vez";
                        return (
                          <div key={c.id} className="flex items-center gap-3 min-h-[36px] border-b border-cuaderno-renglon text-[16px]">
                            <span className="text-cuaderno-grafito text-[14px]" aria-hidden="true">↺</span>
                            <span className="flex-1 min-w-0 truncate">{casoTitulo(c.nombre)}</span>
                            <span className="text-[13px] text-cuaderno-grafito flex-shrink-0">{freqLabel}</span>
                            <span className="w-24 text-right flex-shrink-0"><Cifra valor={isEgr ? -total : total} /></span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </section>
            );
          })}
        </div>
      )}

      {/* Referencias de otros módulos (no escriben en el flujo). El libro es lo
          principal: cerradas son una sola línea, y abiertas ocupan como máximo
          un tercio de la pantalla con su propio scroll. Solo una a la vez. */}
      {!referenciasVisibles ? (
        <div className="flex-shrink-0 px-4 pb-2 -mt-3 flex justify-end">
          <button type="button" onClick={() => setVerReferencias(true)} aria-expanded="false"
            title="Estados de pago de subcontratistas, por cobrar y sueldos"
            className="inline-flex items-center gap-1.5 min-h-[28px] text-[14px] text-cuaderno-grafito hover:text-cuaderno-tinta">
            <span aria-hidden="true">▴</span> Referencias
          </button>
        </div>
      ) : (
      <div className={`flex-shrink-0 ${expandido ? "px-4 pb-3" : "px-8 pb-5"}`}>
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[16px]">
          {expandido && (
            <button type="button" onClick={() => { setVerReferencias(false); setReferencia(null); }} aria-expanded="true"
              title="Plegar las referencias" className="text-[14px] text-cuaderno-grafito hover:text-cuaderno-tinta">
              <span aria-hidden="true">▾</span> Ocultar
            </button>
          )}
          <span className="text-[14px] text-cuaderno-grafito">Referencias, no modifican el flujo:</span>
          {[
            { id: "subcontratos", label: "Estados de pago de subcontratistas", descripcion: DESCRIPCION_SUBCONTRATOS },
            { id: "cobros", label: "Por cobrar y sueldos", descripcion: DESCRIPCION_COBROS },
          ].map(r => (
            <button key={r.id} type="button" title={r.descripcion} aria-expanded={referencia === r.id}
              onClick={() => setReferencia(v => v === r.id ? null : r.id)}
              className={`underline underline-offset-[3px] ${referencia === r.id ? "decoration-cuaderno-tinta decoration-2" : "decoration-cuaderno-columna"}`}>
              {r.label} {referencia === r.id ? "▴" : "▾"}
            </button>
          ))}
        </div>
        {referencia && (
          <div className="mt-2 max-h-[34vh] overflow-y-auto">
            {referencia === "subcontratos" ? (
              <ReferenciaSubcontratos empresaId={empresaId} egresos={egresos} proveedores={proveedores}
                payments={payments} weekColumns={weekColumns} onAbrirCuenta={abrirDetalle}
                onCerrar={() => setReferencia(null)} />
            ) : (
              <ReferenciaCobrosYSueldos empresaId={empresaId} ingresos={ingresos} payments={payments}
                weekColumns={weekColumns} proyectoId={proyectoId} proyectos={proyectos} onAbrirCuenta={abrirDetalle}
                onCerrar={() => setReferencia(null)} />
            )}
          </div>
        )}
      </div>
      )}

      {/* Panel lateral de detalle de cuenta (egresos) */}
      {cuentaDetalle && (
        <PanelDetalleCuenta
          empresaId={empresaId}
          cuenta={cuentaDetalle}
          proveedor={proveedores.find(p => p.id === cuentaDetalle.proveedorId) || null}
          proveedores={proveedores}
          weekColumns={weekColumns}
          payments={payments} paymentsPaid={paymentsPaid} paymentNotas={paymentNotas}
          paymentFacturas={paymentFacturas}
          bloqueado={showModalCuenta || showModalSaldo}
          onClose={() => setCuentaDetalleId(null)}
          onEditarCuenta={c => { setEditandoCuenta(c); setShowModalCuenta(true); }}
          onVincularProveedor={handleVincularProveedor}
          obraId={proyectoId}/>
      )}

      {/* Modales */}
      {showModalCuenta && (
        <ModalCuenta editando={editandoCuenta} onSave={handleSaveCuenta} proveedores={proveedores}
          onClose={() => { setShowModalCuenta(false); setEditandoCuenta(null); }}/>
      )}
      {modalNuevaProp && (
        <ModalCuaderno titulo="Nueva propuesta" subtitulo="Una copia del flujo para ensayar cambios" onClose={() => setModalNuevaProp(false)}
          pie={<div className="flex gap-2">
            <Boton className="flex-1" onClick={() => setModalNuevaProp(false)}>Cancelar</Boton>
            <Boton variante="primario" className="flex-1" disabled={!nuevaProp.nombre.trim()} onClick={crearYActivar}>Crear y empezar</Boton>
          </div>}>
          <Campo etiqueta="Nombre" autoFocus value={nuevaProp.nombre} onChange={e => setNuevaProp(n => ({ ...n, nombre: e.target.value }))}
            placeholder="Ej: Postergar arriendos de noviembre" />
          <Campo as="textarea" rows={3} etiqueta="Para qué (opcional)" value={nuevaProp.motivo} onChange={e => setNuevaProp(n => ({ ...n, motivo: e.target.value }))} />
          <p className="m-0 text-[15px] text-cuaderno-grafito">Vas a ver la misma tabla. Lo que edites, arrastres o agregues queda en la propuesta; el flujo actual no cambia hasta que un administrador la apruebe.</p>
        </ModalCuaderno>
      )}

      {modalCierre && propuesta && (() => {
        const conflictos = listarCambios({ pagos: pagosGuardados, cuentas }, propuesta).filter(c => c.conflicto).length;
        return (
          <ModalCuaderno
            titulo={modalCierre === "aprobar" ? "Aprobar y aplicar" : modalCierre === "rechazar" ? "Rechazar la propuesta" : "Descartar la propuesta"}
            subtitulo={propuesta.nombre} onClose={() => setModalCierre(null)} bloqueado={trabajandoProp}
            pie={<div className="flex gap-2">
              <Boton className="flex-1" onClick={() => setModalCierre(null)} disabled={trabajandoProp}>Cancelar</Boton>
              <Boton variante="primario" className="flex-1" disabled={trabajandoProp} onClick={cerrarPropuesta}>
                {trabajandoProp ? "Guardando…" : modalCierre === "aprobar" ? "Aprobar" : modalCierre === "rechazar" ? "Rechazar" : "Descartar"}
              </Boton>
            </div>}>
            {modalCierre === "aprobar" ? (
              <>
                <p className="m-0 text-[17px]">
                  Las {cambiadas.size} celdas cambiadas{cuentasProp.length ? ` y ${cuentasProp.length} cuenta(s) nueva(s)` : ""} pasan al flujo de caja, todas juntas.
                </p>
                <LineaGuia etiqueta="Caja al final">
                  <span className="inline-flex items-baseline gap-1.5"><Cifra valor={acumuladoFinalActual} color="grafito" vacio="0" /> → <Cifra valor={acumuladoFinalPropuesta} vacio="0" /></span>
                </LineaGuia>
                {conflictos > 0 && <Nota etiqueta="Ojo:">{conflictos} celda(s) cambiaron en el flujo después de proponerse; quedarán con lo propuesto.</Nota>}
              </>
            ) : (
              <p className="m-0 text-[17px]">El flujo de caja no cambia. La propuesta queda en el historial.</p>
            )}
            <Campo as="textarea" rows={3} etiqueta="Comentario (opcional)" value={comentarioCierre} onChange={e => setComentarioCierre(e.target.value)} />
          </ModalCuaderno>
        );
      })()}

      {showModalSaldo && (
        <ModalSaldo saldo={saldoBanco} onSave={handleSaldoBanco} onClose={() => setShowModalSaldo(false)}/>
      )}
    </div>
  );
}
