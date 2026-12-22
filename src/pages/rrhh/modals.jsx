import { useState, useEffect, useCallback, useRef } from 'react';
import { db, storage } from '../../lib/firebase';
import { useEmpresa } from "../../lib/useEmpresa";
import { collection, getDocs, addDoc, updateDoc, deleteDoc, doc, query, orderBy, where, serverTimestamp } from 'firebase/firestore';
import { ref, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage';
import * as Shared from './shared';
import { useItemsPago, colorDe, grupoDe, snapshotItem } from './itemsPago';
import * as Calc from './calculo';
import * as PDFs from './pdfs';
import { useContextoPeriodo, extrasDelPeriodo, liquidacionDuplicada, snapshotCentroCosto, finiquitoDuplicado } from './periodo';
import { hoyISO, sumarDias } from '../../lib/fechas';
import { claveOperador } from '../../lib/credencialesQR';
import { buscarTrabajadorPorRut, fetchTrabajadores } from '../../lib/trabajadores';
import { aplicarAnexo, prorrogasDe } from './anexos';
import { useVacaciones, resumenVacaciones } from './vacaciones';

import { Cifra } from '../finanzas/cuaderno';
const {
  inp, AREAS, AFPS, ISAPRES, TIPOS_CONTRATO, JORNADAS,
  CAUSALES_TERMINO, TIPOS_PERIODO, MESES, IMM_2026, IMM_2024,
  TASAS, TASAS_AFP, TIPOS_ANEXO, ESTADOS_DIA, UTM_DEFAULT, COLORES_AREA,
  REGIONES_COMUNAS, REGIONES, PdfPreviewModal,
  BANCOS_CHILE, TIPOS_CUENTA_BANCO,
} = Shared;

const {
  calcularLiquidacion, calcularLiquidacionConIUT, calcularFiniquito,
  calcularAntiguedad, labelPeriodo, diasDelMes, analizarDia,
  alertaVencimiento, exportarAsistenciaCSV, horasOrdinariasSemanales,
  valorHoraExtra,
} = Calc;

const {
  generarPDFContrato, generarPDFLiquidacion, generarPDFFiniquito,
  generarPDFAnexo, generarCertificadoAnual,
} = PDFs;

// ─── Helpers UI ───────────────────────────────────────────────────────────────

const formatCLP = (val) => {
  if (val === undefined || val === null || val === '') return '';
  const num = parseInt(String(val).replace(/\D/g, ''), 10);
  if (isNaN(num)) return '';
  return num.toLocaleString('es-CL');
};

const parseCLP = (val) => {
  return String(val).replace(/\D/g, '');
};

function Modal({ isOpen, onClose, title, subtitle, children, maxWidth = 'max-w-2xl' }) {
  useEffect(() => {
    if (isOpen) document.body.style.overflow = 'hidden';
    else document.body.style.overflow = '';
    return () => { document.body.style.overflow = ''; };
  }, [isOpen]);
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center p-4 pt-10 overflow-y-auto">
      <div className="fixed inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={onClose} />
      <div className={`relative bg-cuaderno-hoja rounded-md w-full ${maxWidth} mb-10`}
        style={{ boxShadow: 'none' }}>
        <div className="px-6 py-5 border-b border-cuaderno-renglon flex items-center justify-between"
          style={{ background: '#F5F8EF', borderRadius: '16px 16px 0 0' }}>
          <div>
            <h2 className="font-ligada font-light text-[21px] leading-[1.55] text-cuaderno-tinta">{title}</h2>
            {subtitle && <p className="text-[14px] text-cuaderno-grafito mt-0.5">{subtitle}</p>}
          </div>
          <button onClick={onClose}
            className="w-8 h-8 rounded-md bg-cuaderno-hoja hover:bg-cuaderno-hoja flex items-center justify-center text-cuaderno-grafito hover:text-cuaderno-tinta transition-all">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

function Field({ label, children, required }) {
  return (
    <div>
      <label className="block text-[14px] text-cuaderno-grafito mb-1.5">
        {label}{required && <span className="text-cuaderno-roja ml-0.5">*</span>}
      </label>
      {children}
    </div>
  );
}

function Divider({ label }) {
  return (
    <div className="flex items-center gap-3 my-1">
      <div className="flex-1 h-px bg-cuaderno-papel" />
      <span className="text-[13px] text-cuaderno-grafito ">{label}</span>
      <div className="flex-1 h-px bg-cuaderno-papel" />
    </div>
  );
}

function SaveBtn({ saving, label = 'Guardar', onClick }) {
  return (
    <button onClick={onClick} disabled={saving}
      className="inline-flex items-center justify-center gap-2 min-h-[44px] px-[18px] rounded-md border-[1.5px] border-cuaderno-tinta bg-cuaderno-tinta text-cuaderno-hoja text-[18px] hover:bg-cuaderno-tinta/90 disabled:opacity-50">
      {saving ? 'Guardando…' : label}
    </button>
  );
}

function CancelBtn({ onClose }) {
  return (
    <button onClick={onClose}
      className="px-5 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md transition-colors">
      Cancelar
    </button>
  );
}

// ─── TrabajadorModal ──────────────────────────────────────────────────────────

function TrabajadorModal({ isOpen, onClose, editData, onSaved }) {
  const { empresaId, empresa, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const empty = {
    nombre: '', apellidoPaterno: '', apellidoMaterno: '',
    rut: '', fechaNacimiento: '', nacionalidad: 'Chilena',
    sexo: '', estadoCivil: '', profesion: '', nivelEducacional: '',
    // Domicilio desglosado: la carta certificada del Art. 162 se envía al
    // domicilio registrado, y para eso hace falta calle, número y depto por
    // separado, no un solo texto. `direccion` se sigue componiendo al guardar
    // para no romper lo que ya lo lee.
    direccion: '', direccionCalle: '', direccionNumero: '', direccionDepto: '',
    comuna: '', region: '', ciudad: '',
    codigoPais: '+56', telefono: '', telefonoAlternativo: '', email: '', emailPersonal: '',
    contactoEmergencia: '', telefonoEmergencia: '',
    tallaChaleco: '', numeroCalzado: '',
    empresa: empresa?.nombre || '', area: '', subArea: '', cargo: '', fechaIngreso: '',
    sucursal: '', jefeDirecto: '', rutJefeDirecto: '', sindicato: '',
    // Jefatura por referencia. `jefeDirecto` / `rutJefeDirecto` se mantienen
    // como texto porque los PDF de contrato ya los imprimen, pero el
    // organigrama se arma con `jefeDirectoId`: un nombre escrito a mano no
    // permite saber si "J. Pérez" y "Juan Pérez Soto" son la misma persona.
    // Al elegir un jefe se escriben los tres campos a la vez.
    jefeDirectoId: '',
    // Banda salarial a la que pertenece el cargo (colección bandas_salariales)
    bandaSalarialId: '',
    calificacionManoObra: '', origenTrabajador: '', tipoManoObra: '',
    // Centro de costo: se guarda el CÓDIGO como clave estable y el nombre para
    // mostrar. Antes no había forma de asignarlo desde la interfaz — solo
    // llegaba por importación de nómina — y Organización contaba cero en todos.
    centroCosto: '', centroCostoNombre: '',
    afp: '', prevision: 'FONASA', isapre: '', planIsapre: '',
    afpDescuentoAdicional: '',
    apvMonto: '', apvRegimen: 'B', apvInstitucion: '',
    // Previred declara estos tres campos (posiciones 14, 18 y 19 del archivo) y
    // hasta ahora los mandaba siempre en cero porque no existían en ninguna parte.
    tramoAsignacion: '', cargas: '', cargasMaternales: '', cargasInvalidez: '',
    // Datos de pago: el Archivo de Pago lee banco y nroCuenta, pero no había
    // dónde cargarlos desde la interfaz. Solo llegaban por importación.
    banco: '', tipoCuenta: 'Cuenta Corriente', nroCuenta: '',
    // Anticipo (quincena) pactado al contratar: se paga todos los meses por el
    // mismo monto salvo excepciones. Vive en el trabajador y no en el contrato
    // porque no es cláusula contractual — ajustarlo no debe requerir un anexo.
    // Cada liquidación lo copia como valor inicial y ahí queda editable.
    anticipoRecurrente: '', glosaAnticipoRecurrente: 'Anticipo quincena',
    esPensionado: false,
    estado: 'activo', observaciones: '',
    // Campos WorkFleet
    tipo: 'OPERADOR', esSurtidor: false, projectId: null,
  };
  const [form,    setForm]    = useState(empty);
  // Ficha existente abierta al detectar el RUT repetido: el guardado la edita.
  const [fichaAbierta, setFichaAbierta] = useState(null);
  const editId = editData?.id || fichaAbierta;
  const [centrosCosto, setCentrosCosto] = useState([]);
  const [tab, setTab] = useState('persona');

  useEffect(() => {
    if (!isOpen || !empresaId) return;
    getDocs(collection(db, 'empresas', empresaId, 'centros_costo'))
      .then(snap => setCentrosCosto(
        snap.docs.map(d => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (a.codigo || '').localeCompare(b.codigo || ''))
      ))
      .catch(() => {});
  }, [isOpen, empresaId]);
  const [saving,  setSaving]  = useState(false);
  const [cargos,  setCargos]  = useState([]);  // desde bandas_salariales
  const [bandas,  setBandas]  = useState([]);  // bandas completas, para asignar
  const [posiblesJefes, setPosiblesJefes] = useState([]);
  const [isCustomCargo, setIsCustomCargo] = useState(false);

  // Cargar bandas salariales (que hacen de catálogo de cargos) al abrir
  useEffect(() => {
    if (!isOpen || !empresaId) return;
    getDocs(collection(db, 'empresas', empresaId, 'bandas_salariales'))
      .then(snap => {
        const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        setBandas(docs.sort((a, b) =>
          (a.nivel || '').localeCompare(b.nivel || '') ||
          (a.cargo || '').localeCompare(b.cargo || '')
        ));
        setCargos([...new Set(docs.map(b => b.cargo).filter(Boolean))].sort());
      })
      .catch(() => { setBandas([]); setCargos([]); });
  }, [isOpen, empresaId]);

  // Cargar trabajadores activos para el selector de jefe directo.
  // Se excluye a la propia persona para que nadie sea su propio jefe.
  useEffect(() => {
    if (!isOpen || !empresaId) return;
    getDocs(collection(db, 'empresas', empresaId, 'trabajadores'))
      .then(snap => {
        const lista = snap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .filter(t => t.estado === 'activo' && t.id !== editData?.id)
          .sort((a, b) => (a.apellidoPaterno || '').localeCompare(b.apellidoPaterno || ''));
        setPosiblesJefes(lista);
      })
      .catch(() => setPosiblesJefes([]));
  }, [isOpen, empresaId, editData?.id]);

  const nombreCompletoDe = (t) =>
    [t?.nombre, t?.apellidoPaterno, t?.apellidoMaterno].filter(Boolean).join(' ');

  // Al elegir jefe desde la lista se escriben los tres campos: el id (que usa
  // el organigrama) y el nombre y rut en texto (que usan los PDF existentes).
  const seleccionarJefe = (jefeId) => {
    if (!jefeId) {
      setForm(f => ({ ...f, jefeDirectoId: '', jefeDirecto: '', rutJefeDirecto: '' }));
      return;
    }
    const j = posiblesJefes.find(p => p.id === jefeId);
    if (!j) return;
    setForm(f => ({
      ...f,
      jefeDirectoId:  j.id,
      jefeDirecto:    nombreCompletoDe(j),
      rutJefeDirecto: j.rut || '',
    }));
  };

  // Al elegir banda se sincroniza el cargo, porque la banda ES el catálogo
  // de cargos: dejar ambos sueltos permitiría un cargo que no calza con
  // ninguna banda y rompería el cálculo de posición en el rango.
  const seleccionarBanda = (bandaId) => {
    if (!bandaId) { setForm(f => ({ ...f, bandaSalarialId: '' })); return; }
    const b = bandas.find(x => x.id === bandaId);
    if (!b) return;
    setForm(f => ({
      ...f,
      bandaSalarialId: b.id,
      cargo: b.cargo || f.cargo,
      area:  b.area || f.area,
    }));
    setIsCustomCargo(false);
  };

  // 1. Inicializar el formulario solo al abrir/cerrar o cambiar editData
  useEffect(() => {
    if (isOpen) {
      if (editData) {
        const base = { ...empty, ...editData };
        // Las fichas importadas traen la dirección en un solo texto
        // ("RICARDO ALARCON 378, ANTILHUE"). Se desarma para poder editarla por
        // partes sin perder lo que ya estaba escrito.
        if (base.direccion && !base.direccionCalle) {
          const [via, ...resto] = String(base.direccion).split(',');
          const m = String(via).trim().match(/^(.*?)\s+(\S*\d\S*)$/);
          base.direccionCalle  = (m ? m[1] : String(via)).trim();
          base.direccionNumero = m ? m[2].trim() : '';
          base.direccionDepto  = resto.join(',').trim();
        }
        setForm(base);
      } else {
        setForm({ ...empty, empresa: empresa?.nombre || '' });
      }
    }
    setFichaAbierta(null);
    setTab('persona');
  }, [editData, isOpen]);

  // 2. Detectar si el cargo es personalizado (solo al abrir o cuando cargan los cargos de la DB)
  useEffect(() => {
    if (isOpen && editData) {
      const isCustom = editData.cargo && !cargos.includes(editData.cargo);
      setIsCustomCargo(!!isCustom);
    } else if (isOpen) {
      setIsCustomCargo(false);
    }
  }, [editData, cargos, isOpen]);

  // 3. Cargar la empresa por defecto si se obtiene el nombre después de abrir
  useEffect(() => {
    if (isOpen && !editData && empresa?.nombre && !form.empresa) {
      setForm(f => ({ ...f, empresa: empresa.nombre }));
    }
  }, [empresa, isOpen, editData]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const handleAddCustomCargo = async (customCargo) => {
    const trimmed = (customCargo || '').trim();
    if (!trimmed) return;
    
    if (!cargos.includes(trimmed)) {
      // Agregar localmente
      setCargos(prev => [...prev, trimmed].sort());
      
      // Guardar en Firestore en segundo plano
      try {
        await addDoc(collection(db, 'empresas', empresaId, 'bandas_salariales'), {
          nivel: 'N/A',
          cargo: trimmed,
          area: form.area || '',
          sueldoMin: 0,
          sueldoMax: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (e) {
        console.error('Error guardando cargo personalizado:', e);
      }
    }
    
    // Asignar al formulario y desactivar el modo personalizado para mostrar el dropdown
    set('cargo', trimmed);
    setIsCustomCargo(false);
  };

  // ── Helpers de validación/formato ──
  function soloLetras(v) {
    return v.replace(/[^a-záéíóúüñA-ZÁÉÍÓÚÜÑ\s'-]/g, '');
  }

  function formatRut(v) {
    // Permite solo dígitos y k/K, aplica formato xx.xxx.xxx-x
    const limpio = v.replace(/[^0-9kK]/g, '').toUpperCase();
    if (limpio.length <= 1) return limpio;
    const cuerpo = limpio.slice(0, -1);
    const dv     = limpio.slice(-1);
    const miles  = cuerpo.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `${miles}-${dv}`;
  }

  function soloTelefono(v) {
    return v.replace(/[^0-9]/g, '').slice(0, 11);
  }

  const comunasDeRegion = form.region ? (REGIONES_COMUNAS[form.region] || []) : [];

  const handleSave = async () => {
    if (!form.nombre || !form.apellidoPaterno || !form.rut) {
      alert('Nombre, apellido paterno y RUT son obligatorios.'); return;
    }
    // Maestro de trabajadores: una ficha por RUT. Si ya hay otra con este RUT
    // (también finiquitada: una recontratación reabre la misma ficha) no se
    // crea una segunda; se ofrece abrir la existente.
    try {
      const lista = await fetchTrabajadores(empresaId);
      const choque = buscarTrabajadorPorRut(lista.filter(t => t.id !== editId), form.rut);
      if (choque) {
        const nombre = [choque.nombre || choque.nombres, choque.apellidoPaterno, choque.apellidoMaterno].filter(Boolean).join(' ');
        const abrir = window.confirm(`Ya existe una ficha con el RUT ${choque.rut}: ${nombre || '(sin nombre)'} (estado ${choque.estado || 'activo'}).\n\nNo se crea otra ficha para la misma persona. ¿Abrir la ficha existente para editarla?`);
        if (abrir) { setFichaAbierta(choque.id); setForm({ ...empty, ...choque }); setTab('persona'); }
        return;
      }
    } catch (e) {
      alert('No se pudo verificar si el RUT ya existe: ' + (e?.message || e)); return;
    }
    setSaving(true);
    try {
      const telefonoCompleto = form.telefono ? `${form.codigoPais}${form.telefono}` : '';
      // `direccion` se mantiene como texto compuesto porque lo leen los PDFs de
      // contrato y finiquito; las partes quedan guardadas aparte para la carta
      // certificada y para poder editarlas sin ambigüedad.
      const direccionCompuesta = [
        [form.direccionCalle, form.direccionNumero].filter(Boolean).join(' '),
        form.direccionDepto,
      ].filter(Boolean).join(', ') || form.direccion || '';

      const payload = {
        ...form,
        telefono:    telefonoCompleto,
        direccion:   direccionCompuesta,
        // Campos compatibles con WorkFleet/Payroll
        tipo:        form.tipo        || 'OPERADOR',
        esSurtidor:  form.esSurtidor  || false,
        projectId:   form.projectId   || null,
        updatedAt:   serverTimestamp(),
      };

      // Si se ingresó un cargo personalizado que no existe en el sistema, crearlo en la DB
      if (form.cargo && form.cargo.trim() && !cargos.includes(form.cargo.trim())) {
        await addDoc(collection(db, 'empresas', empresaId, 'bandas_salariales'), {
          nivel: 'N/A',
          cargo: form.cargo.trim(),
          area: form.area || '',
          sueldoMin: 0,
          sueldoMax: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (editId) {
        await updateDoc(doc(db, 'empresas', empresaId, 'trabajadores', editId), payload);
        
        // Propagate state to linked user accounts
        const stateToSync = form.estado || 'activo';
        if (form.portalUid) {
          try {
            await updateDoc(doc(db, 'users', form.portalUid), { estado: stateToSync, updatedAt: serverTimestamp() });
            await updateDoc(doc(db, 'empresas', empresaId, 'users', form.portalUid), { estado: stateToSync, updatedAt: serverTimestamp() });
          } catch (e) {
            console.warn('Could not sync user status in users subcollection:', e.message);
          }
        }
        if (form.email) {
          const u = form.email.split('@')[0].toLowerCase().trim();
          try {
            await updateDoc(doc(db, 'usuarios', u), { estado: stateToSync, updatedAt: serverTimestamp() });
          } catch (e) {
            console.warn('Could not sync user status in documents usuarios collection:', e.message);
          }
        }
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'trabajadores'), { ...payload, createdAt: serverTimestamp() });
      }
      onSaved?.(); onClose();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };

  // Códigos de país más comunes
  const CODIGOS_PAIS = ['+56', '+54', '+55', '+51', '+57', '+58', '+591', '+593', '+595', '+598', '+1', '+34', '+52'];

  return (
    <Modal isOpen={isOpen} onClose={onClose}
      title={editId ? 'Editar Trabajador' : 'Nuevo Trabajador'}
      subtitle="Registro de personal · Código del Trabajo"
      maxWidth="max-w-3xl">

      {/* Pestañas — misma división que usa Talana: los datos personales y la
          previsión acompañan a la persona; el contrato es una relación aparte. */}
      <div className="flex border-b border-cuaderno-renglon mb-5 -mt-1 overflow-x-auto">
        {[
          ['persona',   'Persona'],
          ['laboral',   'Laboral'],
          ['prevision', 'Previsión'],
          ['familia',   'Grupo familiar'],
        ].map(([k, label]) => (
          <button key={k} type="button" onClick={() => setTab(k)}
            className={`px-4 py-2.5 text-[16px] whitespace-nowrap transition-colors border-b-2 -mb-px ${
              tab === k ? 'text-cuaderno-tinta border-cuaderno-tinta' : 'text-cuaderno-grafito border-transparent hover:text-cuaderno-tinta'}`}>
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-5" style={{ display: tab === 'persona' ? 'block' : 'none' }}>

        <Divider label="Identificación" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Nombre" required>
            <input className={inp}
              value={form.nombre}
              onChange={e => set('nombre', soloLetras(e.target.value))}
              placeholder="Nombre(s)" />
          </Field>
          <Field label="Apellido paterno" required>
            <input className={inp}
              value={form.apellidoPaterno}
              onChange={e => set('apellidoPaterno', soloLetras(e.target.value))}
              placeholder="Apellido paterno" />
          </Field>
          <Field label="Apellido materno">
            <input className={inp}
              value={form.apellidoMaterno}
              onChange={e => set('apellidoMaterno', soloLetras(e.target.value))}
              placeholder="Apellido materno" />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="RUT" required>
            <input className={inp}
              value={form.rut}
              onChange={e => set('rut', formatRut(e.target.value))}
              placeholder="12.345.678-9"
              maxLength={12} />
          </Field>
          <Field label="Fecha de nacimiento">
            <input type="date" className={inp} value={form.fechaNacimiento} onChange={e => set('fechaNacimiento', e.target.value)} />
          </Field>
          <Field label="Nacionalidad">
            <input className={inp} value={form.nacionalidad} onChange={e => set('nacionalidad', e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <Field label="Sexo">
            <select className={inp} value={form.sexo || ''} onChange={e => set('sexo', e.target.value)}>
              <option value="">Seleccionar…</option>
              <option value="masculino">Masculino</option>
              <option value="femenino">Femenino</option>
            </select>
          </Field>
          <Field label="Estado civil">
            <select className={inp} value={form.estadoCivil || ''} onChange={e => set('estadoCivil', e.target.value)}>
              <option value="">Seleccionar…</option>
              {['Soltero','Casado','Conviviente civil','Separado','Divorciado','Viudo'].map(x => <option key={x}>{x}</option>)}
            </select>
          </Field>
          <Field label="Profesión">
            <input className={inp} value={form.profesion || ''} onChange={e => set('profesion', e.target.value)} placeholder="Ej: Ingeniero Civil" />
          </Field>
          <Field label="Nivel educacional">
            <select className={inp} value={form.nivelEducacional || ''} onChange={e => set('nivelEducacional', e.target.value)}>
              <option value="">Seleccionar…</option>
              {['Básica Incompleta','Básica Completa','Media Incompleta','Media Completa',
                'Técnica Incompleta','Técnica Completa','Universitaria Incompleta','Universitaria Completa','Postgrado']
                .map(x => <option key={x}>{x}</option>)}
            </select>
          </Field>
        </div>

        <Divider label="Domicilio" />
        <p className="text-[14px] text-cuaderno-grafito -mt-2">
          La carta de aviso de término del Art. 162 se envía a este domicilio. Manténlo actualizado.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <div className="sm:col-span-2">
            <Field label="Calle">
              <input className={inp} value={form.direccionCalle || ''} onChange={e => set('direccionCalle', e.target.value)} placeholder="Av. Patricio Lynch" />
            </Field>
          </div>
          <Field label="Número">
            <input className={inp} value={form.direccionNumero || ''} onChange={e => set('direccionNumero', e.target.value)} placeholder="950" />
          </Field>
          <Field label="Depto / casa">
            <input className={inp} value={form.direccionDepto || ''} onChange={e => set('direccionDepto', e.target.value)} placeholder="Dpto C22" />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Ciudad">
            <input className={inp} value={form.ciudad || ''} onChange={e => set('ciudad', e.target.value)} placeholder="Valdivia" />
          </Field>
          <Field label="Región">
            <select className={inp} value={form.region} onChange={e => { set('region', e.target.value); set('comuna', ''); }}>
              <option value="">Seleccionar región…</option>
              {REGIONES.map(r => <option key={r}>{r}</option>)}
            </select>
          </Field>
          <Field label="Comuna">
            <select className={inp} value={form.comuna} onChange={e => set('comuna', e.target.value)} disabled={!form.region}>
              <option value="">{form.region ? 'Seleccionar comuna…' : 'Primero elige región'}</option>
              {comunasDeRegion.map(c => <option key={c}>{c}</option>)}
            </select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Teléfono">
            <div className="flex" style={{border:'2px solid #C9D6E6',borderRadius:8,overflow:'hidden',background:'#F5F8EF',transition:'border-color 0.15s'}}
              onFocusCapture={e=>e.currentTarget.style.borderColor='#1F2B45'}
              onBlurCapture={e=>e.currentTarget.style.borderColor='#C9D6E6'}>
              <select
                style={{width:72,flexShrink:0,border:'none',outline:'none',background:'transparent',fontSize:16,fontWeight:400,color:'#1F2B45',padding:'0 4px 0 8px',borderRight:'1px solid #C9D6E6',cursor:'pointer'}}
                value={form.codigoPais || '+56'}
                onChange={e => set('codigoPais', e.target.value)}>
                {CODIGOS_PAIS.map(c => <option key={c}>{c}</option>)}
              </select>
              <input
                style={{flex:1,border:'none',outline:'none',padding:'8px 10px',fontSize:14,background:'#F5F8EF',minWidth:0}}
                value={form.telefono}
                onChange={e => set('telefono', soloTelefono(e.target.value))}
                placeholder="9 1234 5678"
                inputMode="numeric" />
            </div>
          </Field>
          <Field label="Email">
            <input type="email" className={inp} value={form.email} onChange={e => set('email', e.target.value)} placeholder="correo@ejemplo.cl" />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Teléfono alternativo">
            <input className={inp} value={form.telefonoAlternativo || ''} onChange={e => set('telefonoAlternativo', e.target.value)} placeholder="Otro contacto" />
          </Field>
          <Field label="Email personal">
            <input type="email" className={inp} value={form.emailPersonal || ''} onChange={e => set('emailPersonal', e.target.value)} placeholder="personal@gmail.com" />
          </Field>
        </div>

        <Divider label="Emergencia y EPP" />
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          <div className="sm:col-span-2">
            <Field label="Contacto de emergencia">
              <input className={inp} value={form.contactoEmergencia || ''} onChange={e => set('contactoEmergencia', e.target.value)} placeholder="Nombre y parentesco" />
            </Field>
          </div>
          <Field label="Teléfono de emergencia">
            <input className={inp} value={form.telefonoEmergencia || ''} onChange={e => set('telefonoEmergencia', e.target.value)} placeholder="9 1234 5678" />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Talla chaleco">
              <input className={inp} value={form.tallaChaleco || ''} onChange={e => set('tallaChaleco', e.target.value.toUpperCase())} placeholder="M" />
            </Field>
            <Field label="N° calzado">
              <input className={inp} value={form.numeroCalzado || ''} onChange={e => set('numeroCalzado', e.target.value)} placeholder="41" />
            </Field>
          </div>
        </div>
      </div>

      {/* ── LABORAL ── */}
      <div className="space-y-5" style={{ display: tab === 'laboral' ? 'block' : 'none' }}>

        <Divider label="Datos laborales" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Empresa">
            <select className={inp} value={form.empresa} onChange={e => set('empresa', e.target.value)}>
              <option value="">Seleccionar…</option>
              {EMPRESAS.map(e => <option key={e}>{e}</option>)}
            </select>
          </Field>
          <Field label="Área">
            <select className={inp} value={form.area} onChange={e => set('area', e.target.value)}>
              <option value="">Seleccionar…</option>
              {AREAS.map(a => <option key={a}>{a}</option>)}
            </select>
          </Field>
          <Field label="Centro de costo">
            <select className={inp}
              value={form.centroCosto || ''}
              onChange={e => {
                const cc = centrosCosto.find(c => c.codigo === e.target.value);
                setForm(f => ({
                  ...f,
                  centroCosto: e.target.value,
                  centroCostoNombre: cc?.nombre || '',
                }));
              }}>
              <option value="">Sin asignar</option>
              {centrosCosto.map(c => (
                <option key={c.id} value={c.codigo}>{c.codigo} · {c.nombre}</option>
              ))}
              {/* Valor heredado de una importación que no calza con ningún centro
                  actual: se conserva visible para no perderlo en silencio. */}
              {form.centroCosto && !centrosCosto.some(c => c.codigo === form.centroCosto) && (
                <option value={form.centroCosto}>{form.centroCosto} (no registrado)</option>
              )}
            </select>
            {centrosCosto.length === 0 && (
              <p className="text-[14px] text-cuaderno-grafito mt-1">
                No hay centros de costo creados. Se crean en Organización.
              </p>
            )}
          </Field>
          <Field label="Cargo">
            <select className={inp}
              value={isCustomCargo ? '__otro__' : form.cargo}
              onChange={e => {
                if (e.target.value === '__otro__') {
                  setIsCustomCargo(true);
                  set('cargo', '');
                } else {
                  setIsCustomCargo(false);
                  set('cargo', e.target.value);
                }
              }}>
              <option value="">Seleccionar cargo…</option>
              {cargos.map(c => <option key={c}>{c}</option>)}
              <option value="__otro__">Otro (escribir)</option>
            </select>
            {isCustomCargo && (
              <div className="flex gap-2 mt-1.5">
                <input className={inp + ' flex-1'} placeholder="Escribe el cargo"
                  value={form.cargo}
                  onChange={e => set('cargo', e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomCargo(form.cargo);
                    }
                  }}
                  autoFocus />
                <button type="button"
                  onClick={() => handleAddCustomCargo(form.cargo)}
                  className="px-3 py-2 bg-cuaderno-tinta text-cuaderno-hoja rounded-md text-[14px] hover:bg-cuaderno-tinta transition-colors flex items-center justify-center">
                  Agregar
                </button>
              </div>
            )}
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Fecha de ingreso">
            <input type="date" className={inp} value={form.fechaIngreso} onChange={e => set('fechaIngreso', e.target.value)} />
          </Field>
          <Field label="Estado">
            <select className={inp} value={form.estado} onChange={e => set('estado', e.target.value)}>
              {['activo', 'inactivo', 'finiquitado'].map(s => (
                <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>
              ))}
            </select>
          </Field>
        </div>

        <Divider label="Estructura y reporte" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Sub-área / Gerencia 2">
            <input className={inp} value={form.subArea || ''} onChange={e => set('subArea', e.target.value)} placeholder="Opcional" />
          </Field>
          <Field label="Sucursal">
            <input className={inp} value={form.sucursal || ''} onChange={e => set('sucursal', e.target.value)} placeholder="Ej: Nuevo Cobre" />
          </Field>
          <Field label="Sindicato">
            <input className={inp} value={form.sindicato || ''} onChange={e => set('sindicato', e.target.value)} placeholder="Si corresponde" />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Jefe directo">
            <select className={inp} value={form.jefeDirectoId || ''}
              onChange={e => seleccionarJefe(e.target.value)}>
              <option value="">Sin jefe directo (nivel superior)</option>
              {posiblesJefes.map(j => (
                <option key={j.id} value={j.id}>
                  {nombreCompletoDe(j)}{j.cargo ? ` — ${j.cargo}` : ''}
                </option>
              ))}
            </select>
            {/* Fichas antiguas traen el jefe escrito a mano y sin vínculo.
                Se muestra para que se note que hay que reasignarlo. */}
            {!form.jefeDirectoId && form.jefeDirecto && (
              <p className="text-[14px] text-cuaderno-margen mt-1.5">
                Registrado como texto: “{form.jefeDirecto}”. Selecciónalo de la
                lista para que aparezca en el organigrama.
              </p>
            )}
          </Field>
          <Field label="RUT del jefe">
            <input className={inp} value={form.rutJefeDirecto || ''}
              onChange={e => set('rutJefeDirecto', formatRut(e.target.value))}
              placeholder="12.345.678-9" maxLength={12}
              readOnly={!!form.jefeDirectoId} />
            {form.jefeDirectoId && (
              <p className="text-[14px] text-cuaderno-grafito mt-1.5">Se completa desde la ficha del jefe.</p>
            )}
          </Field>
        </div>

        <Divider label="Banda salarial" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Banda asignada">
            <select className={inp} value={form.bandaSalarialId || ''}
              onChange={e => seleccionarBanda(e.target.value)}>
              <option value="">Sin banda asignada</option>
              {bandas.map(b => (
                <option key={b.id} value={b.id}>
                  {b.nivel ? `${b.nivel} · ` : ''}{b.cargo}
                  {b.area ? ` (${b.area})` : ''}
                </option>
              ))}
            </select>
            {bandas.length === 0 && (
              <p className="text-[14px] text-cuaderno-grafito mt-1.5">
                Aún no hay bandas definidas. Créalas en Organización → Bandas salariales.
              </p>
            )}
          </Field>
          {(() => {
            const b = bandas.find(x => x.id === form.bandaSalarialId);
            if (!b) return <div />;
            const fmtM = n => `$${(n || 0).toLocaleString('es-CL')}`;
            return (
              <Field label="Rango de la banda">
                <div className="px-3.5 py-2.5 rounded-md bg-cuaderno-papel border border-cuaderno-columna">
                  <p className="text-[16px] text-cuaderno-tinta">
                    {fmtM(b.sueldoMin)} — {fmtM(b.sueldoMax)}
                  </p>
                  <p className="text-[14px] text-cuaderno-tinta mt-0.5">
                    Punto medio {fmtM(Math.round(((b.sueldoMin || 0) + (b.sueldoMax || 0)) / 2))}
                  </p>
                </div>
              </Field>
            );
          })()}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Mano de obra">
            <select className={inp} value={form.tipoManoObra || ''}
              onChange={e => {
                setForm(f => ({ ...f, tipoManoObra: e.target.value,
                  // `tipo` es el campo que consumen Payroll y Consolidado
                  tipo: e.target.value === 'INDIRECTO' ? 'GASTO_GENERAL' : 'OPERADOR' }));
              }}>
              <option value="">Seleccionar…</option>
              <option value="DIRECTO">Directa (MOD)</option>
              <option value="INDIRECTO">Indirecta (MOI)</option>
            </select>
          </Field>
          <Field label="Calificación">
            <select className={inp} value={form.calificacionManoObra || ''} onChange={e => set('calificacionManoObra', e.target.value)}>
              <option value="">Seleccionar…</option>
              <option>Calificada</option>
              <option>No Calificada</option>
            </select>
          </Field>
          <Field label="Origen">
            <select className={inp} value={form.origenTrabajador || ''} onChange={e => set('origenTrabajador', e.target.value)}>
              <option value="">Seleccionar…</option>
              <option>Local</option>
              <option>Externo</option>
            </select>
          </Field>
        </div>

        <Divider label="Datos de pago" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Banco">
            {/* Antes era texto libre. La nómina bancaria exige el código de
                banco de tres dígitos, y un nombre escrito a mano no se puede
                mapear: quien tuviera "BCO ESTADO" quedaba fuera del archivo.
                Un valor heredado que no esté en la tabla se conserva como
                opción para no perderlo en silencio. */}
            <select className={inp} value={form.banco || ''} onChange={e => set('banco', e.target.value)}>
              <option value="">Seleccionar…</option>
              {BANCOS_CHILE.map(b => <option key={b.codigo} value={b.nombre}>{b.nombre}</option>)}
              {form.banco && !BANCOS_CHILE.some(b => b.nombre === form.banco) && (
                <option value={form.banco}>{form.banco} (sin código — revisar)</option>
              )}
            </select>
          </Field>
          <Field label="Tipo de cuenta">
            <select className={inp} value={form.tipoCuenta || ''} onChange={e => set('tipoCuenta', e.target.value)}>
              <option value="">Seleccionar…</option>
              {Object.keys(TIPOS_CUENTA_BANCO).map(t => <option key={t}>{t}</option>)}
            </select>
          </Field>
          <Field label="N° de cuenta">
            <input className={inp} value={form.nroCuenta || ''}
              onChange={e => set('nroCuenta', e.target.value.replace(/\D/g, ''))}
              placeholder="Solo números" />
          </Field>
        </div>

        <Divider label="Anticipo recurrente (quincena)" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Monto mensual ($)">
            <input type="text" className={inp} value={formatCLP(form.anticipoRecurrente)}
              onChange={e => set('anticipoRecurrente', parseCLP(e.target.value))}
              placeholder="Ej: 400.000" />
            <p className="text-[14px] text-cuaderno-grafito mt-1 leading-snug">
              Es el monto acordado, no un anticipo. Para que se pague y se descuente hay que
              generarlo cada mes desde Anticipos, con un clic para toda la empresa.
            </p>
          </Field>
          <Field label="Glosa">
            <input className={inp} value={form.glosaAnticipoRecurrente || ''}
              onChange={e => set('glosaAnticipoRecurrente', e.target.value)}
              placeholder="Ej: Anticipo quincena" />
          </Field>
        </div>

        <Divider label="Feriado legal (vacaciones)" />
        <p className="text-[14px] text-cuaderno-grafito -mt-2 leading-snug">
          El saldo se calcula solo: saldo inicial + 15 días hábiles por año (más el progresivo) − vacaciones aprobadas.
          Si la persona venía de Talana, carga el saldo que tenía a una fecha de corte; sin él se asume que no
          tomó vacaciones antes de registrarlas en FleetCore.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Saldo inicial (días hábiles)">
            <input type="number" step="0.01" className={inp} value={form.vacSaldoInicial ?? ''}
              onChange={e => set('vacSaldoInicial', e.target.value)} placeholder="Ej: 12,5" />
          </Field>
          <Field label="A la fecha de corte">
            <input type="date" className={inp} value={form.vacFechaCorte || ''}
              onChange={e => set('vacFechaCorte', e.target.value)} />
          </Field>
          {/* Art. 68: valen hasta 10 años con empleadores anteriores, acreditados con certificado. */}
          <Field label="Años con empleadores anteriores">
            <input type="number" min="0" max="10" className={inp} value={form.aniosServicioPrevios ?? ''}
              onChange={e => set('aniosServicioPrevios', e.target.value)} placeholder="0" />
          </Field>
        </div>

        <Divider label="Observaciones" />
        <Field label="Observaciones">
          <textarea className={inp} rows={2} value={form.observaciones}
            onChange={e => set('observaciones', e.target.value)} placeholder="Notas adicionales (opcional)" />
        </Field>
      </div>

      {/* ── PREVISIÓN ── */}
      <div className="space-y-5" style={{ display: tab === 'prevision' ? 'block' : 'none' }}>

        <Divider label="Previsión y salud" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="AFP">
            <select className={inp} value={form.afp} onChange={e => set('afp', e.target.value)}>
              <option value="">Seleccionar…</option>
              {AFPS.map(a => <option key={a}>{a}</option>)}
            </select>
          </Field>
          <Field label="Previsión de salud">
            <select className={inp} value={form.prevision} onChange={e => { set('prevision', e.target.value); if (e.target.value !== 'Isapre') { set('isapre', ''); set('planIsapre', ''); } }}>
              <option>FONASA</option>
              <option>Isapre</option>
            </select>
          </Field>
          {form.prevision === 'Isapre' && (
            <Field label="Isapre">
              <select className={inp} value={form.isapre} onChange={e => set('isapre', e.target.value)}>
                <option value="">Seleccionar…</option>
                {ISAPRES.map(i => <option key={i}>{i}</option>)}
              </select>
            </Field>
          )}
        </div>
        {form.prevision === 'Isapre' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Plan de Isapre">
              <input className={inp} value={form.planIsapre || ''}
                onChange={e => set('planIsapre', e.target.value)}
                placeholder="Ej: 4,0241 UF" />
            </Field>
            {/* Previred exige el N° de contrato con la isapre (campo 76). */}
            <Field label="N° de FUN (contrato isapre)">
              <input className={inp} value={form.numeroFUN || ''} maxLength={16}
                onChange={e => set('numeroFUN', e.target.value.trim())} />
            </Field>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="% descuento adicional AFP">
            <input className={inp} value={form.afpDescuentoAdicional || ''}
              onChange={e => set('afpDescuentoAdicional', e.target.value.replace(/[^\d.,]/g, ''))}
              placeholder="Ej: 2" />
          </Field>
        </div>

        <Divider label="APV — Ahorro Previsional Voluntario" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Monto mensual">
            <input className={inp} value={form.apvMonto || ''}
              onChange={e => set('apvMonto', e.target.value.replace(/\D/g, ''))}
              placeholder="0" inputMode="numeric" />
          </Field>
          <Field label="Régimen">
            <select className={inp} value={form.apvRegimen || 'B'} onChange={e => set('apvRegimen', e.target.value)}>
              <option value="A">A — bonificación fiscal 15%</option>
              <option value="B">B — rebaja la base del impuesto</option>
            </select>
          </Field>
          <Field label="Institución">
            <input className={inp} value={form.apvInstitucion || ''}
              onChange={e => set('apvInstitucion', e.target.value)}
              placeholder="Ej: Habitat" />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Solo si la institución del APV no es una AFP: código de 3 dígitos
              de la tabla 11 de Previred (ej. 237 Fintual, 222 Banchile). */}
          <Field label="Código Previred institución APV (si no es AFP)">
            <input className={inp} value={form.apvCodigoInstitucion || ''} maxLength={3} placeholder="Ej: 237"
              onChange={e => set('apvCodigoInstitucion', e.target.value.replace(/\D/g, ''))} />
          </Field>
          {/* Ahorro voluntario en la AFP (no previsional): sale del líquido, no
              rebaja impuesto y va al campo 30 de Previred. */}
          <Field label="Cuenta 2 AFP mensual ($)">
            <input className={inp} value={form.cuenta2AFP || ''}
              onChange={e => set('cuenta2AFP', e.target.value.replace(/\D/g, ''))} placeholder="0" />
          </Field>
        </div>
        {parseInt(form.apvMonto) > 0 && (
          <p className="text-[14px] text-cuaderno-grafito leading-snug -mt-2">
            {form.apvRegimen === 'A'
              ? 'En régimen A el aporte se descuenta del líquido pero no rebaja el impuesto único: la franquicia llega como bonificación fiscal del 15% depositada en la cuenta.'
              : 'En régimen B el aporte rebaja la renta tributable, con tope de 50 UF mensuales, así que baja el impuesto único del mes.'}
          </p>
        )}
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input type="checkbox" className="mt-0.5 rounded" checked={form.esPensionado === true}
            onChange={e => set('esPensionado', e.target.checked)} />
          <span className="text-[14px] text-cuaderno-tinta">
            <b className="text-cuaderno-tinta">Trabajador pensionado.</b>{' '}
            Queda exento de cotización AFP, SIS y seguro de cesantía. Sigue cotizando salud.
          </span>
        </label>
        {form.esPensionado && (
          <label className="flex items-start gap-2.5 cursor-pointer ml-6">
            <input type="checkbox" className="mt-0.5 rounded" checked={form.pensionadoCotiza === true}
              onChange={e => set('pensionadoCotiza', e.target.checked)} />
            <span className="text-[14px] text-cuaderno-tinta">
              <b className="text-cuaderno-tinta">Sigue cotizando AFP.</b>{' '}
              Paga su cotización AFP, pero no SIS, seguro de cesantía ni aportes de la reforma (Previred tipo 1).
            </span>
          </label>
        )}
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input type="checkbox" className="mt-0.5 rounded" checked={form.afectoAFC === false}
            onChange={e => set('afectoAFC', e.target.checked ? false : true)} />
          <span className="text-[14px] text-cuaderno-tinta">
            <b className="text-cuaderno-tinta">No afecto a seguro de cesantía.</b>{' '}
            Ni el trabajador ni la empresa cotizan AFC (p. ej. contratos anteriores a octubre de 2002
            que no optaron). Úsalo solo si corresponde legalmente: por defecto todo dependiente cotiza.
          </span>
        </label>
      </div>

      {/* ── GRUPO FAMILIAR ── */}
      <div className="space-y-5" style={{ display: tab === 'familia' ? 'block' : 'none' }}>

        <Divider label="Asignación familiar" />
        <p className="text-[14px] text-cuaderno-grafito -mt-2 leading-snug">
          El archivo Previred declara el tramo y el número de cargas en las posiciones 14, 18 y 19.
          Hasta ahora se enviaban siempre en cero porque no había dónde registrarlos.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Tramo de asignación familiar">
            <select className={inp} value={form.tramoAsignacion || ''} onChange={e => set('tramoAsignacion', e.target.value)}>
              <option value="">Sin asignación / no acredita</option>
              <option value="A">Tramo A — renta más baja</option>
              <option value="B">Tramo B</option>
              <option value="C">Tramo C</option>
              <option value="D">Tramo D — sin derecho a monto</option>
            </select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Cargas simples">
            <input className={inp} value={form.cargas || ''}
              onChange={e => set('cargas', e.target.value.replace(/\D/g, ''))} placeholder="0" inputMode="numeric" />
          </Field>
          <Field label="Cargas maternales">
            <input className={inp} value={form.cargasMaternales || ''}
              onChange={e => set('cargasMaternales', e.target.value.replace(/\D/g, ''))} placeholder="0" inputMode="numeric" />
          </Field>
          <Field label="Cargas por invalidez">
            <input className={inp} value={form.cargasInvalidez || ''}
              onChange={e => set('cargasInvalidez', e.target.value.replace(/\D/g, ''))} placeholder="0" inputMode="numeric" />
          </Field>
        </div>
        <div className="rounded-md bg-cuaderno-papel border border-cuaderno-renglon px-4 py-3">
          <p className="text-[14px] text-cuaderno-grafito leading-snug">
            El tramo lo determina la renta del trabajador y lo acredita el IPS. Revísalo cada año:
            si el tramo está mal, la asignación familiar se paga por un monto que no corresponde
            y queda mal declarada en Previred.
          </p>
        </div>
      </div>

      <div className="space-y-5">
        <div className="flex justify-end gap-3 pt-2">
          <CancelBtn onClose={onClose} />
          <SaveBtn saving={saving} onClick={handleSave}
            label={editData ? 'Actualizar trabajador' : 'Registrar trabajador'} />
        </div>
      </div>
    </Modal>
  );
}

// ─── FichaTrabajador ──────────────────────────────────────────────────────────

function FichaTrabajador({ trabajador, onEdit, onClose, onVerPerfil = null }) {
  const { empresaId, empresa } = useEmpresa();
  const [contratos,     setContratos]     = useState([]);
  const [liquidaciones, setLiquidaciones] = useState([]);
  const [anexos,        setAnexos]        = useState([]);
  const [loading,       setLoading]       = useState(false);

  useEffect(() => {
    if (!empresaId) return;
    if (!trabajador) return;
    setLoading(true);
    Promise.all([
      getDocs(query(collection(db, 'empresas', empresaId, 'contratos'),      orderBy('createdAt', 'desc'))),
      getDocs(query(collection(db, 'empresas', empresaId, 'remuneraciones'), orderBy('createdAt', 'desc'))),
      getDocs(query(collection(db, 'empresas', empresaId, 'anexos'),         orderBy('createdAt', 'desc'))),
    ]).then(([cSnap, rSnap, aSnap]) => {
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => c.trabajadorId === trabajador.id));
      setLiquidaciones(rSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(l => l.trabajadorId === trabajador.id));
      setAnexos(aSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(a => a.trabajadorId === trabajador.id));
    }).catch(console.error).finally(() => setLoading(false));
  }, [trabajador]);

  if (!trabajador) return null;

  const contratoVigente = contratos.find(c => c.estado === 'vigente');
  const { anios, meses } = contratoVigente
    ? calcularAntiguedad(contratoVigente.fechaInicio, hoyISO())
    : { anios: 0, meses: 0 };

  const ini = `${trabajador.nombre?.[0] || ''}${trabajador.apellidoPaterno?.[0] || ''}`.toUpperCase();
  const nombreCompleto = `${trabajador.nombre} ${trabajador.apellidoPaterno} ${trabajador.apellidoMaterno || ''}`.trim();
  const estadoColor = {
    activo: 'bg-cuaderno-menta text-cuaderno-verde',
    inactivo: 'bg-cuaderno-papel text-cuaderno-grafito',
    finiquitado: 'bg-cuaderno-rosa text-cuaderno-roja',
  };
  const fmt = n => `$${(n || 0).toLocaleString('es-CL')}`;

  const totalLiquidaciones = liquidaciones.reduce((s, l) => {
    const c = contratos.find(c => c.id === l.contratoId) || contratoVigente;
    if (!c) return s;
    return s + (Calc.liquidacionDe(trabajador, c, l).liquido || 0);
  }, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-end">
      <div className="fixed inset-0 bg-cuaderno-tinta/30 backdrop-blur-sm" onClick={onClose} />
      <div className="relative h-full w-full max-w-md bg-cuaderno-hoja overflow-y-auto flex flex-col"
        style={{ boxShadow: 'none' }}>

        {/* Header */}
        <div className="px-6 py-6 flex-shrink-0"
          style={{ background: '#F5F8EF' }}>
          <div className="flex items-start justify-between mb-4">
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 rounded-md flex items-center justify-center text-cuaderno-tinta text-[20px] flex-shrink-0"
                style={{ background: 'transparent', border: '1px solid #A9C29C' }}>
                {ini}
              </div>
              <div>
                <h2 className="text-[18px] text-cuaderno-tinta leading-tight">{nombreCompleto}</h2>
                <p className="text-[14px] text-cuaderno-grafito mt-0.5">{trabajador.rut}</p>
                <span className={`inline-flex mt-1 text-[13px] px-2 py-0.5 rounded-full ${estadoColor[trabajador.estado || 'activo']}`}>
                  {trabajador.estado || 'activo'}
                </span>
              </div>
            </div>
            <button onClick={onClose}
              className="w-8 h-8 rounded-md bg-cuaderno-hoja hover:bg-cuaderno-hoja flex items-center justify-center text-cuaderno-grafito hover:text-cuaderno-tinta transition-all flex-shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              { label: 'Antigüedad',    value: `${anios}a ${meses}m` },
              { label: 'Contratos',     value: contratos.length },
              { label: 'Liquidaciones', value: liquidaciones.length },
            ].map(({ label, value }) => (
              <div key={label} className="rounded-md px-3 py-2 text-center"
                style={{ background: 'transparent' }}>
                <p className="text-[14px] text-cuaderno-tinta">{value}</p>
                <p className="text-[13px] text-cuaderno-grafito mt-0.5">{label}</p>
              </div>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="flex items-center justify-center flex-1 py-20">
            <div className="w-8 h-8 rounded-full animate-spin"
              style={{ border: '2px solid rgba(31,43,69,0.15)', borderTopColor: '#1F2B45' }} />
          </div>
        ) : (
          <div className="flex-1 p-6 space-y-5">

            <section>
              <p className="text-[13px] text-cuaderno-grafito mb-2">Datos personales</p>
              <div className="rounded-md border border-cuaderno-renglon divide-y divide-cuaderno-renglon">
                {[
                  ['Empresa',   trabajador.empresa],
                  ['Área',      trabajador.area],
                  ['Cargo',     trabajador.cargo || contratoVigente?.cargo],
                  ['Teléfono',  trabajador.telefono],
                  ['Email',     trabajador.email],
                  ['Dirección', trabajador.direccion ? `${trabajador.direccion}, ${trabajador.comuna || ''}` : null],
                  ['F. Ingreso',trabajador.fechaIngreso],
                  ['AFP',       trabajador.afp],
                  ['Previsión', trabajador.prevision === 'Isapre' ? `Isapre ${trabajador.isapre || ''}` : trabajador.prevision],
                ].filter(([, v]) => v).map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between px-3.5 py-2.5">
                    <span className="text-[14px] text-cuaderno-grafito ">{label}</span>
                    <span className="text-[14px] text-cuaderno-tinta text-right max-w-[60%] truncate">{value}</span>
                  </div>
                ))}
              </div>
            </section>

            {contratoVigente && (
              <section>
                <p className="text-[13px] text-cuaderno-grafito mb-2">Contrato vigente</p>
                <div className="rounded-md border border-cuaderno-columna bg-cuaderno-papel divide-y divide-cuaderno-columna">
                  {[
                    ['Tipo',       contratoVigente.tipoContrato],
                    ['Sueldo base',fmt(contratoVigente.sueldoBase)],
                    ['Jornada',    contratoVigente.jornada],
                    ['F. inicio',  contratoVigente.fechaInicio],
                    ['F. término', contratoVigente.fechaFin || 'Indefinido'],
                  ].filter(([, v]) => v).map(([label, value]) => {
                    const alerta = label === 'F. término' && contratoVigente.fechaFin
                      ? alertaVencimiento(contratoVigente.fechaFin) : null;
                    return (
                      <div key={label} className="flex items-center justify-between px-3.5 py-2.5">
                        <span className="text-[14px] text-cuaderno-grafito ">{label}</span>
                        <div className="flex items-center gap-2">
                          <span className="text-[14px] text-cuaderno-tinta">{value}</span>
                          {alerta && (
                            <span className={`text-[13px] px-1.5 py-0.5 rounded border ${alerta.color}`}>
                              {alerta.texto}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {liquidaciones.length > 0 && (
              <section>
                <p className="text-[13px] text-cuaderno-grafito mb-2">
                  Nómina <span className="normal-case ">({liquidaciones.length} liquidaciones)</span>
                </p>
                <div className="rounded-md border border-cuaderno-renglon bg-cuaderno-menta/60 divide-y divide-cuaderno-renglon">
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <span className="text-[14px] text-cuaderno-grafito ">Total líquido acumulado</span>
                    <span className="text-[16px] text-cuaderno-verde"><Cifra valor={totalLiquidaciones} escala="pesos" color="heredar" vacio="0" /></span>
                  </div>
                  {liquidaciones.slice(0, 3).map(l => {
                    const c = contratos.find(c => c.id === l.contratoId) || contratoVigente;
                    const calc = c ? Calc.liquidacionDe(trabajador, c, l) : null;
                    return (
                      <div key={l.id} className="flex items-center justify-between px-3.5 py-2">
                        <span className="text-[14px] text-cuaderno-grafito">{labelPeriodo(l)}</span>
                        <span className="text-[14px] text-cuaderno-tinta">{calc ? fmt(calc.liquido) : '—'}</span>
                      </div>
                    );
                  })}
                  {liquidaciones.length > 3 && (
                    <div className="px-3.5 py-2">
                      <p className="text-[14px] text-cuaderno-grafito">…y {liquidaciones.length - 3} más</p>
                    </div>
                  )}
                </div>
              </section>
            )}

            {anexos.length > 0 && (
              <section>
                <p className="text-[13px] text-cuaderno-grafito mb-2">
                  Anexos <span className="normal-case ">({anexos.length})</span>
                </p>
                <div className="rounded-md border border-cuaderno-renglon divide-y divide-cuaderno-renglon">
                  {anexos.slice(0, 4).map(a => {
                    const tipoLabel = TIPOS_ANEXO.find(t => t.value === a.tipo)?.label || a.tipo;
                    return (
                      <div key={a.id} className="flex items-center justify-between px-3.5 py-2.5">
                        <span className="text-[14px] text-cuaderno-tinta ">{tipoLabel}</span>
                        <span className="text-[14px] text-cuaderno-grafito">{a.fechaAnexo || '—'}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {trabajador.observaciones && (
              <section>
                <p className="text-[13px] text-cuaderno-grafito mb-2">Observaciones</p>
                <p className="text-[14px] text-cuaderno-tinta bg-cuaderno-papel rounded-md px-4 py-3 border border-cuaderno-renglon">
                  {trabajador.observaciones}
                </p>
              </section>
            )}
          </div>
        )}

        <div className="px-6 py-4 border-t border-cuaderno-renglon flex flex-col gap-2 flex-shrink-0 bg-cuaderno-papel/60">
          {onVerPerfil && (
            <button onClick={() => { onClose(); onVerPerfil(trabajador); }}
              className="w-full inline-flex items-center justify-center gap-2 min-h-[44px] px-[18px] rounded-md border-[1.5px] border-cuaderno-tinta bg-cuaderno-tinta text-cuaderno-hoja text-[18px] hover:bg-cuaderno-tinta/90">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
              Ver perfil completo
            </button>
          )}
          <div className="flex gap-2">
            <button onClick={onEdit}
              className="flex-1 py-2.5 text-cuaderno-tinta text-[16px] rounded-md transition-all active:scale-95 bg-cuaderno-separador hover:bg-cuaderno-separador">
              Editar datos
            </button>
            {contratoVigente && (
              <button onClick={() => generarPDFContrato(contratoVigente, trabajador)}
                className="px-4 py-2.5 bg-cuaderno-verde hover:bg-cuaderno-verde text-cuaderno-hoja text-[16px] rounded-md transition-colors">
                PDF
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── ContratoModal ────────────────────────────────────────────────────────────

function ContratoModal({ isOpen, onClose, editData, trabajadores, onSaved }) {
  const { empresaId, empresa, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const empty = {
    trabajadorId: '', tipoContrato: 'Indefinido', fechaInicio: '', fechaFin: '',
    // 40 hrs es la jornada pactada en la mayoría de los contratos de MPF (así
    // liquida Talana). El divisor de la hora extra sale de acá: con 42 la hora
    // extra se pagaba un 5% más baja.
    cargo: '', jornada: 'Completa (40 hrs)', gratificacion: 'legal', empresa: empresa?.nombre || '', sueldoBase: '',
    bonoColacion: '', bonoMovilizacion: '', estado: 'vigente', observaciones: '',
    // Jornada personalizada (cuando jornada === 'Otro')
    jornadaHorasSemanales: '', jornadaHoraEntrada: '', jornadaHoraSalida: '',
    jornadaDias: [], jornadaDescripcion: '',
  };
  const [form, setForm]     = useState(empty);
  const [saving, setSaving] = useState(false);

  // 1. Inicializar formulario al abrir o cambiar editData
  useEffect(() => {
    if (isOpen) {
      setForm(editData ? { ...empty, ...editData } : { ...empty, empresa: empresa?.nombre || '' });
    }
  }, [editData, isOpen]);

  // 2. Cargar empresa por defecto si se obtiene después de abrir
  useEffect(() => {
    if (isOpen && !editData && empresa?.nombre && !form.empresa) {
      setForm(f => ({ ...f, empresa: empresa.nombre }));
    }
  }, [empresa, isOpen, editData]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  // Al seleccionar trabajador, pre-rellenar datos desde su ficha
  const handleTrabajador = (tid) => {
    const t = (trabajadores || []).find(w => w.id === tid);
    setForm(f => ({
      ...f,
      trabajadorId: tid,
      cargo:   t?.cargo   || f.cargo,
      empresa: t?.empresa || f.empresa,
    }));
  };

  const handleSave = async () => {
    if (!form.trabajadorId || !form.fechaInicio || !form.sueldoBase) {
      alert('Trabajador, fecha de inicio y sueldo base son obligatorios.'); return;
    }
    setSaving(true);
    try {
      // Doble resguardo: aunque el formulario ya entra limpio, cualquier campo
      // que quede en `undefined` —una causal sin elegir, un monto vacío— hace
      // que updateDoc lance "Unsupported field value" y la pantalla solo diga
      // "Error". Por eso se filtra también acá.
      const payload = Object.fromEntries(
        Object.entries({ ...form, updatedAt: serverTimestamp() })
          .filter(([k, v]) => !k.startsWith('_') && v !== undefined)
      );
      if (editData?.id) {
        await updateDoc(doc(db, 'empresas', empresaId, 'contratos', editData.id), payload);
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'contratos'), { ...payload, createdAt: serverTimestamp() });
      }
      onSaved?.(); onClose();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose}
      title={editData ? 'Editar Contrato' : 'Nuevo Contrato'}
      subtitle="Art. 10 Código del Trabajo · Cláusulas mínimas"
      maxWidth="max-w-2xl">
      <div className="space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Trabajador" required>
            <select className={inp} value={form.trabajadorId} onChange={e => handleTrabajador(e.target.value)}>
              <option value="">Seleccionar trabajador…</option>
              {(trabajadores || []).sort((a, b) => a.apellidoPaterno?.localeCompare(b.apellidoPaterno)).map(t => (
                <option key={t.id} value={t.id}>{t.apellidoPaterno} {t.nombre} — {t.rut}</option>
              ))}
            </select>
          </Field>
          <Field label="Tipo de contrato">
            <select className={inp} value={form.tipoContrato} onChange={e => set('tipoContrato', e.target.value)}>
              {TIPOS_CONTRATO.map(t => <option key={t}>{t}</option>)}
            </select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Fecha de inicio" required>
            <input type="date" className={inp} value={form.fechaInicio} onChange={e => set('fechaInicio', e.target.value)} />
          </Field>
          <Field label={`Fecha de término ${(form.tipoContrato || '').toLowerCase().includes('indefinido') ? '(no aplica)' : ''}`}>
            <input type="date" className={inp} value={form.fechaFin}
              disabled={(form.tipoContrato || '').toLowerCase().includes('indefinido')}
              onChange={e => set('fechaFin', e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Cargo">
            <input className={inp} value={form.cargo} onChange={e => set('cargo', e.target.value)} placeholder="Cargo o función" />
          </Field>
          <Field label="Empresa">
            <select className={inp} value={form.empresa} onChange={e => set('empresa', e.target.value)}>
              <option value="">Seleccionar…</option>
              {EMPRESAS.map(e => <option key={e}>{e}</option>)}
            </select>
          </Field>
          <Field label="Jornada">
            <select className={inp} value={form.jornada} onChange={e => set('jornada', e.target.value)}>
              {JORNADAS.map(j => <option key={j}>{j}</option>)}
            </select>
          </Field>
        </div>

        {/* Turnos: la jornada excepcional (Art. 38) requiere resolución de la DT */}
        {String(form.jornada || '').startsWith('Turno') && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Horas semanales promedio del ciclo">
              <input type="number" step="0.5" className={inp} value={form.jornadaHorasSemanales || ''}
                onChange={e => set('jornadaHorasSemanales', e.target.value)} placeholder="Ej: 42" />
            </Field>
            {!String(form.jornada).includes('4x3') && (
              <Field label="Resolución DT jornada excepcional (N° y fecha)">
                <input className={inp} value={form.resolucionDT || ''}
                  onChange={e => set('resolucionDT', e.target.value)} placeholder="Ej: Exenta N° 1234 del 15/03/2026" />
              </Field>
            )}
          </div>
        )}
        {/* Ley 21.561: jornada máxima 42 hrs desde el 26-04-2026. Parcial: hasta 2/3 de la ordinaria (28 hrs). */}
        {/(44|45) hrs/.test(form.jornada || '') && (form.fechaInicio || '9999') >= '2026-04-26' && (
          <div className="bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-4 py-3 text-[14px] text-cuaderno-roja">
            Desde el 26 de abril de 2026 la jornada ordinaria máxima es de 42 horas (Ley 21.561). Un contrato
            nuevo de {String(form.jornada).match(/\d+/)?.[0]} horas tendría una cláusula ilegal.
          </div>
        )}
        {form.jornada === 'Parcial (30 hrs)' && (
          <div className="bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-4 py-3 text-[14px] text-cuaderno-margen">
            Con jornada ordinaria de 42 horas, la jornada parcial es de hasta 28 horas (dos tercios, Art. 40 bis).
            30 horas ya no califica como parcial.
          </div>
        )}

        {/* Horario de colación */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Horario de colación">
            <input className={inp} value={form.horarioColacion || ''}
              onChange={e => set('horarioColacion', e.target.value)}
              placeholder="Ej: 13:00 a 14:00 hrs" />
          </Field>
          <Field label="Lugar de trabajo">
            <input className={inp} value={form.lugarTrabajo || ''}
              onChange={e => set('lugarTrabajo', e.target.value)}
              placeholder="Ej: Santiago, Faena Los Andes…" />
          </Field>
        </div>

        {/* Campos adicionales para jornada "Otro" y para turnos: en ambos casos
            el divisor de la hora extra sale del promedio semanal declarado. */}
        {(form.jornada === 'Otro' || /x|turno/i.test(form.jornada || '')) && (
          <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja p-4 space-y-3">
            <p className="text-[14px] text-cuaderno-tinta ">Detalle de jornada especial (Art. 22 / Art. 38 CT)</p>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Horas semanales promedio">
                <input type="number" className={inp} value={form.jornadaHorasSemanales}
                  onChange={e => set('jornadaHorasSemanales', e.target.value)}
                  placeholder="Ej: 42" min="1" max="45" />
                <p className="text-[14px] text-cuaderno-grafito mt-1 leading-snug">
                  En turnos, el promedio del ciclo completo — no las horas de una semana punta.
                  Un 14x14 de turnos de 12 hrs son 168 hrs en 28 días: 42 semanales.
                  De acá sale el valor de la hora extra.
                </p>
              </Field>
              <Field label="Hora entrada">
                <input type="time" className={inp} value={form.jornadaHoraEntrada}
                  onChange={e => set('jornadaHoraEntrada', e.target.value)} />
              </Field>
              <Field label="Hora salida">
                <input type="time" className={inp} value={form.jornadaHoraSalida}
                  onChange={e => set('jornadaHoraSalida', e.target.value)} />
              </Field>
            </div>
            <div>
              <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Días de trabajo</label>
              <div className="flex gap-2 flex-wrap">
                {['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'].map(dia => (
                  <label key={dia} className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox"
                      checked={(form.jornadaDias || []).includes(dia)}
                      onChange={e => {
                        const dias = form.jornadaDias || [];
                        set('jornadaDias', e.target.checked ? [...dias, dia] : dias.filter(d => d !== dia));
                      }}
                      className="rounded" />
                    <span className="text-[14px] text-cuaderno-tinta">{dia.slice(0,3)}</span>
                  </label>
                ))}
              </div>
            </div>
            <Field label="Descripción adicional (opcional)">
              <input className={inp} value={form.jornadaDescripcion}
                onChange={e => set('jornadaDescripcion', e.target.value)}
                placeholder="Ej: Turno rotativo, jornada excepcional Art. 27 CT…" />
            </Field>
          </div>
        )}
        <Divider label="Remuneración base (Art. 42 CT)" />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Sueldo base ($)" required>
            <input type="text" className={inp} value={formatCLP(form.sueldoBase)} onChange={e => set('sueldoBase', parseCLP(e.target.value))} placeholder="Ej: 800.000" />
          </Field>
          <Field label="Bono colación ($)">
            <input type="text" className={inp} value={formatCLP(form.bonoColacion)} onChange={e => set('bonoColacion', parseCLP(e.target.value))} placeholder="No imponible" />
          </Field>
          <Field label="Bono movilización ($)">
            <input type="text" className={inp} value={formatCLP(form.bonoMovilizacion)} onChange={e => set('bonoMovilizacion', parseCLP(e.target.value))} placeholder="No imponible" />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Gratificación">
            {/* El motor la lee directo del contrato: 'ninguna' no paga gratificación.
                Antes no había forma de indicarlo y se pagaba a todos. */}
            <select className={inp} value={form.gratificacion || 'legal'} onChange={e => set('gratificacion', e.target.value)}>
              <option value="legal">Art. 50 — 25% con tope 4,75 IMM, mensual</option>
              <option value="ninguna">Sin gratificación pactada</option>
            </select>
          </Field>
          {form.gratificacion === 'ninguna' && (
            <p className="sm:col-span-2 text-[14px] text-cuaderno-margen leading-snug self-end pb-2">
              La gratificación es obligatoria si la empresa tiene utilidades (Art. 47). Dejarla fuera solo es
              válido si el contrato lo justifica expresamente; si no, el trabajador puede reclamarla.
            </p>
          )}
        </div>
        {form.sueldoBase && parseInt(form.sueldoBase) < IMM_2026 && (
          <div className="bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-4 py-3 text-[14px] text-cuaderno-roja">
            Sueldo base bajo el IMM 2026 (${IMM_2026.toLocaleString('es-CL')})
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Estado">
            <select className={inp} value={form.estado} onChange={e => set('estado', e.target.value)}>
              <option value="vigente">Vigente</option>
              <option value="terminado">Terminado</option>
              <option value="vencido">Vencido</option>
            </select>
          </Field>
          <Field label="Observaciones">
            <input className={inp} value={form.observaciones} onChange={e => set('observaciones', e.target.value)} placeholder="Notas opcionales" />
          </Field>
        </div>
        <div className="flex justify-end gap-3 pt-2">
          <CancelBtn onClose={onClose} />
          <SaveBtn saving={saving} onClick={handleSave} label={editData ? 'Actualizar contrato' : 'Crear contrato'} />
        </div>
      </div>
    </Modal>
  );
}

// ─── LiquidacionModal ─────────────────────────────────────────────────────────

function LiquidacionModal({ isOpen, onClose, editData, trabajadores, contratos, anticiposRegistrados, licenciasRegistradas, onSaved }) {
  // `empresa` alimenta el encabezado del PDF. Faltaba en este destructuring y el
  // botón de vista previa reventaba con "empresa is not defined" al hacer click.
  const { empresaId, empresa } = useEmpresa();
  // Contexto del período: anticipos, licencias y ausencias registradas.
  const ctxPeriodo = useContextoPeriodo(isOpen ? empresaId : null);
  const hoy = new Date();
  const empty = {
    trabajadorId: '', contratoId: '',
    mes: String(hoy.getMonth() + 1).padStart(2, '0'), anio: String(hoy.getFullYear()),
    tipoPeriodo: 'mensual', quincena: '1',
    sueldoBase: '', bonoProduccion: '0', horasExtra: '0', valorHoraExtra: '0',
    bonoColacion: '', bonoMovilizacion: '', viaticos: '0',
    otrosImponibles: '0', otrosNoImponibles: '0',
    descuentoAdicional: '0', anticipo: '0',
    // Licencia médica: días de reposo que caen en este período. La empresa no
    // los paga — el subsidio lo entera la isapre, Fonasa o la CCAF.
    diasLicencia: '0', tipoLicencia: 'comun', folioLicencia: '', pagarCarencia: false,
    items: [],
    estado: 'pendiente', observaciones: '',
  };
  const [form,   setForm]   = useState(empty);
  const [saving, setSaving] = useState(false);
  const [pdfPreview, setPdfPreview] = useState(null);
  const { itemsCustom } = useItemsPago(empresaId);

  useEffect(() => {
    // `items` puede no venir en liquidaciones anteriores al catálogo: se
    // normaliza acá para que el resto del modal no tenga que preguntarlo.
    const base = editData ? { ...empty, ...editData } : empty;
    setForm({ ...base, items: Array.isArray(base.items) ? base.items : [] });
  }, [editData, isOpen]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  // ── Ítems personalizados de la liquidación ──
  // Se guarda el nombre y el tipo con que se cargó, no una referencia al
  // catálogo: renombrar el ítem después no debe alterar este documento.
  const itemsForm        = Array.isArray(form.items) ? form.items : [];
  const idsUsados        = new Set(itemsForm.map(i => i.itemId));
  const itemsDisponibles = itemsCustom.filter(i => !idsUsados.has(i.id));

  const agregarItem = (catalogoId) => {
    const cat = itemsCustom.find(i => i.id === catalogoId);
    if (!cat) return;
    set('items', [...itemsForm, snapshotItem(cat, 0)]);
  };
  const setMontoItem = (itemId, monto) =>
    set('items', itemsForm.map(i => i.itemId === itemId ? { ...i, monto: Number(monto) || 0 } : i));
  const quitarItem = (itemId) =>
    set('items', itemsForm.filter(i => i.itemId !== itemId));

  const handleTrabajador = (tid) => {
    const contratoDoc = contratos?.find(c => c.trabajadorId === tid && c.estado === 'vigente');
    // Condiciones vigentes en el mes que se liquida (los anexos posteriores no
    // aplican todavía; los anteriores sí, aunque el contrato original diga otra cosa).
    const contrato   = contratoDoc ? Calc.contratoAlPeriodo(contratoDoc, form.mes, form.anio) : null;
    const trabajador = trabajadores?.find(t => t.id === tid);
    // El anticipo pactado al contratar se copia como valor inicial, no como
    // referencia: cambiar la base en la ficha no debe alterar liquidaciones ya
    // emitidas. Acá queda editable para los meses en que varía.
    const antBase = trabajador?.anticipoRecurrente;
    setForm(f => ({
      ...f, trabajadorId: tid,
      contratoId: contrato?.id || '',
      sueldoBase: contrato?.sueldoBase || '',
      bonoColacion: contrato?.bonoColacion || '',
      bonoMovilizacion: contrato?.bonoMovilizacion || '',
      anticipo: antBase ? String(antBase) : '0',
      glosaAnticipo: antBase
        ? (trabajador?.glosaAnticipoRecurrente || 'Anticipo quincena')
        : (f.glosaAnticipo || ''),
    }));
  };

  const contratoSel   = contratos?.find(c => c.id === form.contratoId);
  const trabajadorSel = trabajadores?.find(t => t.id === form.trabajadorId);
  // Monto recurrente de referencia, para el pie "Automático desde…" del campo anticipo
  const anticipoBase  = trabajadorSel?.anticipoRecurrente || '';
  // Con anticipos registrados en su colección, el campo manual se ignora en el
  // cálculo. Mostrarlo editable invitaría a escribir un número muerto.
  const hayAnticipoRegistrado = anticiposRegistrados !== undefined && anticiposRegistrados !== null;

  // ── Valor de la hora extra (Art. 32 CT) ──
  // (sueldo × 7) / (jornada semanal × 30) × 1,5. La jornada sale del contrato
  // topeada al máximo legal del período: un contrato de 45 hrs divide por 42
  // desde abril de 2026 sin necesidad de anexo, y la hora vale más.
  const periodoLiq   = { mes: form.mes, anio: form.anio };
  const jornadaSem   = contratoSel ? horasOrdinariasSemanales(contratoSel, periodoLiq) : null;
  // Entero para la pantalla: valorHoraExtra() devuelve 2 decimales y el campo
  // usa formatCLP, que borraría el punto (5909.09 → 590.909). El motor usa el
  // valor exacto cuando lo guardado coincide con este redondeo.
  const vheSugerido  = contratoSel && form.sueldoBase
    ? Math.round(valorHoraExtra(form.sueldoBase, contratoSel, periodoLiq))
    : 0;

  // Se rellena solo mientras el usuario no lo haya tocado. Si lo editó a mano
  // (por ejemplo, un recargo pactado sobre el 50% legal) se respeta, y el pie
  // `Auto` le ofrece volver al valor calculado.
  const vhePrevio = useRef(null);
  useEffect(() => {
    if (!vheSugerido) return;
    const actual = String(form.valorHoraExtra || '');
    const sinTocar = actual === '' || actual === '0' || actual === String(vhePrevio.current);
    if (sinTocar) setForm(f => ({ ...f, valorHoraExtra: String(vheSugerido) }));
    vhePrevio.current = vheSugerido;
  }, [vheSugerido]);
  const extrasCtx = extrasDelPeriodo(ctxPeriodo, form.trabajadorId, form.mes, form.anio,
    { trabajador: trabajadores?.find(t => t.id === form.trabajadorId), contrato: contratos?.find(c => c.id === form.contratoId) });
  const extrasModal = {
    anticiposRegistrados: anticiposRegistrados !== undefined ? anticiposRegistrados : extrasCtx.anticiposRegistrados,
    licenciasRegistradas: licenciasRegistradas !== undefined ? licenciasRegistradas : extrasCtx.licenciasRegistradas,
    ausenciasRegistradas: extrasCtx.ausenciasRegistradas,
  };
  const calc = (contratoSel && form.sueldoBase)
    // Sin segundo argumento: la UTM se resuelve por el mes y año de la
    // liquidación, no por una constante que envejece.
    // El tramo y las cargas salen de la ficha salvo que la liquidación los
    // sobrescriba, igual que la AFP.
    // Mismo cálculo que la tabla, el PDF y la nómina bancaria: liquidacionDe
    // con la ficha del trabajador (AFP, isapre y plan, pensionado, APV, cargas)
    // y el contexto completo del período (anticipos, licencias, ausencias).
    // Antes se armaba a mano sin isapre, pensionado, APV ni ausencias, así que
    // la previsualización no coincidía con lo que se transfería.
    ? Calc.liquidacionDe(trabajadorSel, contratoSel, form, extrasModal)
    : null;
  const fmt = n => `$${(n || 0).toLocaleString('es-CL')}`;

  const handleSave = async () => {
    if (!form.trabajadorId || !form.contratoId || !form.mes || !form.anio) {
      alert('Selecciona trabajador, contrato, mes y año.'); return;
    }
    // Una sola liquidación vigente por trabajador y período. Antes el modal
    // creaba una segunda sin mirar (solo "Generar nómina" lo revisaba) y el
    // mes se pagaba, declaraba y costeaba dos veces. Corregir un mes ya
    // emitido es una reliquidación, que tiene su propio flujo.
    // Se consulta al guardar (no solo la lista en vivo, que puede no haber
    // cargado todavía al abrir el modal).
    let delTrabajador = (ctxPeriodo.liquidaciones || []).filter(l => l.trabajadorId === form.trabajadorId);
    try {
      const snap = await getDocs(query(collection(db, 'empresas', empresaId, 'remuneraciones'), where('trabajadorId', '==', form.trabajadorId)));
      delTrabajador = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch { /* sin conexión: se usa la lista en vivo */ }
    const choque = liquidacionDuplicada(delTrabajador, form, editData);
    if (choque) {
      alert(`Este trabajador ya tiene una liquidación vigente para ${Shared.MESES[parseInt(form.mes) - 1] || form.mes} ${form.anio} (estado: ${choque.estado || 'pendiente'}).\n\nEdita esa liquidación o, si ya se pagó, haz una reliquidación.`);
      return;
    }
    setSaving(true);
    try {
      // Se congelan los parámetros legales usados (IMM, UTM, UF, jornada). Una
      // liquidación emitida no debe cambiar de resultado porque en enero se
      // actualizó la tabla de parámetros.
      // `form` nace de `editData`, que es la fila enriquecida de la tabla: trae
      // `_trabajador`, `_contrato`, `_calc` y `_anticipoReg`. Firestore rechaza
      // cualquier `undefined`, y `_anticipoReg` lo es cuando la persona no
      // tiene anticipos ese mes — de ahí el "Unsupported field value" al
      // actualizar, que no aparecía al crear porque ahí no hay `editData`.
      //
      // Se limpian los dos casos: los campos derivados (prefijo `_`) porque no
      // pertenecen al documento, y cualquier `undefined` porque no es guardable.
      const limpiar = (obj) => Object.fromEntries(
        Object.entries(obj).filter(([k, v]) => !k.startsWith('_') && v !== undefined)
      );

      const payload = {
        ...limpiar(form),
        parametros: calc?.parametros || null,
        updatedAt: serverTimestamp(),
      };
      if (editData?.id) {
        await updateDoc(doc(db, 'empresas', empresaId, 'remuneraciones', editData.id), payload);
      } else {
        // Copia del centro de costo y la obra del mes: el costo de mano de obra
        // de este período no debe moverse si el trabajador cambia de obra.
        await addDoc(collection(db, 'empresas', empresaId, 'remuneraciones'),
          { ...snapshotCentroCosto(trabajadorSel), ...payload, createdAt: serverTimestamp() });
      }
      onSaved?.(); onClose();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };

  return (
    <>
    <Modal isOpen={isOpen} onClose={onClose}
      title={editData ? 'Editar Liquidación' : 'Nueva Liquidación'}
      subtitle="Art. 54 CT · Cotizaciones previsionales · IUT Art. 42 N°1 LIR"
      maxWidth="max-w-3xl">
      <div className="space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Trabajador" required>
            <select className={inp} value={form.trabajadorId} onChange={e => handleTrabajador(e.target.value)}>
              <option value="">Seleccionar trabajador…</option>
              {(trabajadores || []).sort((a, b) => a.apellidoPaterno?.localeCompare(b.apellidoPaterno)).map(t => (
                <option key={t.id} value={t.id}>{t.apellidoPaterno} {t.nombre}</option>
              ))}
            </select>
          </Field>
          <Field label="Contrato" required>
            <select className={inp} value={form.contratoId} onChange={e => set('contratoId', e.target.value)}>
              <option value="">Seleccionar contrato…</option>
              {(contratos || []).filter(c => c.trabajadorId === form.trabajadorId).map(c => (
                <option key={c.id} value={c.id}>{c.tipoContrato} — {c.empresa} ({c.estado})</option>
              ))}
            </select>
          </Field>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Field label="Tipo período">
            <select className={inp} value={form.tipoPeriodo} onChange={e => set('tipoPeriodo', e.target.value)}>
              {TIPOS_PERIODO.map(t => <option key={t}>{t}</option>)}
            </select>
          </Field>
          <Field label="Mes" required>
            <select className={inp} value={form.mes} onChange={e => set('mes', e.target.value)}>
              {MESES.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
            </select>
          </Field>
          <Field label="Año" required>
            <select className={inp} value={form.anio} onChange={e => set('anio', e.target.value)}>
              {[2023, 2024, 2025, 2026].map(y => <option key={y}>{y}</option>)}
            </select>
          </Field>
          <Field label="Estado">
            <select className={inp} value={form.estado} onChange={e => set('estado', e.target.value)}>
              <option value="pendiente">Pendiente</option>
              <option value="borrador">Borrador</option>
              <option value="pagado">Pagado</option>
            </select>
          </Field>
        </div>
        {form.tipoPeriodo === 'quincenal' && (
          <Field label="Quincena">
            <select className={inp} value={form.quincena} onChange={e => set('quincena', e.target.value)}>
              <option value="1">1ª quincena (1–15)</option>
              <option value="2">2ª quincena (16–fin)</option>
            </select>
          </Field>
        )}

        <Divider label="Haberes imponibles" />
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <Field label="Sueldo base ($)" required>
            <input type="text" className={inp} value={formatCLP(form.sueldoBase)} onChange={e => set('sueldoBase', parseCLP(e.target.value))} />
          </Field>
          <Field label="Bono producción ($)">
            <input type="text" className={inp} value={formatCLP(form.bonoProduccion)} onChange={e => set('bonoProduccion', parseCLP(e.target.value))} />
          </Field>
          <Field label="Otros imponibles ($)">
            <input type="text" className={inp} value={formatCLP(form.otrosImponibles)} onChange={e => set('otrosImponibles', parseCLP(e.target.value))} />
          </Field>
          <Field label="Horas extra del mes">
            <input type="number" step="0.5" className={inp} value={form.horasExtra} onChange={e => set('horasExtra', e.target.value)} />
          </Field>
          <Field label="Valor hora extra ($)">
            <input type="text" className={inp} value={formatCLP(form.valorHoraExtra)} onChange={e => set('valorHoraExtra', parseCLP(e.target.value))} />
            <Auto valor={form.valorHoraExtra} sugerido={vheSugerido || ''}
              fuente={`jornada de ${jornadaSem} hrs, recargo 50%`}
              onRestaurar={() => set('valorHoraExtra', String(vheSugerido))}
              formato={v => `$${Number(v).toLocaleString('es-CL')}`} />
          </Field>
        </div>

        <Divider label="Haberes no imponibles" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Field label="Colación ($)">
            <input type="text" className={inp} value={formatCLP(form.bonoColacion)} onChange={e => set('bonoColacion', parseCLP(e.target.value))} />
          </Field>
          <Field label="Movilización ($)">
            <input type="text" className={inp} value={formatCLP(form.bonoMovilizacion)} onChange={e => set('bonoMovilizacion', parseCLP(e.target.value))} />
          </Field>
          <Field label="Viáticos ($)">
            <input type="text" className={inp} value={formatCLP(form.viaticos)} onChange={e => set('viaticos', parseCLP(e.target.value))} />
          </Field>
          <Field label="Otros no imp. ($)">
            <input type="text" className={inp} value={formatCLP(form.otrosNoImponibles)} onChange={e => set('otrosNoImponibles', parseCLP(e.target.value))} />
          </Field>
        </div>

        <Divider label="Descuentos adicionales" />
        <div className="grid grid-cols-2 gap-4">
          <Field label="Descuento adicional ($)">
            <input type="text" className={inp} value={formatCLP(form.descuentoAdicional)} onChange={e => set('descuentoAdicional', parseCLP(e.target.value))} />
          </Field>
          <Field label="Glosa descuento">
            <input className={inp} value={form.glosaDescuento || ''} onChange={e => set('glosaDescuento', e.target.value)} placeholder="Ej: Préstamo, uniforme, multa…" />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Anticipo ($)">
            <input type="text" className={inp}
              value={hayAnticipoRegistrado ? formatCLP(anticiposRegistrados) : formatCLP(form.anticipo)}
              disabled={hayAnticipoRegistrado}
              onChange={e => set('anticipo', parseCLP(e.target.value))} />
            {hayAnticipoRegistrado ? (
              <p className="text-[14px] text-cuaderno-tinta mt-1 leading-snug">
                Viene de los anticipos del período. Para cambiarlo, edítalo en Anticipos:
                lo que se escriba acá no tiene efecto.
              </p>
            ) : (
              <Auto valor={form.anticipo} sugerido={anticipoBase} fuente="la ficha del trabajador"
                onRestaurar={() => set('anticipo', String(anticipoBase))}
                formato={v => `$${Number(v).toLocaleString('es-CL')}`} />
            )}
          </Field>
          <Field label="Glosa anticipo">
            <input className={inp} value={form.glosaAnticipo || ''} onChange={e => set('glosaAnticipo', e.target.value)} placeholder="Ej: Anticipo quincena…" />
          </Field>
        </div>

        {(itemsForm.length > 0 || itemsCustom.length > 0) && (
          <>
            <Divider label="Ítems de la empresa" />
            <div className="space-y-2">
              {itemsForm.map(it => {
                const c = colorDe(it.tipo);
                return (
                  <div key={it.itemId} className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-md text-[13px] whitespace-nowrap"
                      style={{ ...Shared.estiloResaltado(c.bg), color: c.text }}>
                      {grupoDe(it.tipo)}
                    </span>
                    <span className="flex-1 text-[16px] text-cuaderno-tinta truncate">{it.nombre}</span>
                    <input type="text" className={inp + ' max-w-[160px]'}
                      value={formatCLP(it.monto)}
                      onChange={e => setMontoItem(it.itemId, parseCLP(e.target.value))} />
                    <button onClick={() => quitarItem(it.itemId)} title="Quitar ítem"
                      className="w-8 h-8 rounded-md text-cuaderno-columna hover:text-cuaderno-roja hover:bg-cuaderno-rosa/60 flex items-center justify-center transition-colors">
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  </div>
                );
              })}

              {itemsDisponibles.length > 0 && (
                <select className={inp} value="" onChange={e => agregarItem(e.target.value)}>
                  <option value="">+ Agregar ítem…</option>
                  {itemsDisponibles.map(i => (
                    <option key={i.id} value={i.id}>{i.nombre} — {grupoDe(i.tipo)}</option>
                  ))}
                </select>
              )}
            </div>
          </>
        )}

        {calc && (
          <>
            <Divider label="Licencia médica" />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <Field label="Días de reposo en este período">
                <input type="number" min="0" max="30" className={inp} value={form.diasLicencia}
                  onChange={e => set('diasLicencia', e.target.value)} />
              </Field>
              <Field label="Tipo">
                <select className={inp} value={form.tipoLicencia}
                  onChange={e => set('tipoLicencia', e.target.value)}>
                  <option value="comun">Enfermedad común</option>
                  <option value="maternal">Maternal / pre y postnatal</option>
                  <option value="accidente">Accidente del trabajo (Ley 16.744)</option>
                  <option value="profesional">Enfermedad profesional</option>
                </select>
              </Field>
              <Field label="Folio">
                <input className={inp} value={form.folioLicencia || ''}
                  onChange={e => set('folioLicencia', e.target.value)} placeholder="N° de licencia" />
              </Field>
            </div>
            {calc?.diasLicencia > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {/* RIMA: con ella el empleador paga SIS, Expectativa de Vida, su
                    aporte de cesantía y la Ley SANNA por los días de reposo, y
                    Previred la exige (campo 92). Se calcula sola desde la
                    liquidación del mes anterior; si esa no está en el sistema
                    —el primer mes, por ejemplo— se escribe acá. */}
                <Field label="Renta imponible mes anterior (RIMA)">
                  <input type="text" className={inp} value={formatCLP(form.rima ?? '')}
                    onChange={e => set('rima', parseCLP(e.target.value) || null)}
                    placeholder={calc.rimaMensual ? `Automática: $${calc.rimaMensual.toLocaleString('es-CL')}` : 'Falta: escríbela'} />
                </Field>
                <p className={`sm:col-span-2 text-[14px] leading-snug self-end pb-2 ${calc.rimaMensual ? 'text-cuaderno-grafito' : 'text-cuaderno-roja '}`}>
                  {calc.rimaMensual
                    ? `Por los ${calc.diasLicencia} días de licencia el empleador paga SIS, Expectativa de Vida, cesantía y Ley SANNA sobre $${(calc.rimaProp || 0).toLocaleString('es-CL')}.`
                    : 'No hay liquidación del mes anterior en el sistema. Sin la RIMA, Previred rechaza la línea y el costo del empleador sale incompleto.'}
                </p>
              </div>
            )}
            {calc?.diasLicencia > 0 && (
              <div className="rounded-md bg-cuaderno-hoja border border-cuaderno-columna px-4 py-3 space-y-2">
                <p className="text-[14px] text-cuaderno-tinta leading-snug">
                  Se pagan <strong>{calc.diasTrab} días</strong> de los 30 del mes. Los {calc.diasLicNoPagados} días
                  de reposo no los paga la empresa: el subsidio lo entera la isapre, Fonasa o la CCAF
                  directo al trabajador, junto con las cotizaciones de pensiones y salud de todo el reposo.
                </p>
                {calc.diasCarencia > 0 && (
                  <>
                    <p className="text-[14px] text-cuaderno-margen leading-snug">
                      Licencia de {calc.detalleLic[0]?.dias} días: los primeros {calc.diasCarencia} no dan
                      derecho a subsidio, y la empresa tampoco está obligada a pagarlos. Hoy el trabajador los pierde.
                    </p>
                    <label className="flex items-center gap-2 text-[14px] text-cuaderno-tinta cursor-pointer">
                      <input type="checkbox" checked={!!form.pagarCarencia}
                        onChange={e => set('pagarCarencia', e.target.checked)} />
                      Pagar los días de carencia por cuenta de la empresa
                    </label>
                  </>
                )}
              </div>
            )}

            <Divider label="Previsualización liquidación" />
            <div className="rounded-md border border-cuaderno-renglon overflow-hidden">
              <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-cuaderno-renglon">
                {[
                  { label: 'Base imponible', value: fmt(calc.imponible), color: 'text-cuaderno-tinta' },
                  { label: 'Desc. legales', value: `-${fmt(calc.totalDescuentos)}`, color: 'text-cuaderno-roja' },
                  { label: 'IUT (2ª Cat.)', value: `-${fmt(calc.iut)}`, color: 'text-cuaderno-tinta' },
                  { label: 'Líquido a pagar', value: fmt(calc.liquidoFinal), color: 'text-cuaderno-verde' },
                ].map(({ label, value, color }) => (
                  <div key={label} className="px-4 py-3 text-center">
                    <p className="text-[13px] text-cuaderno-grafito ">{label}</p>
                    <p className={`text-[18px] ${color} mt-1`}>{value}</p>
                  </div>
                ))}
              </div>
              <div className="px-4 py-2 bg-cuaderno-papel border-t border-cuaderno-renglon text-[14px] text-cuaderno-grafito flex gap-4 flex-wrap">
                {/* El prorrateo por días de contrato es invisible si no se
                    dice: un sueldo base de $800.000 que aparece como $266.667
                    parece un error hasta que se ve de dónde sale. */}
                {calc.diasTrab < 30 && (
                  <span className=" text-cuaderno-margen">
                    {calc.diasTrab} de 30 días
                    {calc.diasPorContrato != null && calc.diasPorContrato === calc.diasTrab
                      ? ' (contrato vigente parte del mes)'
                      : calc.diasLicencia > 0 ? ` (${calc.diasLicencia} de licencia)` : ''}
                    {' '}· sueldo base prorrateado
                  </span>
                )}
                <span>AFP: <strong className="text-cuaderno-roja">-<Cifra valor={calc.afpM} escala="pesos" color="heredar" vacio="0" /></strong></span>
                <span>Salud: <strong className="text-cuaderno-roja">-<Cifra valor={calc.salM} escala="pesos" color="heredar" vacio="0" /></strong></span>
                <span>Cesantía: <strong className="text-cuaderno-roja">-<Cifra valor={calc.cesM} escala="pesos" color="heredar" vacio="0" /></strong></span>
                <span>SIS (emp.): <strong className="text-cuaderno-grafito">-<Cifra valor={calc.sisM} escala="pesos" color="heredar" vacio="0" /></strong></span>
                {calc.asigFamiliar > 0 && (
                  <span>
                    Asig. familiar (tramo {calc.tramoAF}, {calc.cargasEquiv} carga{calc.cargasEquiv === 1 ? '' : 's'}):{' '}
                    <strong className="text-cuaderno-verde">+<Cifra valor={calc.asigFamiliar} escala="pesos" color="heredar" vacio="0" /></strong>
                  </span>
                )}
              </div>
              {trabajadorSel && !calc.tramoAF && (calc.cargasSimp + calc.cargasMat + calc.cargasInv) > 0 && (
                <div className="px-4 py-2 bg-cuaderno-hoja border-t border-cuaderno-columna text-[14px] text-cuaderno-margen">
                  Este trabajador tiene cargas registradas pero no tiene tramo de asignación familiar
                  asignado, así que no se le está pagando nada. El tramo se define en la ficha, pestaña Familia.
                </div>
              )}
            </div>
          </>
        )}

        <div className="flex justify-between items-center pt-2">
          {calc && (
            <button onClick={() => setPdfPreview({
                url: generarPDFLiquidacion({ ...form }, trabajadorSel, contratoSel, { preview: true, empresa, ...extrasModal }),
                filename: `Liquidación — ${labelPeriodo(form)}`,
              })}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-cuaderno-verde hover:bg-cuaderno-verde text-cuaderno-hoja text-[16px] rounded-md transition-colors">
              Vista previa PDF
            </button>
          )}
          <div className="flex gap-3 ml-auto">
            <CancelBtn onClose={onClose} />
            <SaveBtn saving={saving} onClick={handleSave} label={editData ? 'Actualizar' : 'Guardar liquidación'} />
          </div>
        </div>
      </div>
    </Modal>

    {/* Se monta fuera del <Modal> para que no quede atrapado en su capa */}
    <PdfPreviewModal
      isOpen={!!pdfPreview}
      onClose={() => { if (pdfPreview?.url) URL.revokeObjectURL(pdfPreview.url); setPdfPreview(null); }}
      url={pdfPreview?.url}
      filename={pdfPreview?.filename} />
    </>
  );
}

// ─── FiniquitoModal ───────────────────────────────────────────────────────────

/**
 * Pie de campo autorrellenado: dice de dónde salió el valor y, si el usuario lo
 * cambió, ofrece volver al automático. Todos los campos del finiquito se
 * precargan pero siguen siendo editables, y editarlos recalcula el total.
 */
function Auto({ valor, sugerido, fuente, onRestaurar, formato = (v) => v }) {
  if (sugerido === null || sugerido === undefined || sugerido === '') return null;
  const modificado = String(valor ?? '') !== String(sugerido);
  return (
    <p className="text-[14px] mt-1 leading-snug">
      {modificado ? (
        <>
          <span className="text-cuaderno-margen">Modificado a mano. </span>
          <button type="button" onClick={onRestaurar} className="text-cuaderno-tinta hover:underline ">
            Volver a {formato(sugerido)}
          </button>
          <span className="text-cuaderno-grafito"> ({fuente})</span>
        </>
      ) : (
        <span className="text-cuaderno-grafito">Automático desde {fuente}</span>
      )}
    </p>
  );
}

function FiniquitoModal({ isOpen, onClose, editData, trabajadores, contratos, remuneraciones = [], finiquitos = [], onSaved }) {
  const { empresaId } = useEmpresa();
  const empty = {
    trabajadorId: '', contratoId: '',
    // Hoy en Chile: la fecha UTC ya es "mañana" desde las 21:00.
    fechaTermino: hoyISO(),
    // borrador → firmado → pagado; anulado deja de contar en todas partes.
    estado: 'borrador',
    causal: '', ultimaRemuneracion: '',
    diasFeriadoPendiente: '0', remuneracionesPendientes: '0',
    pagoAvisoPrevio: 'no', anticipoPendiente: '0', otrosDescuentos: '0',
    gratificacionYaPagada: 'si', imputacionAFC: '0',
    estadoFirma: 'pendiente', observaciones: '',
  };
  const [form,   setForm]   = useState(empty);
  const [saving, setSaving] = useState(false);
  // Solicitudes de vacaciones: el saldo de feriado se calcula, no se lee de la ficha.
  const vacaciones = useVacaciones(isOpen ? empresaId : null);
  const prevSug = useRef({});
  const [pdfPreview, setPdfPreview] = useState(null);

  useEffect(() => {
    // `editData` es la fila enriquecida de la tabla: trae `_trabajador`,
    // `_contrato` y `_calc`, que no pertenecen al documento y rompen el
    // guardado (Firestore rechaza `undefined`). Se filtran al cargar, no al
    // guardar, para que el formulario trabaje siempre con campos limpios.
    const limpio = editData
      ? Object.fromEntries(Object.entries(editData).filter(([k, v]) => !k.startsWith('_') && v !== undefined))
      : null;
    setForm(limpio ? { ...empty, ...limpio } : empty);
  }, [editData, isOpen]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  // Al cambiar causal 159-4 (vencimiento plazo), auto-completar fecha del contrato
  //
  // Esta función estaba declarada DENTRO de handleTrabajador, así que al nivel
  // del componente no existía: el onChange del select de causal lanzaba
  // ReferenceError, la causal nunca llegaba al formulario y el finiquito no se
  // podía guardar. El bug compilaba sin problemas — solo se caía al usarlo.
  const handleCausal = (causal) => {
    setForm(f => {
      const contratoActual = contratos?.find(c => c.id === f.contratoId);
      const fechaAuto = causal === '159-4' && contratoActual?.fechaFin
        ? contratoActual.fechaFin : f.fechaTermino;
      // La causal manda sobre el aviso previo: solo procede en la 161.
      // Se propone el valor correcto, pero el usuario puede cambiarlo.
      return { ...f, causal, fechaTermino: fechaAuto,
               pagoAvisoPrevio: causal === '161' ? 'si' : 'no' };
    });
  };

  const handleTrabajador = (tid) => {
    const contrato = contratos?.find(c => c.trabajadorId === tid && c.estado === 'vigente')
      || contratos?.find(c => c.trabajadorId === tid);
    const trab = trabajadores?.find(t => t.id === tid);
    // La base del Art. 172 y los días de feriado se proponen solos más abajo
    // (calculados desde las liquidaciones y las vacaciones registradas).
    setForm(f => ({
      ...f, trabajadorId: tid,
      contratoId: contrato?.id || '',
      ultimaRemuneracion: '', diasFeriadoPendiente: '',
    }));
  };

  const contratoSel   = contratos?.find(c => c.id === form.contratoId);
  const trabajadorSel = trabajadores?.find(t => t.id === form.trabajadorId);
  // Lo que el sistema propone para cada campo. Se usa tanto para precargar como
  // para poder volver atrás si el usuario lo cambió.
  // Base del Art. 172 desde las liquidaciones del trabajador (fijos del último
  // mes completo + promedio de variables de 3 meses + gratificación).
  const baseInfo = (trabajadorSel && contratoSel)
    ? Calc.baseIndemnizacion(trabajadorSel, contratoSel,
        (remuneraciones || []).filter(l => l.trabajadorId === form.trabajadorId), form.fechaTermino)
    : null;
  // Saldo de feriado al término: saldo inicial + devengado − vacaciones tomadas.
  const vac = trabajadorSel
    ? resumenVacaciones({ trabajador: trabajadorSel, fechaIngreso: contratoSel?.fechaInicio, vacaciones, fecha: form.fechaTermino })
    : null;
  const sugerido = {
    ultimaRemuneracion: baseInfo?.total ?? contratoSel?.sueldoBase ?? '',
    diasFeriadoPendiente: vac ? vac.pendienteAnteriores : '',
    // El aviso previo sustitutivo solo procede en la causal 161
    pagoAvisoPrevio: form.causal === '161' ? 'si' : 'no',
  };
  const restaurar = (campo) => set(campo, String(sugerido[campo]));

  // Precarga lo sugerido en un finiquito nuevo, y lo sigue actualizando si
  // cambia la fecha de término, mientras nadie haya escrito otro valor encima.
  useEffect(() => {
    if (!isOpen || editData?.id) return;
    ['ultimaRemuneracion', 'diasFeriadoPendiente'].forEach(k => {
      const nuevo = sugerido[k];
      if (nuevo === '' || nuevo == null) return;
      setForm(f => {
        const actual = String(f[k] ?? '');
        const sinTocar = actual === '' || actual === String(prevSug.current[k] ?? '');
        return sinTocar ? { ...f, [k]: String(nuevo) } : f;
      });
      prevSug.current[k] = nuevo;
    });
  }, [isOpen, editData?.id, sugerido.ultimaRemuneracion, sugerido.diasFeriadoPendiente]);

  // Lo que el motor necesita además del formulario: el desglose de la base,
  // el promedio de variables para el feriado (Art. 71) y el feriado anual con
  // progresivo. En un finiquito ya guardado se usa lo que quedó guardado.
  const finCalc = {
    ...form,
    desgloseBase: form.desgloseBase || baseInfo || null,
    promedioVariableFeriado: form.promedioVariableFeriado ?? baseInfo?.promedioVariable ?? 0,
    diasFeriadoAnual: form.diasFeriadoAnual ?? vac?.diasAnual ?? 15,
  };
  const calc = (form.fechaTermino && form.ultimaRemuneracion)
    ? calcularFiniquito(finCalc, contratoSel, trabajadorSel) : null;
  const fmt = n => `$${(n || 0).toLocaleString('es-CL')}`;

  const handleSave = async () => {
    if (!form.trabajadorId || !form.causal || !form.fechaTermino) {
      alert('Trabajador, causal y fecha de término son obligatorios.'); return;
    }
    // Un contrato se termina una sola vez: un segundo finiquito vigente del
    // mismo contrato duplicaba el gasto en Contabilidad. Para corregirlo se
    // edita el existente; para rehacerlo, se anula el anterior.
    if (form.estado !== 'anulado') {
      const choque = finiquitoDuplicado(finiquitos, form, editData?.id);
      if (choque) {
        alert(`Ya existe un finiquito vigente para este contrato (término ${choque.fechaTermino || '—'}, estado ${choque.estado || 'vigente'}).\n\nEdítalo, o márcalo como anulado antes de emitir otro.`);
        return;
      }
    }
    setSaving(true);
    try {
      // Doble resguardo: aunque el formulario ya entra limpio, cualquier campo
      // que quede en `undefined` —una causal sin elegir, un monto vacío— hace
      // que updateDoc lance "Unsupported field value" y la pantalla solo diga
      // "Error". Por eso se filtra también acá.
      // Se guarda con qué se calculó (base, promedio de variables, feriado anual
      // y el saldo de vacaciones a la fecha): el PDF y cualquier revisión
      // posterior deben dar exactamente lo mismo aunque cambien los datos.
      const payload = Object.fromEntries(
        Object.entries({
          ...finCalc,
          resumenVacaciones: vac ? { saldoInicial: vac.saldoInicial, corte: vac.corte, devengado: vac.devengado,
            tomados: vac.tomados, saldo: vac.saldo, pendienteAnteriores: vac.pendienteAnteriores } : null,
          updatedAt: serverTimestamp(),
        }).filter(([k, v]) => !k.startsWith('_') && v !== undefined)
      );
      if (editData?.id) {
        await updateDoc(doc(db, 'empresas', empresaId, 'finiquitos', editData.id), payload);
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'finiquitos'), { ...payload, createdAt: serverTimestamp() });
      }

      // Un finiquito anulado no termina la relación: la ficha no se toca.
      if (form.estado === 'anulado') { onSaved?.(); onClose(); setSaving(false); return; }

      // Automatically update worker state to finiquitado
      await updateDoc(doc(db, 'empresas', empresaId, 'trabajadores', form.trabajadorId), {
        estado: 'finiquitado',
        updatedAt: serverTimestamp()
      });

      // El finiquito corta el acceso: toda cuenta de usuario vinculada a la
      // ficha (portal, operador de WorkFleet, o la cuenta con su email en esta
      // empresa) queda 'finiquitado' — las reglas solo dejan escribir a usuarios
      // activos — y se borra la credencial del QR de acceso rápido.
      const uidsVinculados = new Set();
      if (trabajadorSel?.portalUid) uidsVinculados.add(trabajadorSel.portalUid);
      const emailFicha = (trabajadorSel?.email || trabajadorSel?.portalEmail || '').toLowerCase().trim();
      const consultas = [query(collection(db, 'users'), where('empresaId', '==', empresaId), where('trabajadorId', '==', form.trabajadorId))];
      if (emailFicha) consultas.push(query(collection(db, 'users'), where('empresaId', '==', empresaId), where('email', '==', emailFicha)));
      for (const q of consultas) {
        try { (await getDocs(q)).forEach(d => uidsVinculados.add(d.id)); }
        catch (e) { console.warn('No se pudieron buscar usuarios vinculados:', e?.code || e?.message); }
      }
      for (const uid of uidsVinculados) {
        try {
          await updateDoc(doc(db, 'users', uid), { estado: 'finiquitado', updatedAt: serverTimestamp() });
        } catch (e) {
          console.warn('No se pudo marcar la cuenta como finiquitada:', e?.code || e?.message);
        }
        try { await updateDoc(doc(db, 'empresas', empresaId, 'users', uid), { estado: 'finiquitado', updatedAt: serverTimestamp() }); } catch { /* subcolección opcional */ }
      }
      try { await deleteDoc(doc(db, 'empresas', empresaId, 'credenciales_qr', claveOperador(form.trabajadorId))); }
      catch (e) { console.warn('No se pudo borrar la credencial QR:', e?.code || e?.message); }
      const emailStr = trabajadorSel?.email || trabajadorSel?.portalEmail || '';
      if (emailStr) {
        const u = emailStr.split('@')[0].toLowerCase().trim();
        try {
          await updateDoc(doc(db, 'usuarios', u), { estado: 'finiquitado', updatedAt: serverTimestamp() });
        } catch (e) {
          console.warn('Could not sync user status in documents usuarios collection:', e.message);
        }
      }

      onSaved?.(); onClose();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose}
      title={editData ? 'Editar Finiquito' : 'Nuevo Finiquito'}
      subtitle="Art. 159–163 · Art. 177 CT · Ratificación ministro de fe"
      maxWidth="max-w-2xl">
      <div className="space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Trabajador" required>
            <select className={inp} value={form.trabajadorId} onChange={e => handleTrabajador(e.target.value)}>
              <option value="">Seleccionar trabajador…</option>
              {(trabajadores || []).sort((a, b) => a.apellidoPaterno?.localeCompare(b.apellidoPaterno)).map(t => (
                <option key={t.id} value={t.id}>{t.apellidoPaterno} {t.nombre} — {t.rut}</option>
              ))}
            </select>
          </Field>
          <Field label="Causal de término" required>
            <select className={inp} value={form.causal} onChange={e => handleCausal(e.target.value)}>
              <option value="">Seleccionar causal…</option>
              {CAUSALES_TERMINO.map(c => <option key={c.codigo} value={c.codigo}>{c.label}</option>)}
            </select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Fecha de término" required>
            <input type="date" className={inp} value={form.fechaTermino} onChange={e => set('fechaTermino', e.target.value)} />
            {form.causal === '159-4' && contratoSel?.fechaFin && form.fechaTermino === contratoSel.fechaFin && (
              <p className="text-[13px] text-cuaderno-tinta mt-1">Auto-completada desde la fecha de vencimiento del contrato</p>
            )}
          </Field>
          <Field label="Última remuneración ($)" required>
            <input type="text" className={inp} value={formatCLP(form.ultimaRemuneracion)} onChange={e => set('ultimaRemuneracion', parseCLP(e.target.value))} />
            <Auto valor={form.ultimaRemuneracion} sugerido={sugerido.ultimaRemuneracion}
              fuente={baseInfo ? 'la base del Art. 172 calculada desde las liquidaciones' : 'el sueldo base del contrato (no hay liquidaciones)'} onRestaurar={() => restaurar('ultimaRemuneracion')}
              formato={v => `$${Number(v).toLocaleString('es-CL')}`} />
          </Field>

          {/* De qué se compone la base. Art. 172: no es el sueldo base, es todo
              lo que la persona percibía —sueldo, gratificación, colación,
              movilización— menos horas extra y asignación familiar. Con el
              desglose a la vista, un número que no calza con el de la
              contraparte se puede discutir línea por línea. */}
          {calc?.desgloseBase && (
            <div className="sm:col-span-2 rounded-md border border-cuaderno-renglon bg-cuaderno-papel px-4 py-3">
              <p className="text-[14px] text-cuaderno-grafito ">
                Base del Art. 172 · según liquidación {calc.desgloseBase.periodo}
              </p>
              <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1">
                {[
                  ['Sueldo base',      calc.desgloseBase.sueldoBase],
                  ['Gratificación',    calc.desgloseBase.gratificacion],
                  ['Variables (prom. 3 meses)', calc.desgloseBase.bonoProduccion],
                  ['Bonos fijos',      calc.desgloseBase.otrosImponibles],
                  ['Colación',         calc.desgloseBase.colacion],
                  ['Movilización',     calc.desgloseBase.movilizacion],
                  ['Viáticos',         calc.desgloseBase.viaticos],
                  ['Otros no imp.',    calc.desgloseBase.otrosNoImponibles],
                ].filter(([, v]) => v > 0).map(([k, v]) => (
                  <div key={k} className="flex justify-between text-[14px]">
                    <span className="text-cuaderno-grafito">{k}</span>
                    <span className=" text-cuaderno-tinta"><Cifra valor={v} escala="pesos" color="heredar" vacio="0" /></span>
                  </div>
                ))}
              </div>
              <p className="text-[13px] text-cuaderno-grafito mt-2 leading-snug">
                Quedan fuera las horas extra y la asignación familiar, que el Art. 172 excluye
                expresamente. El feriado va aparte, sobre el sueldo base (Art. 71).
              </p>
            </div>
          )}
        </div>
        {calc && (
          <div className="bg-cuaderno-papel border border-cuaderno-renglon rounded-md px-4 py-3 text-[14px] text-cuaderno-tinta">
            Antigüedad: <strong>{calc.anios} años {calc.meses} meses</strong>
            {calc.tieneIndemnizacion && (
              <span className="ml-3 text-cuaderno-tinta ">
                ✓ Con indemnización ({calc.aniosIndemnizacion} mes{calc.aniosIndemnizacion !== 1 ? 'es' : ''})
              </span>
            )}
            {calc.tieneIndemObra && (
              <span className="ml-3 text-cuaderno-tinta ">
                ✓ Indemnización obra o faena ({calc.indemObraMeses} meses × {String(calc.indemObraDiasPorMes).replace('.', ',')} días)
              </span>
            )}
            {form.causal === '159-5' && !calc.tieneIndemObra && calc.indemObraMotivo && (
              <span className="ml-3 text-cuaderno-grafito">Sin indemnización de obra o faena: {calc.indemObraMotivo}</span>
            )}
          </div>
        )}

        <Divider label="Haberes del finiquito" />
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <Field label="Días feriado pendientes">
            <input type="number" step="0.5" className={inp} value={form.diasFeriadoPendiente} onChange={e => set('diasFeriadoPendiente', e.target.value)} />
            <Auto valor={form.diasFeriadoPendiente} sugerido={sugerido.diasFeriadoPendiente}
              fuente="el saldo de vacaciones (devengado − tomado)" onRestaurar={() => restaurar('diasFeriadoPendiente')}
              formato={v => `${v} días`} />
            {calc && (
              <p className="text-[14px] text-cuaderno-grafito mt-0.5 leading-snug">
                Son los días de años anteriores que no alcanzó a tomar. El proporcional
                del período en curso ({calc.feriadoPropDias} días) se calcula aparte,
                desde el último aniversario del contrato.
              </p>
            )}
          </Field>
          {vac && (
            <div className="sm:col-span-2 rounded-md border border-cuaderno-renglon bg-cuaderno-papel px-4 py-3 text-[14px] text-cuaderno-tinta">
              <p className=" text-cuaderno-grafito text-[13px] mb-1.5">
                Feriado al {form.fechaTermino} · {vac.diasAnual} días hábiles por año
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-1">
                {vac.corte && <span>Saldo inicial al {vac.corte}: <b>{vac.saldoInicial}</b></span>}
                <span>Devengado: <b>{vac.devengado}</b></span>
                <span>Tomado: <b>−{vac.tomados}</b> ({vac.solicitudes} solicitud{vac.solicitudes === 1 ? '' : 'es'})</span>
                <span>Saldo: <b>{vac.saldo}</b></span>
                <span>Proporcional año en curso: <b>{vac.proporcionalActual}</b></span>
                <span>Años anteriores: <b>{vac.pendienteAnteriores}</b></span>
              </div>
              {vac.pendienteAnteriores < 0 && (
                <p className="mt-1.5 text-cuaderno-tinta">Tomó {Math.abs(vac.pendienteAnteriores)} días por adelantado: se descuentan del proporcional.</p>
              )}
              {vac.sinSaldoInicial && (
                <p className="mt-1.5 text-cuaderno-margen ">
                  Sin saldo inicial en la ficha: se asume que no tomó vacaciones antes de registrarlas en FleetCore.
                  Si venía de Talana, carga en la ficha el saldo que tenía a la fecha de corte.
                </p>
              )}
            </div>
          )}
          <Field label="Remuneraciones pendientes ($)">
            <input type="text" className={inp} value={formatCLP(form.remuneracionesPendientes)} onChange={e => set('remuneracionesPendientes', parseCLP(e.target.value))} />
          </Field>
          <Field label="Aviso previo (Art. 161 CT)">
            <select className={inp} value={form.pagoAvisoPrevio} onChange={e => set('pagoAvisoPrevio', e.target.value)}>
              <option value="no">No aplica / ya dado</option>
              <option value="si">Sí — pagar 1 mes</option>
            </select>
            <Auto valor={form.pagoAvisoPrevio} sugerido={sugerido.pagoAvisoPrevio}
              fuente="la causal seleccionada" onRestaurar={() => restaurar('pagoAvisoPrevio')}
              formato={v => v === 'si' ? 'sí, pagar 1 mes' : 'no aplica'} />
          </Field>
        </div>

        {form.pagoAvisoPrevio === 'si' && form.causal && form.causal !== '161' && (
          <p className="text-[14px] text-cuaderno-margen -mt-2">
            La indemnización sustitutiva del aviso previo solo procede en la causal 161
            (necesidades de la empresa). Con la causal seleccionada no corresponde pagarla.
          </p>
        )}

        {form.causal === '161' && calc?.tieneIndemnizacion && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Imputación AFC — Art. 13 Ley 19.728 ($)">
              <input type="text" className={inp} value={formatCLP(form.imputacionAFC)}
                onChange={e => set('imputacionAFC', parseCLP(e.target.value))} placeholder="0" />
            </Field>
            <p className="text-[14px] text-cuaderno-grafito leading-snug self-end pb-2">
              Aporte del empleador a la cuenta individual de cesantía más su rentabilidad, según el
              certificado de la AFC. Se descuenta de la indemnización por años de servicio. Si el despido
              se declara injustificado, la Corte Suprema ha resuelto que no procede.
            </p>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Gratificación proporcional">
            <select className={inp} value={form.gratificacionYaPagada || 'si'}
              onChange={e => set('gratificacionYaPagada', e.target.value)}>
              <option value="si">Ya pagada mes a mes — no incluir</option>
              <option value="no">Pendiente — incluir en el finiquito</option>
            </select>
          </Field>
        </div>
        <p className="text-[14px] text-cuaderno-grafito -mt-2 leading-snug">
          Si la gratificación se paga garantizada en cada liquidación, volver a pagarla
          proporcional acá la duplica. Déjala en "no incluir" salvo que se pague una vez al año.
        </p>

        <Divider label="Descuentos" />
        <div className="grid grid-cols-2 gap-4">
          <Field label="Anticipo pendiente ($)">
            <input type="text" className={inp} value={formatCLP(form.anticipoPendiente)} onChange={e => set('anticipoPendiente', parseCLP(e.target.value))} />
          </Field>
          <Field label="Otros descuentos ($)">
            <input type="text" className={inp} value={formatCLP(form.otrosDescuentos)} onChange={e => set('otrosDescuentos', parseCLP(e.target.value))} />
          </Field>
        </div>

        {calc && (
          <>
            <Divider label="Resumen finiquito" />

            {!form.causal && (
              <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja px-4 py-3">
                <p className="text-[16px] text-cuaderno-margen">Falta la causal de término</p>
                <p className="text-[14px] text-cuaderno-margen mt-0.5 leading-snug">
                  La causal determina si corresponde indemnización por años de servicio.
                  Sin ella el cálculo muestra $0 en esa línea, y el Art. 162 exige indicarla
                  en la carta de aviso. No se puede guardar el finiquito sin causal.
                </p>
              </div>
            )}

            {/* Desglose completo: antes solo se mostraban 4 KPIs y el aviso previo
                sumaba al total sin aparecer, así que las cifras no cuadraban. */}
            <div className="rounded-md border border-cuaderno-renglon overflow-hidden">
              <table className="w-full text-[16px]">
                <tbody className="divide-y divide-cuaderno-renglon">
                  {[
                    ['Feriado proporcional',
                      // De dónde sale el número, para poder discutirlo con el
                      // trabajador sin recalcularlo a mano: aniversario, meses
                      // corridos desde ahí, y el valor del día.
                      calc.feriadoDetalle?.ultimoAniversario
                        ? `${calc.feriadoPropDias} días hábiles → ${calc.feriadoDetalle.diasCorridosProp} corridos (Art. 69) · ${calc.feriadoDetalle.mesesDesdeAniversario} meses desde el aniversario del ${calc.feriadoDetalle.ultimoAniversario} · día ${fmt(calc.feriadoDetalle.valorDiaCorrido)}`
                        : `${calc.feriadoPropDias} días hábiles · falta la fecha de inicio del contrato`,
                      calc.feriadoPropMonto],
                    ['Feriado pendiente',
                      `${calc.feriadoPendiente} días acumulados`,
                      calc.feriadoPendMonto],
                    ['Gratificación proporcional',
                      form.gratificacionYaPagada === 'si'
                        ? 'Ya pagada mes a mes — no se duplica'
                        : `${fmt(calc.gratMensualPagable)}/mes × ${calc.mesesFeriado.toFixed(1)} meses`,
                      calc.gratPropMonto],
                    ['Remuneración del mes en curso', '', calc.remMesEnCurso],
                    ['Remuneraciones pendientes', '', calc.remPendiente],
                    ['Indemnización por años de servicio',
                      calc.tieneIndemnizacion
                        ? `${calc.aniosIndemnizacion} año(s) × ${fmt(calc.baseIndem)}${calc.baseTopeada ? ' (base topeada a 90 UF)' : ''}`
                        : (form.causal ? 'No corresponde por la causal seleccionada' : 'Requiere causal'),
                      calc.indemMonto],
                    ['Indemnización por término de obra o faena',
                      `Art. 163 inc. 3° (Ley 21.122) — ${calc.indemObraMeses} mes(es) × ${String(calc.indemObraDiasPorMes).replace('.', ',')} días = ${String(calc.indemObraDias).replace('.', ',')} días × ${fmt(Math.round(calc.baseIndem / 30))}${calc.baseTopeada ? ' (base topeada a 90 UF)' : ''} · no imponible ni tributable`,
                      calc.indemObraMonto],
                    ['Indemnización sustitutiva del aviso previo',
                      form.pagoAvisoPrevio === 'si' ? 'Art. 161 — un mes de remuneración' : '',
                      calc.indemAvisoPrevio],
                  ].filter(([, , v]) => v > 0).map(([label, nota, v]) => (
                    <tr key={label}>
                      <td className="px-4 py-2">
                        <p className="text-cuaderno-tinta ">{label}</p>
                        {nota && <p className="text-[14px] text-cuaderno-grafito">{nota}</p>}
                      </td>
                      <td className="px-4 py-2 text-right text-cuaderno-tinta whitespace-nowrap"><Cifra valor={v} escala="pesos" color="heredar" vacio="0" /></td>
                    </tr>
                  ))}
                  <tr className="bg-cuaderno-papel">
                    <td className="px-4 py-2 text-cuaderno-tinta">TOTAL HABERES</td>
                    <td className="px-4 py-2 text-right text-cuaderno-tinta"><Cifra valor={calc.totalHaberes} escala="pesos" color="heredar" vacio="0" /></td>
                  </tr>

                  {calc.totalDescuentos > 0 && (
                    <>
                      {[
                        ['Anticipo pendiente', calc.anticipoPend],
                        ['Otros descuentos',   calc.otrosDescuentos],
                        ['Cotizaciones del mes de término', calc.totalDescPrev],
                      ].filter(([, v]) => v > 0).map(([label, v]) => (
                        <tr key={label}>
                          <td className="px-4 py-2 text-cuaderno-tinta">{label}</td>
                          <td className="px-4 py-2 text-right text-cuaderno-roja whitespace-nowrap">−<Cifra valor={v} escala="pesos" color="heredar" vacio="0" /></td>
                        </tr>
                      ))}
                      <tr className="bg-cuaderno-papel">
                        <td className="px-4 py-2 text-cuaderno-tinta">TOTAL DESCUENTOS</td>
                        <td className="px-4 py-2 text-right text-cuaderno-roja">−<Cifra valor={calc.totalDescuentos} escala="pesos" color="heredar" vacio="0" /></td>
                      </tr>
                    </>
                  )}
                </tbody>
                <tfoot>
                  <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                    <td className="px-4 py-3 text-cuaderno-tinta text-[14px]">Total finiquito</td>
                    <td className="px-4 py-3 text-right text-[20px]" style={{ color: '#2F6B4F' }}>
                      <Cifra valor={calc.totalFiniquito} escala="pesos" color="heredar" vacio="0" />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Estado del finiquito">
            <select className={inp} value={form.estado || 'borrador'} onChange={e => set('estado', e.target.value)}>
              <option value="borrador">Borrador</option>
              <option value="firmado">Firmado</option>
              <option value="pagado">Pagado</option>
              <option value="anulado">Anulado (no cuenta)</option>
            </select>
          </Field>
          <Field label="Estado de firma">
            <select className={inp} value={form.estadoFirma} onChange={e => set('estadoFirma', e.target.value)}>
              <option value="pendiente">Pendiente</option>
              <option value="firmado">Firmado</option>
              <option value="ratificado">Ratificado (ministro de fe)</option>
            </select>
          </Field>
          <Field label="Observaciones">
            <input className={inp} value={form.observaciones} onChange={e => set('observaciones', e.target.value)} />
          </Field>
        </div>

        <div className="flex justify-between items-center pt-2">
          {calc && (
            <button
              // Decía "Vista previa" y descargaba el archivo en silencio: sin
              // `{ preview: true }` el generador no devuelve blob, dispara la
              // descarga. El de liquidaciones sí abría el modal; este no.
              onClick={() => setPdfPreview({
                url: generarPDFFiniquito(form, trabajadorSel, contratoSel, { preview: true }),
                filename: `Finiquito — ${[trabajadorSel?.nombre, trabajadorSel?.apellidoPaterno].filter(Boolean).join(' ')}`,
              })}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-cuaderno-verde hover:bg-cuaderno-verde text-cuaderno-hoja text-[16px] rounded-md transition-colors">
              Vista previa PDF
            </button>
          )}
          <div className="flex gap-3 ml-auto">
            <CancelBtn onClose={onClose} />
            <SaveBtn saving={saving} onClick={handleSave} label={editData ? 'Actualizar finiquito' : 'Guardar finiquito'} />
          </div>
        </div>

        <PdfPreviewModal
          isOpen={!!pdfPreview}
          onClose={() => { if (pdfPreview?.url) URL.revokeObjectURL(pdfPreview.url); setPdfPreview(null); }}
          url={pdfPreview?.url}
          filename={pdfPreview?.filename}
        />
      </div>
    </Modal>
  );
}

// ─── SubirDocumentoAnexo ──────────────────────────────────────────────────────
function SubirDocumentoAnexo({ empresaId, trabajadorId, urlActual, nombreActual, onChange }) {
  const [progreso,   setProgreso]   = useState(null); // 0-100 mientras sube
  const [error,      setError]      = useState('');
  const inputRef = useRef(null);

  const TIPOS_PERMITIDOS = ['application/pdf','image/png','image/jpeg','image/jpg',
    'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
  const MAX_MB = 10;

  const handleArchivo = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');

    if (!TIPOS_PERMITIDOS.includes(file.type)) {
      setError('Solo se permiten PDF, Word o imágenes JPG/PNG.'); return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      setError(`El archivo supera los ${MAX_MB} MB.`); return;
    }
    if (!empresaId || !trabajadorId) {
      setError('Selecciona primero un trabajador.'); return;
    }

    const ruta = `empresas/${empresaId}/anexos/${trabajadorId}/${Date.now()}_${file.name}`;
    const storageRef = ref(storage, ruta);
    const task = uploadBytesResumable(storageRef, file);

    setProgreso(0);
    task.on('state_changed',
      snap => setProgreso(Math.round(snap.bytesTransferred / snap.totalBytes * 100)),
      err  => { setError('Error al subir: ' + err.message); setProgreso(null); },
      async () => {
        const url = await getDownloadURL(task.snapshot.ref);
        onChange(url, file.name);
        setProgreso(null);
      }
    );
  };

  const handleEliminar = () => {
    onChange('', '');
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <div className="space-y-2">
      <label className="block text-[14px] text-cuaderno-grafito ">
        Documento adjunto (PDF, Word, imagen — máx. {MAX_MB} MB)
      </label>

      {/* Archivo ya subido */}
      {urlActual ? (
        <div className="flex items-center gap-3 bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-4 py-3">
          <svg className="w-8 h-8 text-cuaderno-tinta flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
          </svg>
          <div className="flex-1 min-w-0">
            <p className="text-[16px] text-cuaderno-tinta truncate">{nombreActual || 'Documento adjunto'}</p>
            <a href={urlActual} target="_blank" rel="noreferrer"
              className="text-[14px] text-cuaderno-tinta hover:text-cuaderno-tinta ">
              Ver documento →
            </a>
          </div>
          <button onClick={handleEliminar}
            className="w-7 h-7 rounded-md bg-cuaderno-rosa hover:bg-cuaderno-rosa flex items-center justify-center text-cuaderno-roja transition-colors flex-shrink-0"
            title="Quitar documento">
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      ) : (
        /* Zona de subida */
        <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-cuaderno-columna hover:border-cuaderno-tinta rounded-md px-4 py-6 cursor-pointer transition-colors bg-cuaderno-hoja hover:bg-cuaderno-lavanda/60">
          <svg className="w-8 h-8 text-cuaderno-columna" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
          </svg>
          <div className="text-center">
            <p className="text-[16px] text-cuaderno-grafito">Haz clic para subir</p>
            <p className="text-[14px] text-cuaderno-grafito mt-0.5">PDF, Word, JPG o PNG</p>
          </div>
          <input ref={inputRef} type="file" className="hidden"
            accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"
            onChange={handleArchivo} />
        </label>
      )}

      {/* Barra de progreso */}
      {progreso !== null && (
        <div className="space-y-1">
          <div className="flex justify-between text-[14px] text-cuaderno-grafito">
            <span>Subiendo…</span><span>{progreso}%</span>
          </div>
          <div className="h-1.5 bg-cuaderno-papel rounded-full overflow-hidden">
            <div className="h-full bg-cuaderno-tinta rounded-full transition-all"
              style={{ width: `${progreso}%` }} />
          </div>
        </div>
      )}

      {error && <p className="text-[14px] text-cuaderno-roja ">{error}</p>}
    </div>
  );
}

// ─── AnexoModal ───────────────────────────────────────────────────────────────

function AnexoModal({ isOpen, onClose, editData, contratos, trabajadores, nroAnexo, onSaved }) {
  const { empresaId, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const empty = {
    trabajadorId: '', contratoId: '', tipo: '',
    fechaAnexo: hoyISO(),
    descripcion: '',
    // Aumento sueldo base
    sueldoBase: '',
    // Aumento haberes (sueldo + no imponibles)
    bonoColacion: '', bonoMovilizacion: '', viaticos: '',
    // Aumento general
    nuevoSueldo: '', bonoProduccion: '',
    // Cargo
    nuevoCargo: '', centroCosto: '', funciones: '',
    // Jornada
    jornada: '', jornadaHorasSemanales: '', jornadaHoraEntrada: '',
    jornadaHoraSalida: '', jornadaDias: [], jornadaDescripcion: '',
    // Lugar
    lugarTrabajo: '',
    // Empresa
    nuevaEmpresa: '',
    // Prórroga
    fechaFin: '',
    // Otros bonos
    bonoColacionOtros: '', bonoMovilizacionOtros: '', viaticosOtros: '',
    horasExtra: '', valorHoraExtra: '',
    // Otro (con documento)
    otroDetalle: '', urlDocumento: '', nombreDocumento: '',
    estado: 'vigente',
  };
  const [form,   setForm]   = useState(empty);
  const [saving, setSaving] = useState(false);
  const [pdfPreview, setPdfPreview] = useState(null);

  useEffect(() => {
    // `editData` es la fila enriquecida de la tabla: trae `_trabajador`,
    // `_contrato` y `_calc`, que no pertenecen al documento y rompen el
    // guardado (Firestore rechaza `undefined`). Se filtran al cargar, no al
    // guardar, para que el formulario trabaje siempre con campos limpios.
    const limpio = editData
      ? Object.fromEntries(Object.entries(editData).filter(([k, v]) => !k.startsWith('_') && v !== undefined))
      : null;
    setForm(limpio ? { ...empty, ...limpio } : empty);
  }, [editData, isOpen]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  // Auto fecha = día siguiente al vencimiento del contrato
  const handleContrato = (cid) => {
    const contrato = contratos?.find(c => c.id === cid);
    let fechaAnexo = form.fechaAnexo;
    if (contrato?.fechaFin) {
      fechaAnexo = sumarDias(contrato.fechaFin, 1);
    }
    set('contratoId', cid);
    setForm(f => ({ ...f, contratoId: cid, fechaAnexo }));
  };

  const handleTrabajador = (tid) => {
    const contrato = contratos?.find(c => c.trabajadorId === tid && c.estado === 'vigente');
    setForm(f => ({ ...f, trabajadorId: tid, contratoId: contrato?.id || '' }));
    if (contrato?.fechaFin) {
      setForm(f => ({ ...f, trabajadorId: tid, contratoId: contrato.id, fechaAnexo: sumarDias(contrato.fechaFin, 1) }));
    } else {
      setForm(f => ({ ...f, trabajadorId: tid, contratoId: contrato?.id || '' }));
    }
  };

  const handleSave = async () => {
    if (!form.trabajadorId || !form.contratoId || !form.tipo || !form.fechaAnexo) {
      alert('Trabajador, contrato, tipo y fecha son obligatorios.'); return;
    }
    setSaving(true);
    try {
      // Doble resguardo: aunque el formulario ya entra limpio, cualquier campo
      // que quede en `undefined` —una causal sin elegir, un monto vacío— hace
      // que updateDoc lance "Unsupported field value" y la pantalla solo diga
      // "Error". Por eso se filtra también acá.
      const payload = Object.fromEntries(
        Object.entries({ ...form, updatedAt: serverTimestamp() })
          .filter(([k, v]) => !k.startsWith('_') && v !== undefined)
      );
      let anexoId = editData?.id;
      if (anexoId) {
        await updateDoc(doc(db, 'empresas', empresaId, 'anexos', anexoId), payload);
      } else {
        const ref = await addDoc(collection(db, 'empresas', empresaId, 'anexos'), { ...payload, createdAt: serverTimestamp() });
        anexoId = ref.id;
      }
      // El anexo modifica el contrato: sueldo, jornada, fecha de término, tipo.
      // Antes solo se guardaba el anexo y el contrato quedaba igual.
      try {
        await aplicarAnexo(empresaId, anexoId, { ...form, id: anexoId });
      } catch (e) {
        alert(`El anexo se guardó, pero no se pudo actualizar el contrato: ${e.message}`);
      }
      onSaved?.(); onClose();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };

  const contratoSel   = contratos?.find(c => c.id === form.contratoId);
  // Art. 159 N°4: la segunda renovación de un plazo fijo lo transforma en
  // indefinido por el solo ministerio de la ley.
  const segundaProrroga = form.tipo === 'prorroga' && !editData && prorrogasDe(contratoSel) >= 1;
  const trabajadorSel = trabajadores?.find(t => t.id === form.trabajadorId);
  const fmt = n => n ? `$${parseInt(n).toLocaleString('es-CL')}` : '';

  const DIAS_SEMANA = ['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];

  return (
    <Modal isOpen={isOpen} onClose={onClose}
      title={editData ? 'Editar Anexo' : `Nuevo Anexo${nroAnexo ? ` N°${nroAnexo}` : ''}`}
      subtitle="Modificación contractual · Art. 11 Código del Trabajo"
      maxWidth="max-w-2xl">
      <div className="space-y-5">

        {/* ── Datos base ── */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Trabajador" required>
            <select className={inp} value={form.trabajadorId} onChange={e => handleTrabajador(e.target.value)}>
              <option value="">Seleccionar trabajador…</option>
              {(trabajadores || []).sort((a, b) => a.apellidoPaterno?.localeCompare(b.apellidoPaterno)).map(t => (
                <option key={t.id} value={t.id}>{t.apellidoPaterno} {t.nombre}</option>
              ))}
            </select>
          </Field>
          <Field label="Contrato" required>
            <select className={inp} value={form.contratoId} onChange={e => handleContrato(e.target.value)}>
              <option value="">Seleccionar contrato…</option>
              {(contratos || []).filter(c => c.trabajadorId === form.trabajadorId).map(c => (
                <option key={c.id} value={c.id}>{c.tipoContrato} — {c.empresa} ({c.estado}){c.fechaFin ? ` · vence ${c.fechaFin}` : ''}</option>
              ))}
            </select>
          </Field>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Tipo de anexo" required>
            <select className={inp} value={form.tipo} onChange={e => set('tipo', e.target.value)}>
              <option value="">Seleccionar tipo…</option>
              {TIPOS_ANEXO.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </Field>
          <Field label="Fecha del anexo" required>
            <input type="date" className={inp} value={form.fechaAnexo} onChange={e => set('fechaAnexo', e.target.value)} />
            {contratoSel?.fechaFin && (
              <p className="text-[13px] text-cuaderno-tinta mt-1">
                Auto-calculada: día siguiente al vencimiento ({contratoSel.fechaFin})
              </p>
            )}
          </Field>
        </div>

        {/* ══ CAMPOS POR TIPO ══ */}

        {/* Aumento sueldo base */}
        {form.tipo === 'aumento_sueldo_base' && (
          <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja p-4 space-y-3">
            <p className="text-[14px] text-cuaderno-verde ">Nuevo sueldo base imponible</p>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Sueldo base anterior ($)">
                <input type="number" className={inp} value={contratoSel?.sueldoBase || ''} disabled
                  style={{opacity:0.6, background:'#C9D6E6'}} />
              </Field>
              <Field label="Nuevo sueldo base ($)" required>
                <input type="number" className={inp} value={form.sueldoBase}
                  onChange={e => set('sueldoBase', e.target.value)} placeholder="Ej: 850000" />
              </Field>
            </div>
            {contratoSel?.sueldoBase && form.sueldoBase && (
              <div className="text-[14px] text-cuaderno-verde bg-cuaderno-hoja rounded-md px-3 py-2">
                Variación: +${(parseInt(form.sueldoBase)-parseInt(contratoSel.sueldoBase)).toLocaleString('es-CL')}
                {' '}(+{Math.round(((parseInt(form.sueldoBase)-parseInt(contratoSel.sueldoBase))/parseInt(contratoSel.sueldoBase))*100)}%)
              </div>
            )}
          </div>
        )}

        {/* Aumento sueldo base + no imponibles */}
        {form.tipo === 'aumento_haberes' && (
          <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja p-4 space-y-3">
            <p className="text-[14px] text-cuaderno-verde ">Sueldo base + haberes no imponibles</p>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Nuevo sueldo base ($)" required>
                <input type="number" className={inp} value={form.sueldoBase}
                  onChange={e => set('sueldoBase', e.target.value)} placeholder="Imponible" />
              </Field>
              <Field label="Bono colación ($)">
                <input type="number" className={inp} value={form.bonoColacion}
                  onChange={e => set('bonoColacion', e.target.value)} placeholder="No imponible" />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Bono movilización ($)">
                <input type="number" className={inp} value={form.bonoMovilizacion}
                  onChange={e => set('bonoMovilizacion', e.target.value)} placeholder="No imponible" />
              </Field>
              <Field label="Viáticos ($)">
                <input type="number" className={inp} value={form.viaticos}
                  onChange={e => set('viaticos', e.target.value)} placeholder="No imponible" />
              </Field>
            </div>
          </div>
        )}

        {/* Aumento general (compatibilidad) */}
        {form.tipo === 'aumento_sueldo' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Nuevo sueldo base ($)" required>
              <input type="text" className={inp} value={formatCLP(form.nuevoSueldo)} onChange={e => set('nuevoSueldo', parseCLP(e.target.value))} />
            </Field>
            {contratoSel?.sueldoBase && form.nuevoSueldo && (
              <div className="flex items-end pb-2.5">
                <div className="text-[14px] text-cuaderno-verde bg-cuaderno-hoja border border-cuaderno-columna rounded-md px-3 py-2.5 w-full">
                  Variación: +${(parseInt(form.nuevoSueldo)-parseInt(contratoSel.sueldoBase)).toLocaleString('es-CL')}
                  {' '}(+{Math.round(((parseInt(form.nuevoSueldo)-parseInt(contratoSel.sueldoBase))/parseInt(contratoSel.sueldoBase))*100)}%)
                </div>
              </div>
            )}
          </div>
        )}

        {/* Cambio cargo */}
        {form.tipo === 'cambio_cargo' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Nuevo cargo">
              <input className={inp} value={form.nuevoCargo} onChange={e => set('nuevoCargo', e.target.value)} placeholder="Nuevo cargo o función" />
            </Field>
            <Field label="Centro de costo">
              <input className={inp} value={form.centroCosto} onChange={e => set('centroCosto', e.target.value)} placeholder="Área o proyecto" />
            </Field>
          </div>
        )}

        {/* Cambio jornada — CON DETALLE */}
        {form.tipo === 'cambio_jornada' && (
          <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja p-4 space-y-3">
            <p className="text-[14px] text-cuaderno-tinta ">Nueva jornada (Art. 22 CT)</p>
            <Field label="Tipo de jornada">
              <select className={inp} value={form.jornada} onChange={e => set('jornada', e.target.value)}>
                <option value="">Seleccionar…</option>
                {JORNADAS.map(j => <option key={j}>{j}</option>)}
              </select>
            </Field>
            {(form.jornada === 'Otro' || form.jornada === '') && (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <Field label="Horas semanales">
                    <input type="number" className={inp} value={form.jornadaHorasSemanales}
                      onChange={e => set('jornadaHorasSemanales', e.target.value)} placeholder="Ej: 36" />
                  </Field>
                  <Field label="Hora entrada">
                    <input type="time" className={inp} value={form.jornadaHoraEntrada}
                      onChange={e => set('jornadaHoraEntrada', e.target.value)} />
                  </Field>
                  <Field label="Hora salida">
                    <input type="time" className={inp} value={form.jornadaHoraSalida}
                      onChange={e => set('jornadaHoraSalida', e.target.value)} />
                  </Field>
                </div>
                <div>
                  <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Días de trabajo</label>
                  <div className="flex gap-2 flex-wrap">
                    {DIAS_SEMANA.map(dia => (
                      <label key={dia} className="flex items-center gap-1.5 cursor-pointer">
                        <input type="checkbox"
                          checked={(form.jornadaDias || []).includes(dia)}
                          onChange={e => {
                            const dias = form.jornadaDias || [];
                            set('jornadaDias', e.target.checked ? [...dias, dia] : dias.filter(d => d !== dia));
                          }}
                          className="rounded" />
                        <span className="text-[14px] text-cuaderno-tinta">{dia.slice(0,3)}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </>
            )}
            <Field label="Descripción de la jornada (para el documento)">
              <textarea className={inp} rows={2} value={form.jornadaDescripcion}
                onChange={e => set('jornadaDescripcion', e.target.value)}
                placeholder="Ej: De lunes a viernes de 08:00 a 17:00 hrs con 1 hora de colación…" />
            </Field>
          </div>
        )}

        {/* Cambio empresa */}
        {form.tipo === 'cambio_empresa' && (
          <Field label="Nueva empresa">
            <select className={inp} value={form.nuevaEmpresa} onChange={e => set('nuevaEmpresa', e.target.value)}>
              <option value="">Seleccionar…</option>
              {EMPRESAS.map(e => <option key={e}>{e}</option>)}
            </select>
          </Field>
        )}

        {/* Prórroga */}
        {segundaProrroga && (
          <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja px-4 py-3 text-[14px] text-cuaderno-roja leading-snug">
            <strong>Esta sería la segunda prórroga de este contrato.</strong> Por el Art. 159 N°4 del Código del
            Trabajo, la segunda renovación lo convierte en indefinido. Corresponde un anexo de
            «Conversión a contrato indefinido», no una nueva prórroga.
          </div>
        )}
        {form.tipo === 'prorroga' && (
          <Field label="Nueva fecha de término">
            <input type="date" className={inp} value={form.fechaFin} onChange={e => set('fechaFin', e.target.value)} />
          </Field>
        )}

        {/* Conversión a indefinido */}
        {form.tipo === 'conversion_indefinido' && (
          <div className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja p-4 space-y-2">
            <p className="text-[14px] text-cuaderno-verde ">Conversión a contrato indefinido</p>
            <p className="text-[14px] text-cuaderno-verde">
              Conforme al Art. 159 N°4 del Código del Trabajo, el contrato de plazo fijo se convierte en contrato de duración indefinida a contar de la fecha de este anexo.
            </p>
            {contratoSel?.fechaFin && (
              <div className="text-[14px] text-cuaderno-verde bg-cuaderno-hoja rounded-md px-3 py-2">
                Contrato actual vence: {contratoSel.fechaFin} · El anexo formaliza la conversión.
              </div>
            )}
          </div>
        )}

        {/* Otros bonos */}
        {form.tipo === 'otros_bonos' && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Field label="Colación ($)">
              <input type="number" className={inp} value={form.bonoColacionOtros} onChange={e => set('bonoColacionOtros', e.target.value)} placeholder="0" />
            </Field>
            <Field label="Movilización ($)">
              <input type="number" className={inp} value={form.bonoMovilizacionOtros} onChange={e => set('bonoMovilizacionOtros', e.target.value)} placeholder="0" />
            </Field>
            <Field label="Viáticos ($)">
              <input type="number" className={inp} value={form.viaticosOtros} onChange={e => set('viaticosOtros', e.target.value)} placeholder="0" />
            </Field>
            <Field label="Hrs extra/sem">
              <input type="number" className={inp} value={form.horasExtra} onChange={e => set('horasExtra', e.target.value)} placeholder="0" />
            </Field>
          </div>
        )}

        {/* Otro — con texto y subida a Storage */}
        {form.tipo === 'otro' && (
          <div className="rounded-md border border-cuaderno-renglon bg-cuaderno-papel/60 p-4 space-y-3">
            <p className="text-[14px] text-cuaderno-grafito ">Detalle de la modificación</p>
            <Field label="Descripción del anexo (aparecerá en el documento)">
              <textarea className={inp} rows={3} value={form.otroDetalle}
                onChange={e => set('otroDetalle', e.target.value)}
                placeholder="Describe con precisión la modificación acordada…" />
            </Field>
            <SubirDocumentoAnexo
              empresaId={empresaId}
              trabajadorId={form.trabajadorId}
              urlActual={form.urlDocumento}
              nombreActual={form.nombreDocumento}
              onChange={(url, nombre) => setForm(f => ({ ...f, urlDocumento: url, nombreDocumento: nombre }))}
            />
          </div>
        )}

        {/* Descripción adicional (todos los tipos excepto "otro") */}
        {form.tipo && form.tipo !== 'otro' && (
          <Field label="Notas adicionales (opcional)">
            <textarea className={inp} rows={2} value={form.descripcion}
              onChange={e => set('descripcion', e.target.value)}
              placeholder="Observaciones o condiciones adicionales…" />
          </Field>
        )}

        <Field label="Estado">
          <select className={inp} value={form.estado} onChange={e => set('estado', e.target.value)}>
            <option value="vigente">Vigente</option>
            <option value="anulado">Anulado</option>
          </select>
        </Field>

        <div className="flex justify-between items-center pt-2">
          {trabajadorSel && contratoSel && form.tipo && (
            <button onClick={() => generarPDFAnexo(form, contratoSel, trabajadorSel, nroAnexo || 1)}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-cuaderno-verde hover:bg-cuaderno-verde text-cuaderno-hoja text-[16px] rounded-md transition-colors">
              Vista previa PDF
            </button>
          )}
          <div className="flex gap-3 ml-auto">
            <CancelBtn onClose={onClose} />
            <SaveBtn saving={saving} onClick={handleSave} label={editData ? 'Actualizar anexo' : 'Guardar anexo'} />
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ─── HistorialModal ───────────────────────────────────────────────────────────

function HistorialModal({ isOpen, onClose, trabajador, contratos, anexos, liquidaciones, finiquitos }) {
  const { empresaId, empresa, subEmpresasNames: EMPRESAS = [] } = useEmpresa();
  const [tab, setTab] = useState('contratos');
  const [pdfPreview, setPdfPreview] = useState(null);
  // Documentos adjuntos
  const [documentos,     setDocumentos]     = useState([]);
  const [loadingDocs,    setLoadingDocs]    = useState(false);
  const [subiendoDoc,    setSubiendoDoc]    = useState(false);
  const [progresoDoc,    setProgresoDoc]    = useState(null);
  const [errorDoc,       setErrorDoc]       = useState('');
  const inputDocRef = useRef(null);

  useEffect(() => { setTab('contratos'); setDocumentos([]); setErrorDoc(''); }, [trabajador]);

  // Cargar documentos del trabajador desde Firestore
  useEffect(() => {
    if (!isOpen || !trabajador || !empresaId || tab !== 'documentos') return;
    setLoadingDocs(true);
    getDocs(query(
      collection(db, 'empresas', empresaId, 'documentos_trabajadores'),
      orderBy('createdAt', 'desc')
    )).then(snap => {
      setDocumentos(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(d => d.trabajadorId === trabajador.id));
    }).catch(console.error).finally(() => setLoadingDocs(false));
  }, [isOpen, trabajador, empresaId, tab]);

  if (!trabajador || !isOpen) return null;

  const misContratos     = (contratos     || []).filter(c => c.trabajadorId === trabajador.id).sort((a, b) => new Date(b.fechaInicio || 0) - new Date(a.fechaInicio || 0));
  const misAnexos        = (anexos        || []).filter(a => a.trabajadorId === trabajador.id).sort((a, b) => new Date(b.fechaAnexo  || 0) - new Date(a.fechaAnexo  || 0));
  const misLiquidaciones = (liquidaciones || []).filter(l => l.trabajadorId === trabajador.id).sort((a, b) => `${b.anio}${b.mes}`.localeCompare(`${a.anio}${a.mes}`));
  const misFiniquitos    = (finiquitos    || []).filter(f => f.trabajadorId === trabajador.id);

  const contratoVigente = misContratos.find(c => c.estado === 'vigente');
  const { anios, meses } = contratoVigente
    ? calcularAntiguedad(contratoVigente.fechaInicio, hoyISO())
    : { anios: 0, meses: 0 };

  const fmt = n => `$${(n || 0).toLocaleString('es-CL')}`;

  const tipoBadge = {
    aumento_sueldo: 'bg-cuaderno-menta text-cuaderno-verde', cambio_cargo: 'bg-cuaderno-papel text-cuaderno-tinta',
    cambio_jornada: 'bg-cuaderno-papel text-cuaderno-tinta', prorroga: 'bg-cuaderno-durazno text-cuaderno-margen',
    cambio_empresa: 'bg-cuaderno-papel text-cuaderno-tinta', otro: 'bg-cuaderno-papel text-cuaderno-tinta',
    aumento_sueldo_base: 'bg-cuaderno-menta text-cuaderno-verde',
    aumento_haberes: 'bg-cuaderno-menta text-cuaderno-verde',
  };

  // Subir documento a Storage
  const handleSubirDocumento = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorDoc('');
    const TIPOS_OK = ['application/pdf','image/png','image/jpeg','application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
    if (!TIPOS_OK.includes(file.type)) { setErrorDoc('Solo PDF, Word o imágenes.'); return; }
    if (file.size > 15 * 1024 * 1024)  { setErrorDoc('Máximo 15 MB.'); return; }

    setSubiendoDoc(true); setProgresoDoc(0);
    try {
      const ruta = `empresas/${empresaId}/documentos/${trabajador.id}/${Date.now()}_${file.name}`;
      const storageRef = ref(storage, ruta);
      const task = uploadBytesResumable(storageRef, file);
      task.on('state_changed',
        snap => setProgresoDoc(Math.round(snap.bytesTransferred / snap.totalBytes * 100)),
        err  => { setErrorDoc('Error: ' + err.message); setSubiendoDoc(false); setProgresoDoc(null); },
        async () => {
          const url = await getDownloadURL(task.snapshot.ref);
          const nuevoDoc = {
            trabajadorId: trabajador.id,
            nombre: file.name,
            url,
            tipo: file.type,
            tamaño: file.size,
            ruta,
            createdAt: serverTimestamp(),
          };
          await addDoc(collection(db, 'empresas', empresaId, 'documentos_trabajadores'), nuevoDoc);
          setDocumentos(prev => [{ ...nuevoDoc, id: Date.now().toString(), createdAt: { seconds: Date.now()/1000 } }, ...prev]);
          setSubiendoDoc(false); setProgresoDoc(null);
          if (inputDocRef.current) inputDocRef.current.value = '';
        }
      );
    } catch(err) { setErrorDoc('Error: ' + err.message); setSubiendoDoc(false); setProgresoDoc(null); }
  };

  const handleEliminarDoc = async (docItem) => {
    if (!confirm(`¿Eliminar "${docItem.nombre}"?`)) return;
    try {
      await deleteDoc(doc(db, 'empresas', empresaId, 'documentos_trabajadores', docItem.id));
      if (docItem.ruta) { try { await deleteObject(ref(storage, docItem.ruta)); } catch {} }
      setDocumentos(prev => prev.filter(d => d.id !== docItem.id));
    } catch(err) { alert('Error al eliminar: ' + err.message); }
  };

  const iconoTipoDoc = (tipo) => {
    if (tipo?.includes('pdf'))   return '';
    if (tipo?.includes('image')) return '';
    if (tipo?.includes('word') || tipo?.includes('document')) return '';
    return '';
  };

  const TABS = [
    { id: 'contratos',    label: `Contratos (${misContratos.length})` },
    { id: 'anexos',       label: `Anexos (${misAnexos.length})` },
    { id: 'liquidaciones',label: `Liquidaciones (${misLiquidaciones.length})` },
    { id: 'finiquitos',   label: `Finiquitos (${misFiniquitos.length})` },
    { id: 'documentos',   label: `Documentos (${documentos.length})` },
  ];

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose}
      title={`Historial — ${trabajador.nombre} ${trabajador.apellidoPaterno}`}
      subtitle={`RUT ${trabajador.rut} · ${anios}a ${meses}m de antigüedad`}
      maxWidth="max-w-3xl">
      <div className="space-y-4">

        <div className="grid grid-cols-5 gap-2">
          {[
            { label: 'Contratos', value: misContratos.length, color: 'text-cuaderno-tinta' },
            { label: 'Anexos', value: misAnexos.length, color: 'text-cuaderno-tinta' },
            { label: 'Liquidaciones',value: misLiquidaciones.length, color: 'text-cuaderno-verde' },
            { label: 'Finiquitos', value: misFiniquitos.length, color: 'text-cuaderno-roja' },
            { label: 'Documentos', value: documentos.length, color: 'text-cuaderno-tinta' },
          ].map(({ label, value, color }) => (
            <div key={label} className="rounded-md border border-cuaderno-renglon px-2 py-3 text-center bg-cuaderno-hoja ">
              <p className={`text-[22px] ${color}`}>{value}</p>
              <p className="text-[13px] text-cuaderno-grafito mt-0.5">{label}</p>
            </div>
          ))}
        </div>

        <div className="flex border-b border-cuaderno-renglon overflow-x-auto">
          {TABS.map(t => (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`px-4 py-2.5 text-[14px] transition-colors border-b-2 -mb-px whitespace-nowrap ${
                tab === t.id ? 'border-cuaderno-tinta text-cuaderno-tinta' : 'border-transparent text-cuaderno-grafito hover:text-cuaderno-tinta'
              }`}>
              {t.label}
            </button>
          ))}
        </div>

        <div className="min-h-[200px]">

          {/* ── CONTRATOS ── */}
          {tab === 'contratos' && (
            <div className="space-y-2">
              {misContratos.length === 0 ? (
                <p className="text-[16px] text-cuaderno-grafito text-center py-8">Sin contratos registrados</p>
              ) : misContratos.map(c => (
                <div key={c.id} className="rounded-md border border-cuaderno-renglon px-4 py-3 hover:bg-cuaderno-papel/60 transition-colors">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className={`text-[13px] px-2 py-0.5 rounded-full ${c.estado === 'vigente' ? 'bg-cuaderno-menta text-cuaderno-verde' : 'bg-cuaderno-papel text-cuaderno-grafito'}`}>
                        {c.estado}
                      </span>
                      <span className="text-[16px] text-cuaderno-tinta">{c.tipoContrato}</span>
                      {c.cargo && <span className="text-[16px] text-cuaderno-grafito">· {c.cargo}</span>}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] text-cuaderno-tinta"><Cifra valor={c.sueldoBase} escala="pesos" color="heredar" vacio="0" /></span>
                      <button onClick={() => setPdfPreview({ url: generarPDFContrato(c, trabajador, { preview: true }), filename: 'Contrato de Trabajo' })}
                        className="p-1.5 hover:bg-cuaderno-hoja text-cuaderno-verde rounded-md transition-colors" title="Ver PDF contrato">
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                      </button>
                    </div>
                  </div>
                  <p className="text-[14px] text-cuaderno-grafito mt-1">{c.fechaInicio} — {c.fechaFin || 'Indefinido'} · {c.empresa}</p>
                </div>
              ))}
            </div>
          )}

          {/* ── ANEXOS ── */}
          {tab === 'anexos' && (
            <div className="space-y-2">
              {misAnexos.length === 0 ? (
                <p className="text-[16px] text-cuaderno-grafito text-center py-8">Sin anexos registrados</p>
              ) : misAnexos.map((a, i) => {
                const tipoLabel = TIPOS_ANEXO.find(t => t.value === a.tipo)?.label || a.tipo;
                const contratoA = misContratos.find(c => c.id === a.contratoId);
                return (
                  <div key={a.id} className="rounded-md border border-cuaderno-renglon px-4 py-3 hover:bg-cuaderno-papel/60 transition-colors">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] text-cuaderno-grafito">N°{misAnexos.length - i}</span>
                        <span className={`text-[13px] px-2 py-0.5 rounded-full ${tipoBadge[a.tipo] || 'bg-cuaderno-papel text-cuaderno-tinta'}`}>{tipoLabel}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-[14px] text-cuaderno-grafito">{a.fechaAnexo}</span>
                        {/* Si tipo=otro con doc propio → abrir ese archivo; si no → PDF FleetCore */}
                        {a.tipo === 'otro' && a.urlDocumento ? (
                          <a href={a.urlDocumento} target="_blank" rel="noreferrer"
                            className="p-1.5 hover:bg-cuaderno-hoja text-cuaderno-grafito hover:text-cuaderno-tinta rounded-md transition-colors" title="Ver documento adjunto">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13"/></svg>
                          </a>
                        ) : (
                          <button onClick={() => setPdfPreview({ url: generarPDFAnexo(a, contratoA, trabajador, misAnexos.length - i, { preview: true }), filename: `Anexo — ${tipoLabel}` })}
                            className="p-1.5 hover:bg-cuaderno-hoja text-cuaderno-verde rounded-md transition-colors" title="Ver PDF anexo">
                            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                          </button>
                        )}
                      </div>
                    </div>
                    {a.descripcion && <p className="text-[14px] text-cuaderno-grafito mt-1.5">{a.descripcion}</p>}
                    {(a.nuevoSueldo || a.sueldoBase) && <p className="text-[14px] text-cuaderno-verde mt-1">Nuevo sueldo: <Cifra valor={a.nuevoSueldo || a.sueldoBase} escala="pesos" color="heredar" vacio="0" /></p>}
                    {a.nuevoCargo && <p className="text-[14px] text-cuaderno-tinta mt-1">Nuevo cargo: {a.nuevoCargo}</p>}
                  </div>
                );
              })}
            </div>
          )}

          {/* ── LIQUIDACIONES ── */}
          {tab === 'liquidaciones' && (
            <div className="space-y-2">
              {misLiquidaciones.length === 0 ? (
                <p className="text-[16px] text-cuaderno-grafito text-center py-8">Sin liquidaciones registradas</p>
              ) : misLiquidaciones.map(l => {
                const c    = misContratos.find(c => c.id === l.contratoId) || contratoVigente;
                const calc = c ? Calc.liquidacionDe(trabajador, c, l) : null;
                return (
                  <div key={l.id} className="rounded-md border border-cuaderno-renglon px-4 py-3 hover:bg-cuaderno-papel/60 transition-colors">
                    <div className="flex items-center justify-between">
                      <span className="text-[16px] text-cuaderno-tinta">{labelPeriodo(l)}</span>
                      <div className="flex items-center gap-2">
                        <span className={`text-[13px] px-2 py-0.5 rounded-full ${l.estado === 'pagado' ? 'bg-cuaderno-menta text-cuaderno-verde' : 'bg-cuaderno-durazno text-cuaderno-margen'}`}>
                          {l.estado || 'pendiente'}
                        </span>
                        <span className="text-[16px] text-cuaderno-verde">{calc ? fmt(calc.liquido) : '—'}</span>
                        {c && <button onClick={() => setPdfPreview({ url: generarPDFLiquidacion(l, trabajador, c, { preview: true, empresa }), filename: `Liquidación — ${labelPeriodo(l)}` })}
                          className="p-1.5 hover:bg-cuaderno-hoja text-cuaderno-verde rounded-md transition-colors" title="Ver PDF liquidación">
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                        </button>}
                      </div>
                    </div>
                    {calc && (
                      <p className="text-[14px] text-cuaderno-grafito mt-1">
                        Imponible: <Cifra valor={calc.imponible} escala="pesos" color="heredar" vacio="0" /> · AFP: -<Cifra valor={calc.afpM} escala="pesos" color="heredar" vacio="0" /> · Salud: -<Cifra valor={calc.salM} escala="pesos" color="heredar" vacio="0" />
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* ── FINIQUITOS ── */}
          {tab === 'finiquitos' && (
            <div className="space-y-2">
              {misFiniquitos.length === 0 ? (
                <p className="text-[16px] text-cuaderno-grafito text-center py-8">Sin finiquitos registrados</p>
              ) : misFiniquitos.map(f => {
                const contratoF = misContratos.find(c => c.id === f.contratoId);
                const calcF = f.fechaTermino && f.ultimaRemuneracion
                  ? calcularFiniquito(f, contratoF, trabajador) : null;
                const causalLabel = CAUSALES_TERMINO.find(c => c.codigo === f.causal)?.label || f.causal;
                return (
                  <div key={f.id} className="rounded-md border border-cuaderno-columna bg-cuaderno-hoja px-4 py-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[14px] text-cuaderno-tinta">{causalLabel}</span>
                      <div className="flex items-center gap-2">
                        <span className="text-[16px] text-cuaderno-verde">{calcF ? fmt(calcF.totalFiniquito) : '—'}</span>
                        <button onClick={() => setPdfPreview({ url: generarPDFFiniquito(f, trabajador, contratoF, { preview: true }), filename: `Finiquito — ${trabajador.nombre} ${trabajador.apellidoPaterno}` })}
                          className="p-1.5 hover:bg-cuaderno-hoja text-cuaderno-verde rounded-md transition-colors" title="Ver PDF finiquito">
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                        </button>
                      </div>
                    </div>
                    <p className="text-[14px] text-cuaderno-grafito mt-1">
                      F. término: {f.fechaTermino} ·
                      <span className={`ml-1 ${f.estadoFirma === 'ratificado' ? 'text-cuaderno-verde' : 'text-cuaderno-margen'}`}>
                        {f.estadoFirma || 'pendiente'}
                      </span>
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {/* ── DOCUMENTOS ── */}
          {tab === 'documentos' && (
            <div className="space-y-3">
              {/* Uploader */}
              <label className={`flex items-center gap-3 border-2 border-dashed rounded-md px-4 py-3 cursor-pointer transition-colors ${subiendoDoc ? 'border-cuaderno-columna bg-cuaderno-papel' : 'border-cuaderno-renglon hover:border-cuaderno-tinta hover:bg-cuaderno-lavanda/60'}`}>
                <svg className="w-5 h-5 text-cuaderno-grafito flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                </svg>
                <div className="flex-1 min-w-0">
                  {progresoDoc !== null ? (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[14px] text-cuaderno-grafito">
                        <span>Subiendo…</span><span>{progresoDoc}%</span>
                      </div>
                      <div className="h-1.5 bg-cuaderno-papel rounded-full overflow-hidden">
                        <div className="h-full bg-cuaderno-tinta rounded-full transition-all" style={{ width: `${progresoDoc}%` }} />
                      </div>
                    </div>
                  ) : (
                    <span className="text-[16px] text-cuaderno-grafito">
                      {subiendoDoc ? 'Procesando…' : 'Agregar documento (PDF, Word, imagen — máx. 15 MB)'}
                    </span>
                  )}
                </div>
                <input ref={inputDocRef} type="file" className="hidden"
                  accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"
                  onChange={handleSubirDocumento} disabled={subiendoDoc} />
              </label>
              {errorDoc && <p className="text-[14px] text-cuaderno-roja ">{errorDoc}</p>}

              {/* Lista documentos */}
              {loadingDocs ? (
                <div className="flex justify-center py-8">
                  <div className="w-6 h-6 rounded-full animate-spin" style={{border:'2px solid rgba(31,43,69,0.15)',borderTopColor:'#1F2B45'}} />
                </div>
              ) : documentos.length === 0 ? (
                <p className="text-[16px] text-cuaderno-grafito text-center py-6">Sin documentos adjuntos</p>
              ) : (
                <div className="space-y-2">
                  {documentos.map(d => (
                    <div key={d.id} className="flex items-center gap-3 rounded-md border border-cuaderno-renglon px-4 py-3 hover:bg-cuaderno-papel/60 transition-colors">
                      <span className="text-[22px] flex-shrink-0">{iconoTipoDoc(d.tipo)}</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-[16px] text-cuaderno-tinta truncate">{d.nombre}</p>
                        <p className="text-[14px] text-cuaderno-grafito">
                          {d.tamaño ? `${(d.tamaño / 1024).toFixed(0)} KB · ` : ''}
                          {d.createdAt?.seconds ? new Date(d.createdAt.seconds * 1000).toLocaleDateString('es-CL') : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <a href={d.url} target="_blank" rel="noreferrer"
                          className="p-1.5 hover:bg-cuaderno-hoja text-cuaderno-grafito hover:text-cuaderno-tinta rounded-md transition-colors" title="Ver / descargar">
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/></svg>
                        </a>
                        <button onClick={() => handleEliminarDoc(d)}
                          className="p-1.5 hover:bg-cuaderno-hoja text-cuaderno-roja rounded-md transition-colors" title="Eliminar">
                          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

        </div>
      </div>
      </Modal>
      <PdfPreviewModal isOpen={!!pdfPreview} onClose={() => { if (pdfPreview?.url) URL.revokeObjectURL(pdfPreview.url); setPdfPreview(null); }} url={pdfPreview?.url} filename={pdfPreview?.filename} />
    </>
  );
}

// ─── AsistenciaModal ──────────────────────────────────────────────────────────

function AsistenciaModal({ isOpen, onClose, editData, trabajadores, contratos, onSaved }) {
  const { empresaId } = useEmpresa();
  const hoy = new Date();
  const empty = {
    trabajadorId: '', contratoId: '',
    mes: String(hoy.getMonth() + 1).padStart(2, '0'),
    anio: String(hoy.getFullYear()),
    registros: {},
  };
  const [form,      setForm]      = useState(empty);
  const [saving,    setSaving]    = useState(false);
  const [diaActivo, setDiaActivo] = useState(null);
  const [formDia,   setFormDia]   = useState({ estado: 'trabajado', horasTrabajadas: '', observacion: '' });

  useEffect(() => {
    setForm(editData ? { ...empty, ...editData, registros: editData.registros || {} } : empty);
    setDiaActivo(null);
  }, [editData, isOpen]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const handleTrabajador = (tid) => {
    const contrato = contratos?.find(c => c.trabajadorId === tid && c.estado === 'vigente');
    setForm(f => ({ ...f, trabajadorId: tid, contratoId: contrato?.id || '' }));
  };

  const dias         = (form.mes && form.anio) ? diasDelMes(form.anio, form.mes) : [];
  const contratoSel  = contratos?.find(c => c.id === form.contratoId);
  const trabajadorSel= trabajadores?.find(t => t.id === form.trabajadorId);

  const handleDiaClick = (fecha) => {
    const reg = form.registros[fecha] || {};
    setFormDia({ estado: reg.estado || 'trabajado', horasTrabajadas: reg.horasTrabajadas || '', observacion: reg.observacion || '' });
    setDiaActivo(fecha);
  };

  const guardarDia = () => {
    setForm(f => ({ ...f, registros: { ...f.registros, [diaActivo]: { ...formDia } } }));
    setDiaActivo(null);
  };

  const handleSave = async () => {
    if (!form.trabajadorId || !form.mes || !form.anio) {
      alert('Selecciona trabajador, mes y año.'); return;
    }
    setSaving(true);
    try {
      // Doble resguardo: aunque el formulario ya entra limpio, cualquier campo
      // que quede en `undefined` —una causal sin elegir, un monto vacío— hace
      // que updateDoc lance "Unsupported field value" y la pantalla solo diga
      // "Error". Por eso se filtra también acá.
      const payload = Object.fromEntries(
        Object.entries({ ...form, updatedAt: serverTimestamp() })
          .filter(([k, v]) => !k.startsWith('_') && v !== undefined)
      );
      if (editData?.id) {
        await updateDoc(doc(db, 'empresas', empresaId, 'asistencia', editData.id), payload);
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'asistencia'), { ...payload, createdAt: serverTimestamp() });
      }
      onSaved?.(); onClose();
    } catch (e) { alert('Error: ' + e.message); }
    setSaving(false);
  };

  // Stats del mes
  let trabajados = 0, ausentes = 0, totalHExtra = 0;
  dias.forEach(d => {
    const reg = form.registros[d.fecha] || {};
    const { extra } = analizarDia(reg, contratoSel?.jornada);
    if (reg.estado === 'trabajado') trabajados++;
    if (reg.estado === 'ausente')   ausentes++;
    totalHExtra += extra;
  });

  const DIAS_CORTO = ['Do', 'Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá'];
  const estColor = {
    trabajado:  { bg: '#CFE8D5', border: '#2F6B4F', text: '#2F6B4F' },
    ausente:    { bg: '#F5CFCB', border: '#A3302A', text: '#A3302A' },
    feriado:    { bg: '#C9D6E6', border: '#1F2B45', text: '#1F2B45' },
    vacaciones: { bg: '#DCD6F0', border: '#1F2B45', text: '#1F2B45' },
    licencia:   { bg: '#F7DCC4', border: '#C9665A', text: '#C9665A' },
    permiso:    { bg: '#C9D6E6', border: '#5F635B', text: '#1F2B45' },
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose}
      title={editData ? 'Editar Registro Asistencia' : 'Nuevo Registro Asistencia'}
      subtitle="Control de jornada · Art. 31 CT · Límite horas extra"
      maxWidth="max-w-3xl">
      <div className="space-y-5">

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Field label="Trabajador" required>
            <select className={inp} value={form.trabajadorId} onChange={e => handleTrabajador(e.target.value)}>
              <option value="">Seleccionar…</option>
              {(trabajadores || []).sort((a, b) => a.apellidoPaterno?.localeCompare(b.apellidoPaterno)).map(t => (
                <option key={t.id} value={t.id}>{t.apellidoPaterno} {t.nombre}</option>
              ))}
            </select>
          </Field>
          <Field label="Mes" required>
            <select className={inp} value={form.mes} onChange={e => set('mes', e.target.value)}>
              {MESES.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}
            </select>
          </Field>
          <Field label="Año" required>
            <select className={inp} value={form.anio} onChange={e => set('anio', e.target.value)}>
              {[2023, 2024, 2025, 2026].map(y => <option key={y}>{y}</option>)}
            </select>
          </Field>
          <Field label="Contrato">
            <select className={inp} value={form.contratoId} onChange={e => set('contratoId', e.target.value)}>
              <option value="">Seleccionar…</option>
              {(contratos || []).filter(c => c.trabajadorId === form.trabajadorId).map(c => (
                <option key={c.id} value={c.id}>{c.tipoContrato} ({c.estado})</option>
              ))}
            </select>
          </Field>
        </div>

        {dias.length > 0 && (
          <div className="grid grid-cols-3 gap-3">
            {[
              { label: 'Días trabajados', value: trabajados, color: 'text-cuaderno-verde' },
              { label: 'Ausencias', value: ausentes, color: ausentes > 0 ? 'text-cuaderno-roja' : 'text-cuaderno-grafito' },
              { label: 'Horas extra', value: `${totalHExtra.toFixed(1)}h`, color: totalHExtra > 0 ? 'text-cuaderno-margen' : 'text-cuaderno-grafito' },
            ].map(({ label, value, color }) => (
              <div key={label} className="rounded-md border border-cuaderno-renglon px-3 py-2.5 text-center bg-cuaderno-hoja">
                <p className={`text-[22px] ${color}`}>{value}</p>
                <p className="text-[13px] text-cuaderno-grafito ">{label}</p>
              </div>
            ))}
          </div>
        )}

        {dias.length > 0 && (
          <div>
            <p className="text-[13px] text-cuaderno-grafito mb-2">
              Calendario · clic en un día para registrar
            </p>
            <div className="grid grid-cols-7 gap-1 mb-1">
              {DIAS_CORTO.map(d => (
                <div key={d} className="text-center text-[13px] text-cuaderno-grafito">{d}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {Array.from({ length: dias[0].diaSemana }).map((_, i) => <div key={`off-${i}`} />)}
              {dias.map(d => {
                const reg    = form.registros[d.fecha] || {};
                const est    = reg.estado;
                const colors = estColor[est] || {};
                const { extra } = analizarDia(reg, contratoSel?.jornada);
                return (
                  <button key={d.fecha} onClick={() => handleDiaClick(d.fecha)}
                    className="rounded-md p-1.5 text-center transition-all hover:scale-105 border"
                    style={{
                      background:   colors.bg     || (d.esFinSemana ? '#C9D6E6' : '#F5F8EF'),
                      borderColor:  colors.border  || '#C9D6E6',
                      opacity: d.esFinSemana && !est ? 0.5 : 1,
                    }}>
                    <p className="text-[14px] " style={{ color: colors.text || '#5F635B' }}>{d.dia}</p>
                    {extra > 0 && <p className="text-[13px] text-cuaderno-margen">+{extra}h</p>}
                    {est && <p className="text-[12px] truncate" style={{ color: colors.text }}>{est.slice(0, 3)}</p>}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-3 mt-3">
              {Object.entries(ESTADOS_DIA).map(([k, v]) => (
                <div key={k} className="flex items-center gap-1.5">
                  <div className="w-3 h-3 rounded-sm border" style={{ background: v.bg, borderColor: v.color }} />
                  <span className="text-[13px] text-cuaderno-grafito ">{v.label}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {diaActivo && (
          <div className="rounded-md border-2 border-cuaderno-columna bg-cuaderno-hoja p-4 space-y-3">
            <p className="text-[14px] text-cuaderno-tinta ">Registrar — {diaActivo}</p>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Estado">
                <select className={inp} value={formDia.estado} onChange={e => setFormDia(f => ({ ...f, estado: e.target.value }))}>
                  {Object.entries(ESTADOS_DIA).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
              </Field>
              <Field label="Horas trabajadas">
                <input type="number" step="0.5" className={inp} value={formDia.horasTrabajadas}
                  onChange={e => setFormDia(f => ({ ...f, horasTrabajadas: e.target.value }))}
                  placeholder={contratoSel ? String(Math.round(horasOrdinariasSemanales(contratoSel.jornada) / 5)) : '9'} />
              </Field>
              <Field label="Observación">
                <input className={inp} value={formDia.observacion}
                  onChange={e => setFormDia(f => ({ ...f, observacion: e.target.value }))} placeholder="Opcional" />
              </Field>
            </div>
            <div className="flex gap-2">
              <button onClick={guardarDia}
                className="px-4 py-2 bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja text-[14px] rounded-md transition-colors">
                ✓ Confirmar
              </button>
              <button onClick={() => setDiaActivo(null)}
                className="px-4 py-2 bg-cuaderno-separador hover:bg-cuaderno-separador text-cuaderno-tinta text-[14px] rounded-md transition-colors">
                Cancelar
              </button>
              {form.registros[diaActivo] && (
                <button onClick={() => {
                  setForm(f => { const r = { ...f.registros }; delete r[diaActivo]; return { ...f, registros: r }; });
                  setDiaActivo(null);
                }} className="px-4 py-2 bg-cuaderno-hoja hover:bg-cuaderno-rosa text-cuaderno-roja text-[14px] rounded-md transition-colors">
                  Borrar día
                </button>
              )}
            </div>
          </div>
        )}

        <div className="flex justify-between items-center pt-2">
          {editData && trabajadorSel && (
            <button onClick={() => exportarAsistenciaCSV(trabajadorSel, contratoSel, form.registros || {}, form.mes, form.anio)}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-cuaderno-verde hover:bg-cuaderno-verde text-cuaderno-hoja text-[16px] rounded-md transition-colors">
              Exportar CSV
            </button>
          )}
          <div className="flex gap-3 ml-auto">
            <CancelBtn onClose={onClose} />
            <SaveBtn saving={saving} onClick={handleSave} label={editData ? 'Actualizar registro' : 'Guardar registro'} />
          </div>
        </div>
      </div>
    </Modal>
  );
}

// ─── AusenciaModal ───────────────────────────────────────────────────────────

function AusenciaModal({ isOpen, onClose, editData, trabajadores, preselectedTrabajadorId, onSaved }) {
  const { empresaId } = useEmpresa();
  const empty = {
    trabajadorId: preselectedTrabajadorId || '',
    tipo: '',
    fechaDesde: hoyISO(),
    dias: '1',
    medioDia: false,
    esContinuacion: false,
    motivo: '',
    nroLicencia: '',
    nombreMedico: '',
    horaDesde: '',
    horas: '0',
    minutos: '0',
    observaciones: '',
  };

  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // La fila que llega de la tabla viene enriquecida con `_worker` y
    // `trabajadorNombre`. Si se guarda tal cual, Firestore rechaza el objeto
    // —`_worker` es `undefined` cuando el trabajador ya no está— y el usuario
    // solo ve "Error". Se limpian los campos derivados al cargar.
    const limpio = editData
      ? Object.fromEntries(Object.entries(editData).filter(([k, v]) => !k.startsWith('_') && v !== undefined))
      : null;
    setForm(limpio ? { ...empty, ...limpio } : { ...empty, trabajadorId: preselectedTrabajadorId || '' });
  }, [editData, isOpen, preselectedTrabajadorId]);

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const handleSave = async () => {
    if (!form.trabajadorId || !form.tipo || !form.fechaDesde) {
      alert('Trabajador, tipo de ausencia y fecha desde son obligatorios.');
      return;
    }
    setSaving(true);
    try {
      const payload = Object.fromEntries(
        Object.entries({
          ...form,
          dias: Number(form.dias) || 0,
          horas: Number(form.horas) || 0,
          minutos: Number(form.minutos) || 0,
          updatedAt: serverTimestamp(),
        }).filter(([k, v]) => !k.startsWith('_') && v !== undefined)
      );
      if (editData?.id) {
        await updateDoc(doc(db, 'empresas', empresaId, 'ausencias', editData.id), payload);
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'ausencias'), {
          ...payload,
          createdAt: serverTimestamp(),
        });
      }
      onSaved?.();
      onClose();
    } catch (e) {
      alert('Error: ' + e.message);
    }
    setSaving(false);
  };

  const showMedicalFields = form.tipo === 'licencia medica' || form.tipo === 'licencia maternal';

  const TIPOS_AUSENCIA = [
    { value: 'permiso con goce', label: 'permiso con goce' },
    { value: 'sin goce', label: 'sin goce' },
    { value: 'licencia medica', label: 'licencia medica' },
    { value: 'licencia maternal', label: 'licencia maternal' },
    { value: 'falta injustificada', label: 'falta injustificada' },
    { value: 'accidente', label: 'accidente' },
  ];

  const MOTIVOS_AUSENCIA = [
    'Enfermedad común',
    'Accidente del trabajo',
    'Accidente de trayecto',
    'Enfermedad profesional',
    'Pre y post natal',
    'Otro',
  ];

  return (
    <Modal isOpen={isOpen} onClose={onClose}
      title={editData ? 'Editar Ausencia' : 'Registrar Ausencia'}
      subtitle="Control de Ausencias y Licencias Médicas"
      maxWidth="max-w-2xl">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Trabajador" required>
            <select
              className={inp}
              value={form.trabajadorId}
              onChange={e => set('trabajadorId', e.target.value)}
              disabled={!!preselectedTrabajadorId}
            >
              <option value="">Seleccionar trabajador…</option>
              {(trabajadores || []).sort((a, b) => a.apellidoPaterno?.localeCompare(b.apellidoPaterno)).map(t => (
                <option key={t.id} value={t.id}>{t.apellidoPaterno} {t.nombre} — {t.rut}</option>
              ))}
            </select>
          </Field>

          <Field label="Tipo de Ausencia" required>
            <select
              className={inp}
              value={form.tipo}
              onChange={e => set('tipo', e.target.value)}
            >
              <option value="">Seleccionar tipo…</option>
              {TIPOS_AUSENCIA.map(t => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </Field>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Fecha Desde" required>
            <input
              type="date"
              className={inp}
              value={form.fechaDesde}
              onChange={e => set('fechaDesde', e.target.value)}
            />
            <p className="text-[13px] text-cuaderno-grafito mt-1">fecha inclusive</p>
          </Field>

          <Field label="Número de Días">
            <input
              type="number"
              min="0"
              className={inp}
              value={form.dias}
              onChange={e => set('dias', e.target.value)}
            />
          </Field>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="medioDia"
              checked={form.medioDia}
              onChange={e => set('medioDia', e.target.checked)}
              className="rounded text-cuaderno-tinta focus:ring-cuaderno-tinta/30 h-4 w-4 border-cuaderno-columna"
            />
            <label htmlFor="medioDia" className="text-[14px] text-cuaderno-tinta">¿Sólo medio día?</label>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="esContinuacion"
              checked={form.esContinuacion}
              onChange={e => set('esContinuacion', e.target.checked)}
              className="rounded text-cuaderno-tinta focus:ring-cuaderno-tinta/30 h-4 w-4 border-cuaderno-columna"
            />
            <div>
              <label htmlFor="esContinuacion" className="text-[14px] text-cuaderno-tinta">¿Es Continuación?</label>
              <p className="text-[13px] text-cuaderno-grafito">Sólo para licencias médicas. Si es continuación de una licencia anterior</p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Motivo">
            <select
              className={inp}
              value={form.motivo}
              onChange={e => set('motivo', e.target.value)}
            >
              <option value="">Seleccionar motivo…</option>
              {MOTIVOS_AUSENCIA.map(m => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </Field>

          {showMedicalFields && (
            <Field label="Número de licencia">
              <input
                type="text"
                className={inp}
                placeholder="Ej: 1-12345678"
                value={form.nroLicencia}
                onChange={e => set('nroLicencia', e.target.value)}
              />
              <p className="text-[13px] text-cuaderno-grafito mt-1">Sólo para licencias médicas</p>
            </Field>
          )}
        </div>

        {showMedicalFields && (
          <div className="grid grid-cols-1 gap-4">
            <Field label="Nombre del Médico">
              <input
                type="text"
                className={inp}
                placeholder="Dr(a). Nombre Apellido"
                value={form.nombreMedico}
                onChange={e => set('nombreMedico', e.target.value)}
              />
              <p className="text-[13px] text-cuaderno-grafito mt-1">Sólo para licencias médicas</p>
            </Field>
          </div>
        )}

        <Divider label="Horas de Ausencia (Si aplica)" />
        <div className="grid grid-cols-3 gap-4">
          <Field label="Hora Desde">
            <input
              type="time"
              className={inp}
              value={form.horaDesde}
              onChange={e => set('horaDesde', e.target.value)}
            />
          </Field>
          <Field label="Número de Horas">
            <input
              type="number"
              min="0"
              className={inp}
              value={form.horas}
              onChange={e => set('horas', e.target.value)}
            />
          </Field>
          <Field label="Número de Minutos">
            <input
              type="number"
              min="0"
              max="59"
              className={inp}
              value={form.minutos}
              onChange={e => set('minutos', e.target.value)}
            />
          </Field>
        </div>

        <Field label="Observaciones">
          <textarea
            className={inp + ' resize-none'}
            rows={3}
            placeholder="Observaciones adicionales..."
            value={form.observaciones}
            onChange={e => set('observaciones', e.target.value)}
          />
          {showMedicalFields && (
            <p className="text-[13px] text-cuaderno-grafito mt-1">Observaciones para licencias médicas</p>
          )}
        </Field>

        <div className="flex justify-end gap-3 pt-2">
          <CancelBtn onClose={onClose} />
          <SaveBtn saving={saving} onClick={handleSave} label={editData ? 'Actualizar ausencia' : 'Guardar ausencia'} />
        </div>
      </div>
    </Modal>
  );
}

// ─── Exports ──────────────────────────────────────────────────────────────────

export {
  TrabajadorModal, FichaTrabajador,
  ContratoModal, LiquidacionModal, FiniquitoModal,
  AnexoModal, HistorialModal, AsistenciaModal,
  AusenciaModal,
};
