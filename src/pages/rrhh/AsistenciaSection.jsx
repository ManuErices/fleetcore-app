import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { db, auth } from '../../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { useEmpresa } from '../../lib/useEmpresa';
import {
  collection,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  orderBy,
  serverTimestamp,
  onSnapshot,
  getDoc,
  setDoc,
  runTransaction
} from 'firebase/firestore';
import * as Shared from './shared';
import * as Calc from './calculo';
import { diasHabilesEntre, resumenVacaciones } from './vacaciones';
import { TrabajadoresSection } from './sections.a';
import * as Modals from './modals';
import { fechaISO, hoyISO, sumarDias } from '../../lib/fechas';

const { AusenciaModal } = Modals;

const {
  inp,
  AREAS,
  MESES,
  Modal,
  ConfirmDialog
} = Shared;

const {
  exportarAsistenciaCSV
} = Calc;

const DIAS_SEMANA = [
  { key: 'lunes', label: 'Lunes' },
  { key: 'martes', label: 'Martes' },
  { key: 'miercoles', label: 'Miércoles' },
  { key: 'jueves', label: 'Jueves' },
  { key: 'viernes', label: 'Viernes' },
  { key: 'sabado', label: 'Sábado' },
  { key: 'domingo', label: 'Domingo' }
];

// Art. 69: el sábado es siempre inhábil, igual que domingos y FESTIVOS. Antes
// solo se saltaban sábados y domingos: unas vacaciones que tomaban el 18 y 19
// de septiembre descontaban dos días de más.
const calcularDiasHabiles = (desde, hasta) => diasHabilesEntre(desde, hasta);

export default function AsistenciaSection() {
  const { empresaId } = useEmpresa();
  const navigate = useNavigate();

  // Navigation Tabs
  const [activeTab, setActiveTab] = useState('marcador'); // 'marcador' | 'jornadas' | 'asignaciones' | 'turnos' | 'trabajadores'

  // Global State
  const [trabajadores, setTrabajadores] = useState([]);
  const [contratos, setContratos] = useState([]);
  const [turnos, setTurnos] = useState([]);
  const [asignaciones, setAsignaciones] = useState([]);
  const [vacaciones, setVacaciones] = useState([]);
  // Contratos: la fecha de inicio del vigente es desde donde se devenga el feriado.
  const [contratosVac, setContratosVac] = useState([]);
  const [showVacacionModal, setShowVacacionModal] = useState(false);
  const [ausencias, setAusencias] = useState([]);
  const [showAusenciaModal, setShowAusenciaModal] = useState(false);
  const [editingAusencia, setEditingAusencia] = useState(null);
  const [loadingBase, setLoadingBase] = useState(true);
  const [currentUserRole, setCurrentUserRole] = useState(null);

  // Time & Clock state for Marcador
  const [currentTime, setCurrentTime] = useState(new Date());

  // Search & Filter States
  const [busqueda, setBusqueda] = useState('');
  const [filtroMes, setFiltroMes] = useState(String(new Date().getMonth() + 1).padStart(2, '0'));
  const [filtroAnio, setFiltroAnio] = useState(String(new Date().getFullYear()));
  const [pagina, setPagina] = useState(1);

  // Modals / Dialogs States
  const [showShiftModal, setShowShiftModal] = useState(false);
  const [editingShift, setEditingShift] = useState(null);
  const [confirmDeleteShift, setConfirmDeleteShift] = useState(null);

  const [showAssignModal, setShowAssignModal] = useState(false);
  const [assigningWorker, setAssigningWorker] = useState(null);

  const [editMarcacionModal, setEditMarcacionModal] = useState(null); // { trabajador, registro, docId, diaKey }

  // Marcador interactive states
  const [selectedMarcadorWorker, setSelectedMarcadorWorker] = useState(null);
  const [workerTodayMarcacion, setWorkerTodayMarcacion] = useState(null);
  const [gpsSimulated, setGpsSimulated] = useState({ lat: -33.4489, lng: -70.6693 }); // Santiago Central
  const [obtainingGps, setObtainingGps] = useState(false);
  const [punchMessage, setPunchMessage] = useState(null);

  // Jornadas specific states
  const [jornadasVista, setJornadasVista] = useState('hoy'); // 'hoy' | 'historial'
  const [marcacionesHoy, setMarcacionesHoy] = useState({}); // { portalUid: { entrada, salida, ... } }
  const [historialAsistencia, setHistorialAsistencia] = useState([]);

  const fmt2 = n => String(n).padStart(2, '0');
  const now = new Date();
  const diaKeyHoy = fmt2(now.getDate());

  // 0. Fetch current user role
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (user) {
        try {
          const userSnap = await getDoc(doc(db, 'users', user.uid));
          if (userSnap.exists()) {
            setCurrentUserRole(userSnap.data().role || 'trabajador');
          }
        } catch (e) {
          console.error('Error fetching user role:', e);
        }
      } else {
        setCurrentUserRole(null);
      }
    });
    return () => unsub();
  }, []);

  const isUserAdmin = currentUserRole === 'superadmin' || currentUserRole === 'admin_contrato';

  // 1. Live clock update
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  // 2. Load Core Data (Trabajadores, Contratos, Turnos, Asignaciones)
  const loadCoreData = useCallback(async () => {
    if (!empresaId) return;
    setLoadingBase(true);
    try {
      const [tSnap, cSnap] = await Promise.all([
        getDocs(query(collection(db, 'empresas', empresaId, 'trabajadores'), orderBy('apellidoPaterno'))),
        getDocs(collection(db, 'empresas', empresaId, 'contratos'))
      ]);

      const workersList = tSnap.docs.map(d => ({ id: d.id, ...d.data() }));
      setTrabajadores(workersList);
      setContratos(cSnap.docs.map(d => ({ id: d.id, ...d.data() })));

      // Listen for Shifts
      const unsubTurnos = onSnapshot(
        query(collection(db, 'empresas', empresaId, 'turnos'), orderBy('nombre')),
        snap => setTurnos(snap.docs.map(d => ({ id: d.id, ...d.data() })))
      );

      // Listen for Assignments
      const unsubAssigns = onSnapshot(
        collection(db, 'empresas', empresaId, 'asignaciones_turnos'),
        snap => setAsignaciones(snap.docs.map(d => ({ id: d.id, ...d.data() })))
      );

      setLoadingBase(false);

      return () => {
        unsubTurnos();
        unsubAssigns();
      };
    } catch (e) {
      console.error('Error loading core HR data:', e);
      setLoadingBase(false);
    }
  }, [empresaId]);

  useEffect(() => {
    if (empresaId) {
      loadCoreData();
    }
  }, [empresaId, loadCoreData]);

  // 3. Real-time Attendance logs for TODAY (under Jornadas tab)
  useEffect(() => {
    if (!empresaId || loadingBase || activeTab !== 'jornadas' || jornadasVista !== 'hoy') return;
    const mesStr = fmt2(now.getMonth() + 1);
    const activos = trabajadores.filter(t => !t.estado || t.estado === 'activo');

    setMarcacionesHoy({});
    if (activos.length === 0) return;

    const unsubs = activos.map(t => {
      const keyId = t.portalUid || t.id;
      const docId = `${keyId}_${now.getFullYear()}_${mesStr}`;
      const ref = doc(db, 'empresas', empresaId, 'asistencia', docId);
      return onSnapshot(ref, snap => {
        setMarcacionesHoy(prev => {
          if (!snap.exists()) return prev;
          const data = snap.data();
          return {
            ...prev,
            [keyId]: {
              docId: snap.id,
              entrada: data.registros?.[diaKeyHoy]?.entrada || null,
              salida: data.registros?.[diaKeyHoy]?.salida || null,
              gps_e: data.registros?.[diaKeyHoy]?.gps_e || null,
              gps_s: data.registros?.[diaKeyHoy]?.gps_s || null,
              turnoId: data.registros?.[diaKeyHoy]?.turnoId || null,
              estadoJornada: data.registros?.[diaKeyHoy]?.estadoJornada || null,
              horasTrabajadas: data.registros?.[diaKeyHoy]?.horasTrabajadas || 0,
              horasExtra: data.registros?.[diaKeyHoy]?.horasExtra || 0,
              modificaciones: data.modificaciones || []
            }
          };
        });
      });
    });

    return () => unsubs.forEach(u => u());
  }, [empresaId, loadingBase, activeTab, jornadasVista, trabajadores, diaKeyHoy]);

  // 4. Load Historical attendance (under Jornadas tab)
  useEffect(() => {
    if (!empresaId || activeTab !== 'jornadas' || jornadasVista !== 'historial') return;
    getDocs(query(collection(db, 'empresas', empresaId, 'asistencia'), orderBy('anio', 'desc')))
      .then(snap => setHistorialAsistencia(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
      .catch(err => console.error(err));
  }, [empresaId, activeTab, jornadasVista]);

  // 5. Real-time Attendance logs for SELECTED WORKER on Marcador
  useEffect(() => {
    if (!empresaId || !selectedMarcadorWorker) {
      setWorkerTodayMarcacion(null);
      return;
    }
    const uid = selectedMarcadorWorker.portalUid || selectedMarcadorWorker.id;
    const anio = currentTime.getFullYear();
    const mesStr = fmt2(currentTime.getMonth() + 1);
    const diaStr = fmt2(currentTime.getDate());
    const docId = `${uid}_${anio}_${mesStr}`;

    const unsub = onSnapshot(doc(db, 'empresas', empresaId, 'asistencia', docId), snap => {
      if (snap.exists()) {
        const data = snap.data();
        const reg = data.registros?.[diaStr] || null;
        setWorkerTodayMarcacion(reg ? { ...reg, docId: snap.id } : null);
      } else {
        setWorkerTodayMarcacion(null);
      }
    });

    return () => unsub();
  }, [empresaId, selectedMarcadorWorker, currentTime]);

  // Try to obtain real GPS coordinates on worker selection
  const obtenerGeolocalizacion = () => {
    setObtainingGps(true);
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        pos => {
          setGpsSimulated({ lat: pos.coords.latitude, lng: pos.coords.longitude });
          setObtainingGps(false);
        },
        err => {
          console.log('Using simulated GPS coordinates.');
          setObtainingGps(false);
        },
        { timeout: 5000 }
      );
    } else {
      setObtainingGps(false);
    }
  };

  useEffect(() => {
    if (selectedMarcadorWorker) {
      obtenerGeolocalizacion();
    }
  }, [selectedMarcadorWorker]);

  // Real-time Vacaciones loading
  useEffect(() => {
    if (!empresaId) return;
    const unsub = onSnapshot(
      query(collection(db, 'empresas', empresaId, 'vacaciones'), orderBy('createdAt', 'desc')),
      snap => {
        setVacaciones(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      },
      err => console.error('Error loading vacaciones:', err)
    );
    return () => unsub();
  }, [empresaId]);

  useEffect(() => {
    if (!empresaId) return;
    return onSnapshot(collection(db, 'empresas', empresaId, 'contratos'),
      snap => setContratosVac(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
      () => setContratosVac([]));
  }, [empresaId]);

  // Real-time Ausencias loading
  useEffect(() => {
    if (!empresaId) return;
    const unsub = onSnapshot(
      query(collection(db, 'empresas', empresaId, 'ausencias'), orderBy('fechaDesde', 'desc')),
      snap => {
        setAusencias(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      },
      err => console.error('Error loading ausencias:', err)
    );
    return () => unsub();
  }, [empresaId]);

  const handleSaveVacacion = async (data) => {
    if (!empresaId) return;
    try {
      await addDoc(collection(db, 'empresas', empresaId, 'vacaciones'), {
        ...data,
        estado: 'pendiente',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      setShowVacacionModal(false);
      alert('Solicitud de vacaciones creada exitosamente.');
    } catch (e) {
      console.error('Error al crear solicitud de vacaciones:', e);
      alert('Error al crear la solicitud: ' + e.message);
    }
  };

  const handleAprobarVacacion = async (vacacion) => {
    if (!empresaId) return;
    if (!confirm(`¿Está seguro de aprobar las vacaciones de ${vacacion.trabajadorNombre}?`)) return;
    try {
      const workerRef = doc(db, 'empresas', empresaId, 'trabajadores', vacacion.trabajadorId);
      const vacacionRef = doc(db, 'empresas', empresaId, 'vacaciones', vacacion.id);
      
      // El saldo ya no se guarda en la ficha: se calcula como saldo inicial +
      // devengado − vacaciones aprobadas (vacaciones.js). Restar acá, desde un
      // saldo que partía en 15 para todos y nunca sumaba, era lo que dejaba el
      // finiquito con días de feriado inventados.
      await runTransaction(db, async (transaction) => {
        const workerSnap = await transaction.get(workerRef);
        if (!workerSnap.exists()) {
          throw new Error('El trabajador asociado a esta solicitud no existe.');
        }
        transaction.update(vacacionRef, {
          estado: 'aprobado',
          updatedAt: serverTimestamp()
        });
      });

      alert('Solicitud aprobada.');
    } catch (e) {
      console.error('Error al aprobar vacaciones:', e);
      alert('Error al aprobar la solicitud: ' + e.message);
    }
  };

  const handleRechazarVacacion = async (vacacion) => {
    if (!empresaId) return;
    if (!confirm(`¿Está seguro de rechazar las vacaciones de ${vacacion.trabajadorNombre}?`)) return;
    try {
      await updateDoc(doc(db, 'empresas', empresaId, 'vacaciones', vacacion.id), {
        estado: 'rechazado',
        updatedAt: serverTimestamp()
      });
      alert('Solicitud rechazada.');
    } catch (e) {
      console.error('Error al rechazar vacaciones:', e);
      alert('Error al rechazar la solicitud: ' + e.message);
    }
  };

  const handleDeleteAusencia = async (ausencia) => {
    if (!empresaId) return;
    if (!confirm('¿Seguro que deseas eliminar este registro de ausencia?')) return;
    try {
      await deleteDoc(doc(db, 'empresas', empresaId, 'ausencias', ausencia.id));
      alert('Registro de ausencia eliminado con éxito.');
    } catch (e) {
      console.error('Error al eliminar ausencia:', e);
      alert('Error: ' + e.message);
    }
  };

  // Helpers
  function fmtHora(ts) {
    if (!ts) return null;
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    return `${fmt2(d.getHours())}:${fmt2(d.getMinutes())}`;
  }

  function getActiveShift(trabajadorId, dateString) {
    const today = dateString || fechaISO(now);
    const assign = asignaciones.find(
      a =>
        a.trabajadorId === trabajadorId &&
        a.activo &&
        a.fechaInicio <= today &&
        (!a.fechaFin || a.fechaFin >= today)
    );
    if (!assign) return null;
    return turnos.find(t => t.id === assign.turnoId) || null;
  }

  // ==========================================
  // TAB ACTION HANDLERS
  // ==========================================

  // --- Shifts CRUD ---
  const handleSaveShift = async (shiftData) => {
    if (!shiftData.nombre) return;
    try {
      const payload = {
        nombre: shiftData.nombre,
        tipo: shiftData.tipo || 'semanal',
        toleranciaEntradaMins: parseInt(shiftData.toleranciaEntradaMins) || 0,
        dias: shiftData.dias,
        activo: true,
        updatedAt: serverTimestamp()
      };

      if (editingShift?.id) {
        await updateDoc(doc(db, 'empresas', empresaId, 'turnos', editingShift.id), payload);
      } else {
        await addDoc(collection(db, 'empresas', empresaId, 'turnos'), {
          ...payload,
          createdAt: serverTimestamp()
        });
      }
      setShowShiftModal(false);
      setEditingShift(null);
    } catch (e) {
      alert('Error al guardar turno: ' + e.message);
    }
  };

  const handleDeleteShift = async () => {
    if (!confirmDeleteShift) return;
    try {
      await deleteDoc(doc(db, 'empresas', empresaId, 'turnos', confirmDeleteShift.id));
    } catch (e) {
      alert('Error al eliminar turno: ' + e.message);
    }
    setConfirmDeleteShift(null);
  };

  // --- Shift Assignments ---
  const handleAssignShift = async (turnoId, fechaInicio, fechaFin) => {
    if (!assigningWorker || !turnoId || !fechaInicio) return;
    try {
      // Mark old assignments for this worker as inactive
      const prevAssigns = asignaciones.filter(a => a.trabajadorId === assigningWorker.id && a.activo);
      for (const oldAssign of prevAssigns) {
        const yesterday = sumarDias(fechaInicio, -1);
        await updateDoc(doc(db, 'empresas', empresaId, 'asignaciones_turnos', oldAssign.id), {
          activo: false,
          fechaFin: oldAssign.fechaFin && oldAssign.fechaFin < yesterday ? oldAssign.fechaFin : yesterday,
          updatedAt: serverTimestamp()
        });
      }

      // Add new assignment
      await addDoc(collection(db, 'empresas', empresaId, 'asignaciones_turnos'), {
        trabajadorId: assigningWorker.id,
        turnoId,
        fechaInicio,
        fechaFin: fechaFin || null,
        activo: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      setShowAssignModal(false);
      setAssigningWorker(null);
    } catch (e) {
      alert('Error al asignar turno: ' + e.message);
    }
  };

  // --- Clock punches (Marcador) ---
  const handleMarcadorPunch = async (tipo) => {
    if (!selectedMarcadorWorker) return;
    try {
      const uid = selectedMarcadorWorker.portalUid || selectedMarcadorWorker.id;
      const tName = `${selectedMarcadorWorker.nombre} ${selectedMarcadorWorker.apellidoPaterno}`;
      const anio = currentTime.getFullYear();
      const mesStr = fmt2(currentTime.getMonth() + 1);
      const diaStr = fmt2(currentTime.getDate());
      const docId = `${uid}_${anio}_${mesStr}`;

      const ref = doc(db, 'empresas', empresaId, 'asistencia', docId);
      const snap = await getDoc(ref);
      const data = snap.exists() ? snap.data() : { trabajadorId: uid, trabajadorNombre: tName, anio, mes: mesStr, registros: {} };

      const activeShift = getActiveShift(selectedMarcadorWorker.id, fechaISO(currentTime));

      const daysOfWeek = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
      const todayDay = daysOfWeek[currentTime.getDay()];
      const shiftDayConfig = activeShift?.dias?.[todayDay];

      let entryTime = workerTodayMarcacion?.entrada || null;
      let exitTime = workerTodayMarcacion?.salida || null;
      let status = workerTodayMarcacion?.estadoJornada || 'presente';
      let workedHrs = workerTodayMarcacion?.horasTrabajadas || 0;
      let extraHrs = workerTodayMarcacion?.horasExtra || 0;

      if (tipo === 'entrada') {
        entryTime = currentTime;
        if (activeShift && shiftDayConfig?.activo) {
          const [hExpected, mExpected] = shiftDayConfig.entrada.split(':').map(Number);
          const tolerance = activeShift.toleranciaEntradaMins || 0;

          const limit = new Date(currentTime);
          limit.setHours(hExpected, mExpected + tolerance, 0, 0);

          if (currentTime > limit) {
            status = 'retraso';
          } else {
            status = 'presente';
          }
        } else if (activeShift && !shiftDayConfig?.activo) {
          status = 'libre';
        } else {
          status = 'presente';
        }
      } else {
        exitTime = currentTime;
        if (entryTime) {
          const d1 = entryTime.toDate ? entryTime.toDate() : new Date(entryTime);
          const d2 = currentTime;
          const minsTotal = Math.round((d2 - d1) / 60000);

          let breakMins = 0;
          if (activeShift && shiftDayConfig?.activo) {
            breakMins = shiftDayConfig.colacionMins || 0;
          }

          workedHrs = Math.max(0, parseFloat(((minsTotal - breakMins) / 60).toFixed(2)));

          if (activeShift && shiftDayConfig?.activo) {
            const [hEnt, mEnt] = shiftDayConfig.entrada.split(':').map(Number);
            const [hSal, mSal] = shiftDayConfig.salida.split(':').map(Number);
            const standardShiftMins = (hSal * 60 + mSal) - (hEnt * 60 + mEnt) - breakMins;
            const standardShiftHrs = standardShiftMins / 60;
            extraHrs = Math.max(0, parseFloat((workedHrs - standardShiftHrs).toFixed(2)));
          }
        }
      }

      const updatedReg = {
        ...data.registros,
        [diaStr]: {
          entrada: entryTime,
          salida: exitTime,
          turnoId: activeShift?.id || null,
          turnoNombre: activeShift?.nombre || 'General (Sin Turno)',
          entradaEsperada: shiftDayConfig?.entrada || null,
          salidaEsperada: shiftDayConfig?.salida || null,
          toleranciaEntradaMins: activeShift?.toleranciaEntradaMins || 0,
          estadoJornada: status,
          horasTrabajadas: workedHrs,
          horasExtra: extraHrs,
          gps_e: tipo === 'entrada' ? gpsSimulated : (data.registros?.[diaStr]?.gps_e || null),
          gps_s: tipo === 'salida' ? gpsSimulated : null
        }
      };

      await setDoc(ref, { ...data, registros: updatedReg }, { merge: true });

      setPunchMessage({
        tipo: 'success',
        text: `Marca de ${tipo === 'entrada' ? 'Entrada' : 'Salida'} registrada con éxito para ${tName} a las ${currentTime.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}.`
      });
      setTimeout(() => setPunchMessage(null), 5000);
    } catch (e) {
      setPunchMessage({ tipo: 'error', text: 'Error al marcar: ' + e.message });
    }
  };

  // --- Edit Attendance Log with Justification (Jornadas) ---
  const handleSaveEditMarcacion = async (val) => {
    if (!editMarcacionModal) return;
    const { docId, diaKey, modificaciones } = editMarcacionModal;
    try {
      const ref = doc(db, 'empresas', empresaId, 'asistencia', docId);
      const snap = await getDoc(ref);
      
      let data = {};
      if (snap.exists()) {
        data = snap.data();
      } else {
        const parts = docId.split('_');
        const tId = parts[0];
        const yearPart = parts[1];
        const mesStr = parts[2];
        data = {
          trabajadorId: tId,
          trabajadorNombre: editMarcacionModal.nombre,
          anio: parseInt(yearPart) || new Date().getFullYear(),
          mes: mesStr,
          registros: {}
        };
      }

      const toTs = (horaStr) => {
        if (!horaStr) return null;
        const [h, m] = horaStr.split(':').map(Number);
        const d = new Date(parseInt(filtroAnio), parseInt(filtroMes) - 1, parseInt(diaKey));
        d.setHours(h, m, 0, 0);
        return d;
      };

      const entryDate = toTs(val.entrada);
      const exitDate = toTs(val.salida);
      const currentReg = data.registros?.[diaKey] || {};

      let workedHrs = currentReg.horasTrabajadas || 0;
      let extraHrs = currentReg.horasExtra || 0;
      if (entryDate && exitDate) {
        const mins = Math.round((exitDate - entryDate) / 60000);
        workedHrs = Math.max(0, parseFloat((mins / 60).toFixed(2)));
        if (currentReg.entradaEsperada && currentReg.salidaEsperada) {
          const [hEnt, mEnt] = currentReg.entradaEsperada.split(':').map(Number);
          const [hSal, mSal] = currentReg.salidaEsperada.split(':').map(Number);
          const standardShiftHrs = ((hSal * 60 + mSal) - (hEnt * 60 + mEnt)) / 60;
          extraHrs = Math.max(0, parseFloat((workedHrs - standardShiftHrs).toFixed(2)));
        }
      }

      const modLog = {
        campo: `registros.${diaKey}`,
        valorAntes: { entrada: currentReg.entrada || null, salida: currentReg.salida || null, estadoJornada: currentReg.estadoJornada || null },
        valorDespues: { entrada: entryDate, salida: exitDate, estadoJornada: val.estadoJornada },
        justificacion: val.justificacion,
        modificadoPor: auth.currentUser?.email || 'Admin',
        timestamp: new Date()
      };

      const updatedReg = {
        ...data.registros,
        [diaKey]: {
          ...currentReg,
          entrada: entryDate,
          salida: exitDate,
          estadoJornada: val.estadoJornada,
          horasTrabajadas: workedHrs,
          horasExtra: extraHrs
        }
      };

      await setDoc(ref, {
        ...data,
        registros: updatedReg,
        modificaciones: [...(data.modificaciones || []), modLog]
      });

      setEditMarcacionModal(null);
    } catch (e) {
      alert('Error al modificar marcación: ' + e.message);
    }
  };

  const handleDeleteJornadaDoc = async (rowId) => {
    if (!confirm('¿Está seguro de eliminar de forma permanente todo el historial de este mes para el trabajador? Esta acción es irreversible.')) return;
    try {
      await deleteDoc(doc(db, 'empresas', empresaId, 'asistencia', rowId));
      alert('Registro de asistencia del mes eliminado con éxito.');
      // Refetch historical logs
      getDocs(query(collection(db, 'empresas', empresaId, 'asistencia'), orderBy('anio', 'desc')))
        .then(snap => setHistorialAsistencia(snap.docs.map(d => ({ id: d.id, ...d.data() }))))
        .catch(err => console.error(err));
    } catch (e) {
      alert('Error al eliminar registro: ' + e.message);
    }
  };

  // --- Filtering & Pagination ---

  // Filter turnos
  const turnosFiltrados = turnos.filter(t => !busqueda || t.nombre.toLowerCase().includes(busqueda.toLowerCase()));

  // Filter assignations
  const assignationsFiltrados = trabajadores.map(t => {
    const activeShift = getActiveShift(t.id);
    const assign = asignaciones.find(a => a.trabajadorId === t.id && a.activo);
    return {
      ...t,
      _shift: activeShift,
      _assign: assign
    };
  }).filter(t => {
    const q = busqueda.toLowerCase();
    const matchSearch = !q || `${t.nombre} ${t.apellidoPaterno} ${t.rut || ''}`.toLowerCase().includes(q) || t._shift?.nombre.toLowerCase().includes(q);
    return matchSearch;
  });

  // Filter Jornadas (real time)
  const realTimeJornadasFiltradas = trabajadores.map(t => {
    const keyId = t.portalUid || t.id;
    const marc = marcacionesHoy[keyId] || {};
    return {
      ...t,
      _marc: marc
    };
  }).filter(t => {
    const q = busqueda.toLowerCase();
    return !q || `${t.nombre} ${t.apellidoPaterno} ${t.rut || ''}`.toLowerCase().includes(q);
  });

  const sinMarcar = realTimeJornadasFiltradas.filter(t => t.portalUid && !t._marc?.entrada);
  const enJornada = realTimeJornadasFiltradas.filter(t => t._marc?.entrada && !t._marc?.salida);
  const completas = realTimeJornadasFiltradas.filter(t => t._marc?.entrada && t._marc?.salida);

  // Filter Jornadas (historical monthly)
  const historicalJornadasEnriquecidas = historialAsistencia.map(r => {
    let trabajador = trabajadores.find(t => t.id === r.trabajadorId || t.portalUid === r.trabajadorId);
    if (!trabajador && r.trabajadorNombre) {
      const nombreDoc = r.trabajadorNombre.trim().toLowerCase();
      trabajador = trabajadores.find(t => {
        const nombreT = `${t.nombre || ''} ${t.apellidoPaterno || ''}`.trim().toLowerCase();
        return nombreT === nombreDoc;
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

  const PAG_LIMIT = 12;
  const pagHistorialJornadas = historicalJornadasEnriquecidas.slice((pagina - 1) * PAG_LIMIT, pagina * PAG_LIMIT);
  const totalPagHistJornadas = Math.ceil(historicalJornadasEnriquecidas.length / PAG_LIMIT);

  return (
    <div className="space-y-6">
      {/* ── TOP HEADER / NAVIGATION TABS ── */}
      <div className="flex flex-col sm:flex-row items-center justify-between border-b border-cuaderno-renglon pb-4 gap-4">
        <div>
          <h2 className="text-[22px] text-cuaderno-tinta ">Gestión de Asistencia y Personal</h2>
          <p className="text-[14px] text-cuaderno-grafito mt-0.5">Control de turnos, jornadas y registro de trabajadores en tiempo real.</p>
        </div>
        <div className="flex overflow-x-auto p-1.5 bg-cuaderno-papel/80 border border-cuaderno-renglon rounded-md gap-1.5 max-w-full backdrop-blur-sm ">
          {[
            { 
              id: 'marcador', 
              label: 'Marcador', 
              icon: (active) => (
                <svg className={`w-4 h-4 mr-2 ${active ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito group-hover:text-cuaderno-tinta'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              )
            },
            { 
              id: 'jornadas', 
              label: 'Jornadas', 
              icon: (active) => (
                <svg className={`w-4 h-4 mr-2 ${active ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito group-hover:text-cuaderno-tinta'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
              )
            },
            { 
              id: 'asignaciones', 
              label: 'Asignación', 
              icon: (active) => (
                <svg className={`w-4 h-4 mr-2 ${active ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito group-hover:text-cuaderno-tinta'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                </svg>
              )
            },
            { 
              id: 'turnos', 
              label: 'Turnos', 
              icon: (active) => (
                <svg className={`w-4 h-4 mr-2 ${active ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito group-hover:text-cuaderno-tinta'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              )
            },
            { 
              id: 'trabajadores', 
              label: 'Trabajadores', 
              icon: (active) => (
                <svg className={`w-4 h-4 mr-2 ${active ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito group-hover:text-cuaderno-tinta'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" />
                </svg>
              )
            },
            {
              id: 'vacaciones',
              label: 'Vacaciones',
              icon: (active) => (
                <svg className={`w-4 h-4 mr-2 ${active ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito group-hover:text-cuaderno-tinta'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
                </svg>
              )
            },
            {
              id: 'ausencias',
              label: 'Ausencias / Licencias',
              icon: (active) => (
                <svg className={`w-4 h-4 mr-2 ${active ? 'text-cuaderno-tinta' : 'text-cuaderno-grafito group-hover:text-cuaderno-tinta'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
              )
            }
          ].map(t => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => {
                  setActiveTab(t.id);
                  setBusqueda('');
                  setPagina(1);
                }}
                className={`flex items-center px-4 py-2 text-[14px] rounded-md transition-all whitespace-nowrap group ${
                  active 
                    ? 'bg-cuaderno-hoja text-cuaderno-tinta border border-cuaderno-renglon' 
                    : 'text-cuaderno-grafito hover:text-cuaderno-tinta hover:bg-cuaderno-hoja'
                }`}
              >
                {t.icon(active)}
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ════════════════════════════════
          TAB: MARCADOR (CLOCK PUNCH)
      ════════════════════════════════ */}
      {activeTab === 'marcador' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Fichador central */}
          <div className="md:col-span-2 bg-cuaderno-tinta text-cuaderno-hoja rounded-md p-6 relative overflow-hidden flex flex-col justify-between min-h-[450px]"
               style={{ background: '#F5F8EF' }}>
            <div className="absolute inset-0 overflow-hidden pointer-events-none opacity-10">
              <svg className="absolute -right-20 -top-20 w-96 h-96" viewBox="0 0 100 100">
                <circle cx="50" cy="50" r="45" stroke="white" strokeWidth="1" fill="none"/>
                <line x1="50" y1="50" x2="50" y2="20" stroke="white" strokeWidth="2"/>
                <line x1="50" y1="50" x2="70" y2="50" stroke="white" strokeWidth="2.5"/>
              </svg>
            </div>

            <div className="flex justify-between items-start z-10">
              <div>
                <span className="text-[13px] text-cuaderno-tinta bg-cuaderno-tinta/60 border border-cuaderno-tinta px-2.5 py-1 rounded-full">Reloj de Fichaje</span>
                <p className="text-[16px] text-cuaderno-grafito mt-2">
                  {currentTime.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                </p>
              </div>
              <div className="text-right">
                <span className="text-[14px] text-cuaderno-grafito ">Geolocalización activa</span>
                <div className="flex items-center gap-1.5 justify-end mt-0.5">
                  <div className={`w-2.5 h-2.5 rounded-full ${obtainingGps ? 'bg-cuaderno-durazno animate-pulse' : 'bg-cuaderno-menta animate-pulse'}`}/>
                  <span className="text-[14px] text-cuaderno-columna ">
                    {gpsSimulated.lat.toFixed(4)}, {gpsSimulated.lng.toFixed(4)}
                  </span>
                </div>
              </div>
            </div>

            {/* RELOJ DIGITAL */}
            <div className="text-center my-6 z-10">
              <h1 className="text-6xl sm:text-7xl text-cuaderno-tinta select-none">
                {currentTime.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </h1>
            </div>

            <div className="z-10 space-y-4">
              {punchMessage && (
                <div className={`p-4 rounded-md text-[16px] border ${
                  punchMessage.tipo === 'success' ? 'bg-cuaderno-verde/80 border-cuaderno-tinta text-cuaderno-verde' : 'bg-cuaderno-roja/80 border-cuaderno-roja text-cuaderno-roja'
                }`}>
                  {punchMessage.text}
                </div>
              )}

              {selectedMarcadorWorker ? (
                <div className="bg-cuaderno-hoja backdrop-blur-md rounded-md p-4 border border-cuaderno-columna">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-md bg-cuaderno-tinta flex items-center justify-center text-[16px] text-cuaderno-hoja">
                      {`${selectedMarcadorWorker.nombre?.[0] || ''}${selectedMarcadorWorker.apellidoPaterno?.[0] || ''}`.toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <h4 className=" text-cuaderno-tinta text-[16px] truncate">{selectedMarcadorWorker.nombre} {selectedMarcadorWorker.apellidoPaterno}</h4>
                      <p className="text-[14px] text-cuaderno-grafito mt-0.5">{selectedMarcadorWorker.rut} · {selectedMarcadorWorker.cargo || 'Sin cargo'}</p>
                    </div>
                    <button onClick={() => { setSelectedMarcadorWorker(null); setWorkerTodayMarcacion(null); }} className="text-cuaderno-grafito hover:text-cuaderno-tinta text-[14px]">
                      Cambiar
                    </button>
                  </div>

                  {/* Horario Details */}
                  {(() => {
                    const activeShift = getActiveShift(selectedMarcadorWorker.id);
                    const daysOfWeek = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
                    const todayDay = daysOfWeek[currentTime.getDay()];
                    const dayConfig = activeShift?.dias?.[todayDay];

                    return (
                      <div className="mt-3 pt-3 border-t border-cuaderno-columna flex flex-wrap justify-between items-center text-[14px] text-cuaderno-columna gap-2">
                        <div>
                          <span className="text-cuaderno-grafito block text-[13px] ">Turno Asignado</span>
                          <span className=" text-cuaderno-tinta">{activeShift?.nombre || 'General (Sin Turno)'}</span>
                        </div>
                        <div className="text-right">
                          <span className="text-cuaderno-grafito block text-[13px] ">Horario Hoy</span>
                          <span className="">
                            {dayConfig?.activo ? `${dayConfig.entrada} - ${dayConfig.salida} (${dayConfig.colacionMins}m col.)` : 'Libre / Descanso'}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Hoy Marcación stats */}
                  <div className="mt-3 grid grid-cols-2 gap-3 pt-3 border-t border-cuaderno-columna text-[14px]">
                    <div className="bg-cuaderno-hoja rounded-md p-2 text-center">
                      <span className="text-cuaderno-grafito block text-[13px] mb-0.5">Entrada Registrada</span>
                      <span className=" text-[16px]">
                        {workerTodayMarcacion?.entrada ? fmtHora(workerTodayMarcacion.entrada) : <span className="text-cuaderno-grafito">—</span>}
                      </span>
                    </div>
                    <div className="bg-cuaderno-hoja rounded-md p-2 text-center">
                      <span className="text-cuaderno-grafito block text-[13px] mb-0.5">Salida Registrada</span>
                      <span className=" text-[16px]">
                        {workerTodayMarcacion?.salida ? fmtHora(workerTodayMarcacion.salida) : <span className="text-cuaderno-grafito">—</span>}
                      </span>
                    </div>
                  </div>

                  {/* PUNCH BUTTONS */}
                  <div className="grid grid-cols-2 gap-3 mt-4">
                    <button
                      disabled={!!workerTodayMarcacion?.entrada}
                      onClick={() => handleMarcadorPunch('entrada')}
                      className="py-3 rounded-md text-[16px] text-cuaderno-tinta transition-all active:scale-95 disabled:opacity-30 disabled:scale-100 flex items-center justify-center gap-1.5 "
                      style={{ background: '#F5F8EF' }}
                    >
                      Marcar Entrada
                    </button>
                    <button
                      disabled={!workerTodayMarcacion?.entrada || !!workerTodayMarcacion?.salida}
                      onClick={() => handleMarcadorPunch('salida')}
                      className="py-3 rounded-md text-[16px] text-cuaderno-tinta transition-all active:scale-95 disabled:opacity-30 disabled:scale-100 flex items-center justify-center gap-1.5 "
                      style={{ background: '#F5F8EF' }}
                    >
                      Marcar Salida
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-cuaderno-hoja backdrop-blur-md rounded-md p-6 border border-cuaderno-columna text-center text-cuaderno-grafito">
                  <p className="text-[16px] ">Selecciona un trabajador en la barra lateral para registrar marcas.</p>
                </div>
              )}
            </div>
          </div>

          {/* Listado de trabajadores para selección */}
          <div className="bg-cuaderno-hoja border border-cuaderno-renglon rounded-md p-4 flex flex-col h-[450px]">
            <h3 className=" text-cuaderno-tinta text-[16px] mb-3">Trabajadores Activos</h3>
            <div className="relative mb-3">
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z"/></svg>
              <input
                className="w-full pl-9 pr-3 py-2 border border-cuaderno-renglon rounded-md text-[14px] bg-cuaderno-papel focus:outline-none focus:border-cuaderno-tinta"
                placeholder="Buscar por nombre o RUT..."
                value={busqueda}
                onChange={e => setBusqueda(e.target.value)}
              />
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-cuaderno-renglon pr-1">
              {trabajadores
                .filter(t => (!t.estado || t.estado === 'activo') && (!busqueda || `${t.nombre} ${t.apellidoPaterno} ${t.rut || ''}`.toLowerCase().includes(busqueda.toLowerCase())))
                .map(t => {
                  const activeShift = getActiveShift(t.id);
                  const isSelected = selectedMarcadorWorker?.id === t.id;
                  return (
                    <button
                      key={t.id}
                      onClick={() => {
                        setSelectedMarcadorWorker(t);
                        obtenerGeolocalizacion();
                      }}
                      className={`w-full flex items-center justify-between py-2.5 px-2 rounded-md text-left transition-all ${
                        isSelected ? 'bg-cuaderno-papel text-cuaderno-tinta border border-cuaderno-columna ' : 'hover:bg-cuaderno-papel'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className={`w-7 h-7 rounded-md flex items-center justify-center text-cuaderno-hoja text-[13px] flex-shrink-0 ${isSelected ? 'bg-cuaderno-tinta' : 'bg-cuaderno-separador'}`}>
                          {`${t.nombre?.[0] || ''}${t.apellidoPaterno?.[0] || ''}`.toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className=" text-[14px] truncate text-cuaderno-tinta">{t.nombre} {t.apellidoPaterno}</p>
                          <p className="text-[13px] text-cuaderno-grafito mt-0.5">{t.rut || '—'}</p>
                        </div>
                      </div>
                      <span className="text-[13px] px-2 text-cuaderno-grafito max-w-[80px] truncate">
                        {activeShift?.nombre || 'Sin Turno'}
                      </span>
                    </button>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* ════════════════════════════════
          TAB: JORNADAS (ATTENDANCE LOGS)
      ════════════════════════════════ */}
      {activeTab === 'jornadas' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center flex-wrap gap-2">
            <div className="flex bg-cuaderno-papel p-1 rounded-md">
              <button
                onClick={() => { setJornadasVista('hoy'); setBusqueda(''); }}
                className={`px-4 py-1.5 rounded-md text-[14px] transition-all ${jornadasVista === 'hoy' ? 'bg-cuaderno-hoja text-cuaderno-tinta ' : 'text-cuaderno-grafito'}`}
              >
                Hoy en tiempo real
              </button>
              <button
                onClick={() => { setJornadasVista('historial'); setBusqueda(''); setPagina(1); }}
                className={`px-4 py-1.5 rounded-md text-[14px] transition-all ${jornadasVista === 'historial' ? 'bg-cuaderno-hoja text-cuaderno-tinta ' : 'text-cuaderno-grafito'}`}
              >
                Historial mensual
              </button>
            </div>

            {jornadasVista === 'hoy' && (
              <span className="text-[14px] text-cuaderno-grafito bg-cuaderno-papel px-3 py-1.5 border border-cuaderno-renglon rounded-md">
                {currentTime.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' })}
              </span>
            )}
          </div>

          {/* VISTA HOY */}
          {jornadasVista === 'hoy' && (
            <>
              {/* Stats del día */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {[
                  { label: 'Sin marcar hoy', value: sinMarcar.length, color: 'text-cuaderno-roja', bg: 'bg-cuaderno-rosa/60 border-cuaderno-columna', dot: 'bg-cuaderno-rosa' },
                  { label: 'En jornada', value: enJornada.length, color: 'text-cuaderno-margen', bg: 'bg-cuaderno-durazno/60 border-cuaderno-columna', dot: 'bg-cuaderno-durazno' },
                  { label: 'Jornada completa', value: completas.length, color: 'text-cuaderno-verde', bg: 'bg-cuaderno-menta/60 border-cuaderno-columna', dot: 'bg-cuaderno-menta' }
                ].map(s => (
                  <div key={s.label} className={`rounded-md px-5 py-4 border ${s.bg} `}>
                    <div className="flex items-center gap-1.5 mb-1">
                      <div className={`w-2.5 h-2.5 rounded-full ${s.dot}`} />
                      <span className="text-[13px] text-cuaderno-grafito ">{s.label}</span>
                    </div>
                    <p className={`text-[32px] ${s.color}`}>{s.value}</p>
                  </div>
                ))}
              </div>

              {/* Búsqueda */}
              <div className="relative">
                <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z"/></svg>
                <input
                  className="w-full pl-9 pr-4 py-2.5 border-2 border-cuaderno-renglon rounded-md text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja"
                  placeholder="Buscar trabajador por nombre o RUT..."
                  value={busqueda}
                  onChange={e => setBusqueda(e.target.value)}
                />
              </div>

              {/* Tabla tiempo real */}
              <div className="rounded-md overflow-hidden border border-cuaderno-renglon bg-cuaderno-hoja ">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[700px]">
                    <thead>
                      <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                        {['Trabajador', 'Turno hoy', 'Estado', 'Entrada', 'Salida', 'Horas', 'Acciones'].map(h => (
                          <th key={h} className="px-4 py-3.5 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-cuaderno-renglon">
                      {realTimeJornadasFiltradas.map(t => {
                        const uid = t.portalUid || t.id;
                        const marc = t._marc || {};
                        const ini = `${t.nombre?.[0] || ''}${t.apellidoPaterno?.[0] || ''}`.toUpperCase();
                        const activeShift = getActiveShift(t.id);

                        let statusBadge, statusLabel;
                        if (!uid) {
                          statusBadge = 'bg-cuaderno-papel text-cuaderno-grafito';
                          statusLabel = '○ Sin cuenta';
                        } else if (marc.entrada && marc.salida) {
                          statusBadge = 'bg-cuaderno-menta text-cuaderno-verde';
                          statusLabel = marc.estadoJornada === 'retraso' ? '✓ Retraso Just.' : '✓ Completa';
                        } else if (marc.entrada) {
                          statusBadge = 'bg-cuaderno-durazno text-cuaderno-margen';
                          statusLabel = marc.estadoJornada === 'retraso' ? '● Retraso (En Jornada)' : '● En jornada';
                        } else {
                          statusBadge = 'bg-cuaderno-rosa text-cuaderno-roja';
                          statusLabel = '— Sin marcar';
                        }

                        return (
                          <tr key={t.id} className="hover:bg-cuaderno-papel/50 transition-colors">
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-md bg-cuaderno-papel text-cuaderno-tinta flex items-center justify-center text-[14px]">
                                  {ini}
                                </div>
                                <div>
                                  <p className=" text-cuaderno-tinta text-[16px]">{t.nombre} {t.apellidoPaterno}</p>
                                  <p className="text-[14px] text-cuaderno-grafito mt-0.5">{t.rut || '—'}</p>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <span className="text-[14px] text-cuaderno-tinta">
                                {activeShift ? activeShift.nombre : <span className="text-cuaderno-grafito">Sin Turno (General)</span>}
                              </span>
                            </td>
                            <td className="px-4 py-3">
                              <span className={`inline-flex px-2.5 py-1 rounded-full text-[13px] ${statusBadge}`}>
                                {statusLabel}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-[16px] ">
                              {marc.entrada ? fmtHora(marc.entrada) : <span className="text-cuaderno-columna">—</span>}
                            </td>
                            <td className="px-4 py-3 text-[16px] ">
                              {marc.salida ? fmtHora(marc.salida) : <span className="text-cuaderno-columna">—</span>}
                            </td>
                            <td className="px-4 py-3 text-[16px] text-cuaderno-verde ">
                              {marc.horasTrabajadas ? `${marc.horasTrabajadas} hrs` : <span className="text-cuaderno-columna">—</span>}
                            </td>
                            <td className="px-4 py-3">
                              {(isUserAdmin || marc.docId) && (
                                <button
                                  onClick={() => setEditMarcacionModal({
                                    nombre: `${t.nombre} ${t.apellidoPaterno}`,
                                    diaKey: diaKeyHoy,
                                    docId: marc.docId || `${uid}_${now.getFullYear()}_${fmt2(now.getMonth() + 1)}`,
                                    trabajadorUid: uid,
                                    entrada: marc.entrada ? fmtHora(marc.entrada) : '',
                                    salida: marc.salida ? fmtHora(marc.salida) : '',
                                    estadoJornada: marc.estadoJornada || 'presente',
                                    modificaciones: marc.modificaciones || []
                                  })}
                                  className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors"
                                  title="Editar registro (Auditoría DT)"
                                >
                                  
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {/* VISTA HISTORIAL */}
          {jornadasVista === 'historial' && (
            <>
              {/* Filtros historial */}
              <div className="bg-cuaderno-papel border border-cuaderno-renglon rounded-md p-4 flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] text-cuaderno-grafito">Mes:</span>
                  <select
                    className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta"
                    value={filtroMes}
                    onChange={e => { setFiltroMes(e.target.value); setPagina(1); }}
                  >
                    {MESES.map((m, i) => <option key={m} value={fmt2(i + 1)}>{m}</option>)}
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[14px] text-cuaderno-grafito">Año:</span>
                  <select
                    className="px-3 py-2 border-2 border-cuaderno-renglon rounded-md text-[16px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta"
                    value={filtroAnio}
                    onChange={e => { setFiltroAnio(e.target.value); setPagina(1); }}
                  >
                    {[2024, 2025, 2026, 2027].map(y => <option key={y} value={String(y)}>{y}</option>)}
                  </select>
                </div>

                <div className="relative flex-1 min-w-[200px]">
                  <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z"/></svg>
                  <input
                    className="w-full pl-9 pr-4 py-2 border-2 border-cuaderno-renglon rounded-md text-[14px] bg-cuaderno-hoja focus:outline-none focus:border-cuaderno-tinta"
                    placeholder="Buscar por trabajador o RUT..."
                    value={busqueda}
                    onChange={e => { setBusqueda(e.target.value); setPagina(1); }}
                  />
                </div>
              </div>

              {/* Tabla de Historial */}
              <div className="bg-cuaderno-hoja border border-cuaderno-renglon rounded-md overflow-hidden ">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[700px]">
                    <thead>
                      <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                        {['Trabajador', 'Período', 'Días con Marca', 'Modificaciones', 'Acciones'].map(h => (
                          <th key={h} className="px-4 py-3.5 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-cuaderno-renglon">
                      {pagHistorialJornadas.map(row => {
                        const t = row._trabajador;
                        const ini = `${t?.nombre?.[0] || ''}${t?.apellidoPaterno?.[0] || ''}`.toUpperCase();
                        const diasConEntrada = Object.values(row.registros || {}).filter(r => r.entrada).length;
                        const mods = (row.modificaciones || []).length;

                        return (
                          <tr key={row.id} className="hover:bg-cuaderno-papel/50 transition-colors">
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-md bg-cuaderno-papel text-cuaderno-tinta flex items-center justify-center text-[14px]">
                                  {ini}
                                </div>
                                <div>
                                  <p className=" text-cuaderno-tinta text-[16px]">{t ? `${t.nombre} ${t.apellidoPaterno}` : row.trabajadorNombre}</p>
                                  <p className="text-[14px] text-cuaderno-grafito mt-0.5">{t?.rut || '—'}</p>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-cuaderno-tinta text-[14px]">
                              {MESES[parseInt(row.mes) - 1]} {row.anio}
                            </td>
                            <td className="px-4 py-3">
                              <span className="text-[18px] text-cuaderno-tinta">{diasConEntrada}</span>
                              <span className="text-[14px] text-cuaderno-grafito ml-1">días marcados</span>
                            </td>
                            <td className="px-4 py-3">
                              {mods > 0 ? (
                                <span className="inline-flex items-center gap-1 px-2.5 text-[13px] text-cuaderno-margen resaltado resaltado-durazno">
                                  {mods} cambios
                                </span>
                              ) : (
                                <span className="text-[14px] text-cuaderno-columna">Sin cambios</span>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex gap-2">
                                <button
                                  onClick={() => exportarAsistenciaCSV(t, row._contrato || {}, row.registros || {}, row.mes, row.anio)}
                                  className="p-1.5 bg-cuaderno-menta/60 hover:bg-cuaderno-menta text-cuaderno-verde rounded-md transition-colors"
                                  title="Exportar CSV"
                                >
                                  
                                </button>
                                <button
                                  onClick={() => {
                                    setEditMarcacionModal({
                                      nombre: t ? `${t.nombre} ${t.apellidoPaterno}` : row.trabajadorNombre,
                                      docId: row.id,
                                      trabajadorUid: row.trabajadorId,
                                      calendarView: true,
                                      registros: row.registros || {},
                                      modificaciones: row.modificaciones || []
                                    });
                                  }}
                                  className="px-2.5 py-1 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta text-[14px] rounded-md transition-colors"
                                >
                                  Ver Ficha
                                </button>
                                {isUserAdmin && (
                                  <button
                                    onClick={() => handleDeleteJornadaDoc(row.id)}
                                    className="p-1.5 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-colors"
                                    title="Eliminar registro completo de este mes"
                                  >
                                    
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Paginación */}
              {totalPagHistJornadas > 1 && (
                <div className="flex items-center justify-between px-4 py-3 border border-cuaderno-renglon rounded-md bg-cuaderno-papel">
                  <p className="text-[14px] text-cuaderno-grafito">Mostrando {(pagina - 1) * PAG_LIMIT + 1}–{Math.min(pagina * PAG_LIMIT, historicalJornadasEnriquecidas.length)} de <strong>{historicalJornadasEnriquecidas.length}</strong></p>
                  <div className="flex gap-1">
                    <button disabled={pagina === 1} onClick={() => setPagina(p => p - 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border border-cuaderno-renglon rounded-md hover:border-cuaderno-columna disabled:opacity-40">← Ant</button>
                    <button disabled={pagina === totalPagHistJornadas} onClick={() => setPagina(p => p + 1)} className="px-3 py-1.5 text-[14px] bg-cuaderno-hoja border border-cuaderno-renglon rounded-md hover:border-cuaderno-columna disabled:opacity-40">Sig →</button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ════════════════════════════════
          TAB: ASIGNACIÓN DE TURNOS
      ════════════════════════════════ */}
      {activeTab === 'asignaciones' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center flex-wrap gap-3">
            <h3 className=" text-cuaderno-tinta text-[18px]">Asignación de Turnos a Trabajadores</h3>
            <div className="relative w-64">
              <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z"/></svg>
              <input
                className="w-full pl-9 pr-3 py-2 border border-cuaderno-renglon rounded-md text-[14px] focus:outline-none focus:border-cuaderno-tinta"
                placeholder="Buscar trabajador o turno..."
                value={busqueda}
                onChange={e => setBusqueda(e.target.value)}
              />
            </div>
          </div>

          <div className="bg-cuaderno-hoja border border-cuaderno-renglon rounded-md overflow-hidden ">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px]">
                <thead>
                  <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                    {['Trabajador', 'RUT', 'Área', 'Turno Vigente', 'Fecha Inicio', 'Fecha Término', 'Acciones'].map(h => (
                      <th key={h} className="px-4 py-3.5 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-cuaderno-renglon">
                  {assignationsFiltrados.map(t => {
                    const ini = `${t.nombre?.[0] || ''}${t.apellidoPaterno?.[0] || ''}`.toUpperCase();
                    return (
                      <tr key={t.id} className="hover:bg-cuaderno-papel/50 transition-colors">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-md bg-cuaderno-papel text-cuaderno-tinta flex items-center justify-center text-[14px]">
                              {ini}
                            </div>
                            <span className=" text-cuaderno-tinta text-[16px]">{t.nombre} {t.apellidoPaterno}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-[14px] text-cuaderno-grafito">{t.rut || '—'}</td>
                        <td className="px-4 py-3 text-[14px] text-cuaderno-tinta">{t.area || '—'}</td>
                        <td className="px-4 py-3">
                          {t._shift ? (
                            <span className="inline-flex px-2.5 text-[13px] text-cuaderno-tinta border border-cuaderno-columna resaltado resaltado-lavanda">
                              {t._shift.nombre}
                            </span>
                          ) : (
                            <span className="text-[14px] text-cuaderno-grafito italic">General (Sin Turno)</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-[14px] text-cuaderno-tinta">{t._assign?.fechaInicio || '—'}</td>
                        <td className="px-4 py-3 text-[14px] text-cuaderno-tinta">{t._assign?.fechaFin || 'Indefinido'}</td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => {
                              setAssigningWorker(t);
                              setShowAssignModal(true);
                            }}
                            className="px-3 py-1.5 bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja text-[14px] rounded-md transition-colors"
                          >
                            Asignar Turno
                          </button>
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

      {/* ════════════════════════════════
          TAB: CREACIÓN DE TURNOS
      ════════════════════════════════ */}
      {activeTab === 'turnos' && (
        <div className="space-y-4">
          <div className="flex justify-between items-center flex-wrap gap-3">
            <h3 className=" text-cuaderno-tinta text-[18px]">Configuración de Turnos de la Empresa</h3>
            <button
              onClick={() => {
                setEditingShift(null);
                setShowShiftModal(true);
              }}
              className="px-4 py-2 bg-cuaderno-tinta hover:bg-cuaderno-tinta text-cuaderno-hoja text-[14px] rounded-md flex items-center gap-1.5 transition-all active:scale-95"
            >
              Nuevo Turno
            </button>
          </div>

          {/* Grid de Turnos */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {turnosFiltrados.map(s => {
              const activeDays = Object.entries(s.dias || {}).filter(([_, d]) => d.activo);
              return (
                <div key={s.id} className="bg-cuaderno-hoja border border-cuaderno-renglon rounded-md p-5 transition-all flex flex-col justify-between">
                  <div>
                    <div className="flex justify-between items-start">
                      <div>
                        <h4 className=" text-cuaderno-tinta text-[18px] leading-snug">{s.nombre}</h4>
                        <span className="inline-block mt-1 text-[13px] text-cuaderno-tinta px-2">
                          {s.tipo}
                        </span>
                      </div>
                      <span className="text-[13px] text-cuaderno-grafito ">Tolerancia: {s.toleranciaEntradaMins}m</span>
                    </div>

                    {/* Timeline de días activos */}
                    <div className="mt-4 space-y-2">
                      <p className="text-[13px] text-cuaderno-grafito ">Horarios del Turno</p>
                      <div className="grid grid-cols-7 gap-1">
                        {['L','M','X','J','V','S','D'].map((dName, idx) => {
                          const keys = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
                          const dayKey = keys[idx];
                          const config = s.dias?.[dayKey];
                          return (
                            <div
                              key={dName}
                              className={`aspect-square rounded-md flex items-center justify-center text-[13px] border transition-colors ${
                                config?.activo ? 'bg-cuaderno-papel border-cuaderno-columna text-cuaderno-tinta' : 'bg-cuaderno-papel border-cuaderno-renglon text-cuaderno-columna'
                              }`}
                              title={config?.activo ? `${config.entrada} - ${config.salida} (${config.colacionMins}m break)` : 'Día Libre'}
                            >
                              {dName}
                            </div>
                          );
                        })}
                      </div>

                      <div className="divide-y divide-cuaderno-renglon max-h-36 overflow-y-auto mt-2 pr-1">
                        {activeDays.map(([dayKey, conf]) => (
                          <div key={dayKey} className="flex justify-between items-center py-1.5 text-[14px]">
                            <span className="capitalize text-cuaderno-tinta">{dayKey.replace('miercoles','miércoles').replace('sabado','sábado')}</span>
                            <span className=" text-cuaderno-grafito">
                              {conf.entrada} - {conf.salida} <span className="text-[13px] text-cuaderno-grafito">({conf.colacionMins}m col.)</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex gap-2 mt-5 pt-4 border-t border-cuaderno-renglon">
                    <button
                      onClick={() => {
                        setEditingShift(s);
                        setShowShiftModal(true);
                      }}
                      className="flex-1 py-1.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta text-[14px] rounded-md transition-all"
                    >
                      Editar
                    </button>
                    <button
                      onClick={() => setConfirmDeleteShift(s)}
                      className="px-3 py-1.5 bg-cuaderno-hoja hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-all"
                      title="Eliminar turno"
                    >
                      
                    </button>
                  </div>
                </div>
              );
            })}

            {turnosFiltrados.length === 0 && (
              <div className="col-span-full py-16 text-center text-cuaderno-grafito bg-cuaderno-hoja border border-cuaderno-renglon rounded-md">
                <p className="text-[16px] ">Sin turnos creados. Comienza agregando uno nuevo.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ════════════════════════════════
          TAB: TRABAJADORES CRUD (REUSED)
      ════════════════════════════════ */}
      {activeTab === 'trabajadores' && (
        <div className="bg-cuaderno-papel/50 rounded-md p-2 border border-cuaderno-renglon ">
          <TrabajadoresSection />
        </div>
      )}

      {/* ════════════════════════════════
          TAB: VACACIONES
      ════════════════════════════════ */}
      {activeTab === 'vacaciones' && (
        <VacacionesTabContent
          vacaciones={vacaciones}
          trabajadores={trabajadores}
          empresaId={empresaId}
          onSolicitar={() => setShowVacacionModal(true)}
          onAprobar={handleAprobarVacacion}
          onRechazar={handleRechazarVacacion}
        />
      )}

      {activeTab === 'ausencias' && (
        <AusenciasTabContent
          ausencias={ausencias}
          trabajadores={trabajadores}
          onAdd={() => { setEditingAusencia(null); setShowAusenciaModal(true); }}
          onEdit={(a) => { setEditingAusencia(a); setShowAusenciaModal(true); }}
          onDelete={handleDeleteAusencia}
        />
      )}

      {/* ========================================================
          MODALS & OVERLAYS
          ======================================================== */}

      {/* Modal Creación/Edición Turno */}
      {showShiftModal && (
        <ShiftModal
          isOpen={showShiftModal}
          onClose={() => {
            setShowShiftModal(false);
            setEditingShift(null);
          }}
          onSave={handleSaveShift}
          editData={editingShift}
        />
      )}

      {/* Confirmación Eliminar Turno */}
      <ConfirmDialog
        isOpen={!!confirmDeleteShift}
        onClose={() => setConfirmDeleteShift(null)}
        onConfirm={handleDeleteShift}
        nombre={confirmDeleteShift ? `el turno "${confirmDeleteShift.nombre}"` : ''}
      />

      {/* Modal Asignar Turno */}
      {showAssignModal && assigningWorker && (
        <AssignShiftModal
          isOpen={showAssignModal}
          onClose={() => {
            setShowAssignModal(false);
            setAssigningWorker(null);
          }}
          worker={assigningWorker}
          turnos={turnos}
          currentAssignment={asignaciones.find(a => a.trabajadorId === assigningWorker.id && a.activo)}
          contrato={contratos?.find(c => c.trabajadorId === assigningWorker.id && c.estado === 'vigente')
                 || contratos?.find(c => c.trabajadorId === assigningWorker.id)}
          onSave={handleAssignShift}
        />
      )}

      {/* Modal Edición Marcación (Jornadas) */}
      {editMarcacionModal && (
        <EditMarcacionModal
          isOpen={!!editMarcacionModal}
          onClose={() => setEditMarcacionModal(null)}
          item={editMarcacionModal}
          onSave={handleSaveEditMarcacion}
          isAdmin={isUserAdmin}
          onTriggerEdit={(diaKey, r) => {
            setEditMarcacionModal({
              nombre: editMarcacionModal.nombre,
              diaKey: diaKey,
              docId: editMarcacionModal.docId,
              trabajadorUid: editMarcacionModal.trabajadorUid,
              entrada: r.entrada ? fmtHora(r.entrada) : '',
              salida: r.salida ? fmtHora(r.salida) : '',
              estadoJornada: r.estadoJornada || 'presente',
              modificaciones: editMarcacionModal.modificaciones || []
            });
          }}
          onTriggerDeleteDay={async (diaKey) => {
            if (!confirm(`¿Está seguro de eliminar la marcación del día ${diaKey}?`)) return;
            try {
              const ref = doc(db, 'empresas', empresaId, 'asistencia', editMarcacionModal.docId);
              const snap = await getDoc(ref);
              if (!snap.exists()) return;
              const data = snap.data();

              const currentReg = data.registros?.[diaKey] || {};
              const updatedReg = {
                ...data.registros,
                [diaKey]: {
                  ...currentReg,
                  entrada: null,
                  salida: null,
                  estadoJornada: 'libre',
                  horasTrabajadas: 0,
                  horasExtra: 0
                }
              };

              const modLog = {
                campo: `registros.${diaKey}`,
                valorAntes: { entrada: currentReg.entrada || null, salida: currentReg.salida || null, estadoJornada: currentReg.estadoJornada || null },
                valorDespues: { entrada: null, salida: null, estadoJornada: 'libre' },
                justificacion: 'Eliminación manual por Administrador',
                modificadoPor: auth.currentUser?.email || 'Admin',
                timestamp: new Date()
              };

              await updateDoc(ref, {
                registros: updatedReg,
                modificaciones: [...(data.modificaciones || []), modLog]
              });

              setEditMarcacionModal({
                ...editMarcacionModal,
                registros: updatedReg,
                modificaciones: [...(data.modificaciones || []), modLog]
              });
              alert('Marcación del día eliminada con éxito.');
            } catch (e) {
              alert('Error al eliminar marcación: ' + e.message);
            }
          }}
        />
      )}

      {/* Modal Solicitar Vacaciones */}
      {showVacacionModal && (
        <SolicitarVacacionesModal
          isOpen={showVacacionModal}
          onClose={() => setShowVacacionModal(false)}
          trabajadores={trabajadores}
          vacaciones={vacaciones}
          contratos={contratosVac}
          onSave={handleSaveVacacion}
        />
      )}

      {/* Modal Ausencias */}
      {showAusenciaModal && (
        <AusenciaModal
          isOpen={showAusenciaModal}
          onClose={() => {
            setShowAusenciaModal(false);
            setEditingAusencia(null);
          }}
          editData={editingAusencia}
          trabajadores={trabajadores}
          // El modal guardaba bien, pero nadie le pasaba `onSaved`. Como la
          // lista se alimenta de un onSnapshot, la ausencia nueva aparecía
          // sola unos segundos después — y entremedio parecía que no se había
          // registrado nada. Con el callback el cierre y la actualización van
          // juntos, y además sirve si algún día la carga deja de ser en vivo.
          onSaved={() => {
            setShowAusenciaModal(false);
            setEditingAusencia(null);
          }}
        />
      )}
    </div>
  );
}

// ==========================================
// SUB-COMPONENTS
// ==========================================

const HORAS_INTERVALO = (() => {
  const options = [];
  for (let h = 0; h < 24; h++) {
    for (let m = 0; m < 60; m += 15) {
      const hh = String(h).padStart(2, '0');
      const mm = String(m).padStart(2, '0');
      const ampm = h >= 12 ? 'p.m.' : 'a.m.';
      const hour12 = h % 12 === 0 ? 12 : h % 12;
      const label = `${String(hour12).padStart(2, '0')}:${mm} ${ampm}`;
      options.push({ value: `${hh}:${mm}`, label });
    }
  }
  return options;
})();

function ShiftModal({ isOpen, onClose, onSave, editData }) {
  const [nombre, setNombre] = useState('');
  const [tipo, setTipo] = useState('semanal');
  const [toleranciaEntradaMins, setTolerancia] = useState(10);
  const [dias, setDias] = useState(() => {
    const empty = {};
    DIAS_SEMANA.forEach(d => {
      empty[d.key] = { activo: true, entrada: '09:00', salida: '18:00', colacionMins: 60 };
    });
    return empty;
  });

  useEffect(() => {
    if (editData) {
      setNombre(editData.nombre || '');
      setTipo(editData.tipo || 'semanal');
      setTolerancia(editData.toleranciaEntradaMins ?? 10);
      if (editData.dias) {
        setDias(editData.dias);
      }
    }
  }, [editData]);

  const setDayVal = (dayKey, field, val) => {
    setDias(prev => ({
      ...prev,
      [dayKey]: {
        ...prev[dayKey],
        [field]: val
      }
    }));
  };

  const duplicarHorario = (fromDayKey) => {
    const sourceConfig = dias[fromDayKey];
    if (!sourceConfig) return;

    setDias(prev => {
      const next = { ...prev };
      Object.keys(next).forEach(dayKey => {
        if (next[dayKey].activo) {
          next[dayKey] = {
            ...next[dayKey],
            entrada: sourceConfig.entrada,
            salida: sourceConfig.salida,
            colacionMins: sourceConfig.colacionMins
          };
        }
      });
      return next;
    });
  };

  const getOptionsForVal = (val) => {
    if (!val) return HORAS_INTERVALO;
    const exists = HORAS_INTERVALO.some(opt => opt.value === val);
    if (exists) return HORAS_INTERVALO;

    const parts = val.split(':');
    if (parts.length === 2) {
      const h = parseInt(parts[0]);
      const m = parseInt(parts[1]);
      if (!isNaN(h) && !isNaN(m)) {
        const hh = String(h).padStart(2, '0');
        const mm = String(m).padStart(2, '0');
        const ampm = h >= 12 ? 'p.m.' : 'a.m.';
        const hour12 = h % 12 === 0 ? 12 : h % 12;
        const label = `${String(hour12).padStart(2, '0')}:${mm} ${ampm}`;
        const newOpt = { value: `${hh}:${mm}`, label };
        return [...HORAS_INTERVALO, newOpt].sort((a, b) => a.value.localeCompare(b.value));
      }
    }
    return HORAS_INTERVALO;
  };

  const handleSave = () => {
    if (!nombre.trim()) {
      alert('El nombre del turno es obligatorio.');
      return;
    }
    onSave({ nombre, tipo, toleranciaEntradaMins, dias });
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={editData ? 'Editar Turno' : 'Nuevo Turno'} subtitle="Definición de jornada y horarios semanales">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Nombre del Turno</label>
            <input className={inp} placeholder="Ej: Oficina L-V" value={nombre} onChange={e => setNombre(e.target.value)} />
          </div>
          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Tipo de Turno</label>
            <select className={inp} value={tipo} onChange={e => setTipo(e.target.value)}>
              <option value="semanal">Semanal Estándar</option>
              <option value="rotativo">Rotativo</option>
              <option value="mensual">Mensual</option>
            </select>
          </div>
          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Tolerancia Entrada (Mins)</label>
            <input type="number" className={inp} placeholder="10" value={toleranciaEntradaMins} onChange={e => setTolerancia(e.target.value)} />
          </div>
        </div>

        {/* Schedule grid */}
        <div className="mt-4 border border-cuaderno-renglon rounded-md overflow-hidden">
          <div className="bg-cuaderno-papel px-4 py-2 border-b border-cuaderno-renglon flex justify-between text-[13px] text-cuaderno-grafito ">
            <span className="w-24">Día</span>
            <span className="w-16 text-center">Activo</span>
            <span className="flex-1 text-center">Horario Entrada/Salida</span>
            <span className="w-24 text-center">Colación (Mins)</span>
            <span className="w-24 text-center">Acciones</span>
          </div>

          <div className="divide-y divide-cuaderno-renglon bg-cuaderno-hoja">
            {DIAS_SEMANA.map(day => {
              const config = dias[day.key] || { activo: false, entrada: '09:00', salida: '18:00', colacionMins: 60 };
              const optionsEntrada = getOptionsForVal(config.entrada);
              const optionsSalida = getOptionsForVal(config.salida);

              return (
                <div key={day.key} className="px-4 py-3 flex items-center justify-between gap-4">
                  <span className="w-24 text-cuaderno-tinta text-[14px]">{day.label}</span>

                  <div className="w-16 flex justify-center">
                    <input
                      type="checkbox"
                      checked={config.activo}
                      onChange={e => setDayVal(day.key, 'activo', e.target.checked)}
                      className="w-4 h-4 rounded text-cuaderno-tinta focus:ring-cuaderno-tinta/30 border-cuaderno-columna"
                    />
                  </div>

                  <div className="flex-1 flex items-center justify-center gap-2">
                    <select
                      disabled={!config.activo}
                      value={config.entrada || '09:00'}
                      onChange={e => setDayVal(day.key, 'entrada', e.target.value)}
                      className="px-2 py-1.5 text-[14px] border rounded-md focus:outline-none focus:border-cuaderno-tinta disabled:bg-cuaderno-papel bg-cuaderno-hoja cursor-pointer"
                    >
                      {optionsEntrada.map(opt => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                    <span className="text-cuaderno-grafito text-[14px]">a</span>
                    <select
                      disabled={!config.activo}
                      value={config.salida || '18:00'}
                      onChange={e => setDayVal(day.key, 'salida', e.target.value)}
                      className="px-2 py-1.5 text-[14px] border rounded-md focus:outline-none focus:border-cuaderno-tinta disabled:bg-cuaderno-papel bg-cuaderno-hoja cursor-pointer"
                    >
                      {optionsSalida.map(opt => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>

                  <div className="w-24">
                    <input
                      type="number"
                      disabled={!config.activo}
                      placeholder="60"
                      value={config.colacionMins ?? 60}
                      onChange={e => setDayVal(day.key, 'colacionMins', parseInt(e.target.value) || 0)}
                      className="w-full px-2 py-1.5 text-[14px] border rounded-md text-center focus:outline-none focus:border-cuaderno-tinta disabled:bg-cuaderno-papel"
                    />
                  </div>

                  <div className="w-24 flex justify-center">
                    {config.activo ? (
                      <button
                        type="button"
                        onClick={() => duplicarHorario(day.key)}
                        className="px-2.5 py-1 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded text-[13px] transition-all flex items-center gap-1 border border-cuaderno-columna active:scale-95"
                        title="Copiar horario y colación de este día a los demás días seleccionados"
                      >
                        Copiar a seleccionados
                      </button>
                    ) : (
                      <span className="text-[13px] text-cuaderno-columna italic">Inactivo</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-4">
          <button onClick={onClose} className="px-4 py-2 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md">
            Cancelar
          </button>
          <button
            onClick={handleSave}
            className="px-6 py-2 text-cuaderno-tinta text-[16px] rounded-md"
            style={{ background: '#F5F8EF' }}
          >
            {editData ? 'Actualizar Turno' : 'Crear Turno'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function AssignShiftModal({ isOpen, onClose, worker, turnos, currentAssignment, contrato, onSave }) {
  const [turnoId, setTurnoId] = useState(currentAssignment?.turnoId || '');

  // La asignación arranca en la fecha de contratación, no en hoy.
  //
  // Con "hoy" por defecto, la asistencia de todo el tiempo ya trabajado quedaba
  // sin turno asociado: los días previos no se podían analizar ni comparar
  // contra jornada, y el hueco solo se notaba semanas después. La fecha de
  // ingreso es el momento en que la obligación de registrar asistencia empieza
  // de verdad (Art. 33 CT).
  //
  // Orden: la asignación que ya existía, la fecha de inicio del contrato
  // vigente, la fecha de ingreso de la ficha, y recién ahí hoy.
  const [fechaInicio, setFechaInicio] = useState(() => {
    const hoy = hoyISO();
    return currentAssignment?.fechaInicio
      || contrato?.fechaInicio
      || worker?.fechaIngreso
      || hoy;
  });
  const [fechaFin, setFechaFin] = useState(currentAssignment?.fechaFin || '');

  const handleSave = () => {
    if (!turnoId || !fechaInicio) {
      alert('El turno y la fecha de inicio son obligatorios.');
      return;
    }
    onSave(turnoId, fechaInicio, fechaFin);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Asignar Turno" subtitle={`Vincular turno de trabajo a: ${worker.nombre} ${worker.apellidoPaterno}`}>
      <div className="space-y-4">
        <div>
          <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Seleccionar Turno</label>
          <select className={inp} value={turnoId} onChange={e => setTurnoId(e.target.value)}>
            <option value="">Seleccionar turno de la empresa...</option>
            {turnos.map(t => (
              <option key={t.id} value={t.id}>{t.nombre} ({t.tipo})</option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Fecha de Inicio</label>
            <input type="date" className={inp} value={fechaInicio} onChange={e => setFechaInicio(e.target.value)} />
            {!currentAssignment && (contrato?.fechaInicio || worker?.fechaIngreso) && (
              <p className="text-[14px] text-cuaderno-grafito mt-1 leading-snug">
                Precargada con {contrato?.fechaInicio ? 'el inicio del contrato' : 'la fecha de ingreso'}:
                así la asistencia ya registrada queda cubierta por el turno. Cámbiala si el turno
                empieza después.
              </p>
            )}
          </div>
          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Fecha de Término (Opcional)</label>
            <input type="date" className={inp} value={fechaFin} onChange={e => setFechaFin(e.target.value)} />
          </div>
        </div>

        {currentAssignment && (
          <div className="p-3 bg-cuaderno-hoja border border-cuaderno-columna text-cuaderno-margen rounded-md text-[14px]">
            El trabajador ya tiene el turno "{turnos.find(t => t.id === currentAssignment.turnoId)?.nombre || ''}" asignado. Al guardar esta nueva asignación, la anterior se marcará como finalizada.
          </div>
        )}

        <div className="flex justify-end gap-2 pt-4">
          <button onClick={onClose} className="px-4 py-2 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md">
            Cancelar
          </button>
          <button
            onClick={handleSave}
            className="px-6 py-2 text-cuaderno-tinta text-[16px] rounded-md"
            style={{ background: '#F5F8EF' }}
          >
            Guardar Asignación
          </button>
        </div>
      </div>
    </Modal>
  );
}

function EditMarcacionModal({ isOpen, onClose, item, onSave, isAdmin, onTriggerEdit, onTriggerDeleteDay }) {
  const [entrada, setEntrada] = useState(item.entrada || '');
  const [salida, setSalida] = useState(item.salida || '');
  const [estadoJornada, setEstadoJornada] = useState(item.estadoJornada || 'presente');
  const [justificacion, setJustificacion] = useState('');
  const [error, setError] = useState('');

  const handleSave = () => {
    if (!justificacion.trim()) {
      setError('La justificación es obligatoria para registrar una auditoría válida.');
      return;
    }
    onSave({ entrada, salida, estadoJornada, justificacion });
  };

  const inpClass = 'w-full border-2 border-cuaderno-renglon rounded-md px-3 py-2.5 text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja transition-all';

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={item.calendarView ? `Historial Mensual: ${item.nombre}` : 'Editar Fichaje'} subtitle={item.calendarView ? 'Modificación de asistencia histórica' : `Edición de marca para: ${item.nombre}`}>
      {item.calendarView ? (
        <div className="space-y-4">
          <div className="max-h-96 overflow-y-auto divide-y divide-cuaderno-renglon pr-1">
            {Object.entries(item.registros)
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([diaKey, r]) => (
                <div key={diaKey} className="py-2.5 flex items-center justify-between gap-4 text-[14px]">
                  <div>
                    <span className=" text-cuaderno-tinta text-[16px] w-8 inline-block">Día {diaKey}</span>
                    <span className="text-cuaderno-grafito ">{r.turnoNombre || 'Sin Turno'}</span>
                  </div>
                  <div className="flex items-center gap-3 ">
                    <span className="text-cuaderno-tinta">Entrada: {r.entrada ? new Date(r.entrada.toDate ? r.entrada.toDate() : r.entrada).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }) : '—'}</span>
                    <span className="text-cuaderno-tinta">Salida: {r.salida ? new Date(r.salida.toDate ? r.salida.toDate() : r.salida).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }) : '—'}</span>
                    {r.horasTrabajadas > 0 && (
                      <span className=" text-cuaderno-verde">({r.horasTrabajadas} hrs)</span>
                    )}
                    {isAdmin && (
                      <div className="flex gap-1 ml-2">
                        <button
                          onClick={() => onTriggerEdit(diaKey, r)}
                          className="p-1 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded transition-colors"
                          title="Editar este día"
                        >
                          
                        </button>
                        {(r.entrada || r.salida || r.estadoJornada !== 'libre') && (
                          <button
                            onClick={() => onTriggerDeleteDay(diaKey)}
                            className="p-1 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded transition-colors"
                            title="Eliminar marca del día"
                          >
                            
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))}
          </div>

          <div className="pt-4 border-t border-cuaderno-renglon">
            <h4 className=" text-cuaderno-tinta text-[14px] mb-2">Registro de Auditoría de Cambios ({item.modificaciones.length})</h4>
            <div className="max-h-36 overflow-y-auto bg-cuaderno-papel border border-cuaderno-renglon rounded-md p-3 divide-y divide-cuaderno-renglon">
              {item.modificaciones.map((m, i) => (
                <div key={i} className="py-2 text-[14px] first:pt-0 last:pb-0">
                  <p className=" text-cuaderno-tinta">{m.justificacion}</p>
                  <p className="text-cuaderno-grafito mt-0.5">Modificado por {m.modificadoPor} el {m.timestamp?.toDate ? m.timestamp.toDate().toLocaleDateString('es-CL') : 'recientemente'}</p>
                </div>
              ))}
              {item.modificaciones.length === 0 && (
                <p className="text-[14px] text-cuaderno-grafito text-center py-4">No se registran cambios de auditoría.</p>
              )}
            </div>
          </div>

          <div className="flex justify-end pt-4">
            <button onClick={onClose} className="px-5 py-2.5 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md">
              Cerrar
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Hora Entrada</label>
              <input type="time" className={inpClass} value={entrada} onChange={e => setEntrada(e.target.value)} />
            </div>
            <div>
              <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Hora Salida</label>
              <input type="time" className={inpClass} value={salida} onChange={e => setSalida(e.target.value)} />
            </div>
          </div>

          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Estado de Jornada</label>
            <select className={inpClass} value={estadoJornada} onChange={e => setEstadoJornada(e.target.value)}>
              <option value="presente">Presente</option>
              <option value="retraso">Retraso</option>
              <option value="inasistencia">Inasistencia</option>
              <option value="vacaciones">Vacaciones</option>
              <option value="licencia">Licencia</option>
              <option value="libre">Libre / Descanso</option>
            </select>
          </div>

          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">
              Justificación de la Modificación <span className="text-cuaderno-roja">*</span>
            </label>
            <textarea
              className={inpClass + ' resize-none'}
              rows={3}
              placeholder="Ej: Trabajador olvidó registrar salida debido a corte de luz."
              value={justificacion}
              onChange={e => {
                setJustificacion(e.target.value);
                setError('');
              }}
            />
            <p className="text-[13px] text-cuaderno-grafito mt-1">Este log es requerido por la Dirección del Trabajo (DT) para validar modificaciones manuales.</p>
          </div>

          {error && (
            <div className="p-3 bg-cuaderno-hoja border border-cuaderno-columna text-cuaderno-roja text-[14px] rounded-md">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-4">
            <button onClick={onClose} className="px-4 py-2 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md">
              Cancelar
            </button>
            <button
              onClick={handleSave}
              className="px-6 py-2 text-cuaderno-tinta text-[16px] rounded-md"
              style={{ background: '#F5F8EF' }}
            >
              Guardar Cambios
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function VacacionesTabContent({ vacaciones, trabajadores, empresaId, onSolicitar, onAprobar, onRechazar }) {
  const [filtroEstado, setFiltroEstado] = useState('todos');
  const [busqueda, setBusqueda] = useState('');

  // 1. Calculations for KPIs
  const now = new Date();
  const currentYearStr = String(now.getFullYear());
  const currentMonthStr = String(now.getMonth() + 1).padStart(2, '0');

  const diasSolicitadosMes = vacaciones
    .filter(v => v.desde.startsWith(`${currentYearStr}-${currentMonthStr}`) && (v.estado === 'pendiente' || v.estado === 'aprobado'))
    .reduce((acc, v) => acc + (v.diasSolicitados || 0), 0);

  const diasPorAutorizar = vacaciones
    .filter(v => v.estado === 'pendiente')
    .reduce((acc, v) => acc + (v.diasSolicitados || 0), 0);

  const diasAprobadosAnio = vacaciones
    .filter(v => v.desde.startsWith(currentYearStr) && v.estado === 'aprobado')
    .reduce((acc, v) => acc + (v.diasSolicitados || 0), 0);

  // 2. Filter requests list
  const filteredVacaciones = vacaciones.filter(v => {
    const q = busqueda.toLowerCase();
    const matchesSearch = !busqueda || v.trabajadorNombre.toLowerCase().includes(q);
    const matchesEstado = filtroEstado === 'todos' || v.estado === filtroEstado;
    return matchesSearch && matchesEstado;
  });

  return (
    <div className="space-y-6">
      {/* ── KPI CARDS ── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Card 1 */}
        <div className="relative overflow-hidden rounded-md bg-cuaderno-tinta p-5 text-cuaderno-hoja ">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[13px] text-cuaderno-verde/80">Días Solicitados del Mes</p>
              <h4 className="text-[28px] mt-2 ">{diasSolicitadosMes}</h4>
            </div>
            <div className="p-2 bg-cuaderno-hoja rounded-md">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
          </div>
          <div className="absolute right-0 bottom-0 translate-x-4 translate-y-4 w-24 h-24 bg-cuaderno-hoja rounded-full blur-xl pointer-events-none" />
        </div>

        {/* Card 2 */}
        <div className="relative overflow-hidden rounded-md bg-cuaderno-tinta p-5 text-cuaderno-hoja ">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[13px] text-cuaderno-columna/80">Días por Autorizar</p>
              <h4 className="text-[28px] mt-2 ">{diasPorAutorizar}</h4>
            </div>
            <div className="p-2 bg-cuaderno-hoja rounded-md">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            </div>
          </div>
          <div className="absolute right-0 bottom-0 translate-x-4 translate-y-4 w-24 h-24 bg-cuaderno-hoja rounded-full blur-xl pointer-events-none" />
        </div>

        {/* Card 3 */}
        <div className="relative overflow-hidden rounded-md bg-cuaderno-tinta p-5 text-cuaderno-hoja ">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[13px] text-cuaderno-margen/80">Días Aprobados este Año</p>
              <h4 className="text-[28px] mt-2 ">{diasAprobadosAnio}</h4>
            </div>
            <div className="p-2 bg-cuaderno-hoja rounded-md">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
          </div>
          <div className="absolute right-0 bottom-0 translate-x-4 translate-y-4 w-24 h-24 bg-cuaderno-hoja rounded-full blur-xl pointer-events-none" />
        </div>
      </div>

      {/* ── FILTERS AND ACTION BAR ── */}
      <div className="bg-cuaderno-papel/50 border border-cuaderno-renglon rounded-md p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          {/* Search */}
          <div className="relative w-full sm:w-64">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z"/>
            </svg>
            <input
              className="w-full pl-9 pr-3 py-2.5 border border-cuaderno-renglon rounded-md text-[14px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja"
              placeholder="Buscar por trabajador..."
              value={busqueda}
              onChange={e => setBusqueda(e.target.value)}
            />
          </div>

          {/* Status Select */}
          <div className="w-full sm:w-44">
            <select
              className="w-full px-3 py-2.5 border border-cuaderno-renglon rounded-md text-[14px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja"
              value={filtroEstado}
              onChange={e => setFiltroEstado(e.target.value)}
            >
              <option value="todos">Todos los Estados</option>
              <option value="pendiente">Pendientes</option>
              <option value="aprobado">Aprobados</option>
              <option value="rechazado">Rechazados</option>
            </select>
          </div>
        </div>

        {/* Action Button */}
        <div>
          <button
            onClick={onSolicitar}
            className="w-full sm:w-auto px-5 py-2.5 text-cuaderno-tinta text-[14px] rounded-md flex items-center justify-center gap-2 transition-all"
            style={{ background: '#F5F8EF' }}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            Solicitar Vacaciones
          </button>
        </div>
      </div>

      {/* ── REQUESTS TABLE ── */}
      <div className="bg-cuaderno-hoja border border-cuaderno-renglon rounded-md overflow-hidden ">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[800px]">
            <thead>
              <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                {['Trabajador', 'Días Solicitados', 'Días Disponibles', 'Desde', 'Hasta', 'Estado', 'Acciones'].map(h => (
                  <th key={h} className="px-4 py-3.5 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cuaderno-renglon">
              {filteredVacaciones.map(v => {
                const ini = v.trabajadorNombre ? `${v.trabajadorNombre[0]}`.toUpperCase() : 'V';
                return (
                  <tr key={v.id} className="hover:bg-cuaderno-papel/50 transition-colors">
                    {/* Trabajador */}
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-md bg-cuaderno-papel text-cuaderno-tinta flex items-center justify-center text-[14px]">
                          {ini}
                        </div>
                        <div>
                          <span className=" text-cuaderno-tinta text-[16px] block">{v.trabajadorNombre}</span>
                          {v.observaciones && (
                            <span className="text-[13px] text-cuaderno-grafito block mt-0.5 line-clamp-1 max-w-[200px]" title={v.observaciones}>
                              "{v.observaciones}"
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Días Solicitados */}
                    <td className="px-4 py-3.5 text-cuaderno-tinta text-[16px]">
                      {v.diasSolicitados} {v.diasSolicitados === 1 ? 'día' : 'días'}
                    </td>

                    {/* Días Disponibles */}
                    <td className="px-4 py-3.5 text-cuaderno-grafito text-[14px]">
                      {v.diasDisponibles ?? 15.0} días
                    </td>

                    {/* Desde */}
                    <td className="px-4 py-3.5 text-cuaderno-tinta text-[14px]">
                      {v.desde}
                    </td>

                    {/* Hasta */}
                    <td className="px-4 py-3.5 text-cuaderno-tinta text-[14px]">
                      {v.hasta}
                    </td>

                    {/* Estado */}
                    <td className="px-4 py-3.5">
                      {v.estado === 'pendiente' && (
                        <span className="inline-flex px-2.5 text-[13px] text-cuaderno-margen border border-cuaderno-columna resaltado resaltado-durazno">
                          Pendiente
                        </span>
                      )}
                      {v.estado === 'aprobado' && (
                        <span className="inline-flex px-2.5 text-[13px] text-cuaderno-verde border border-cuaderno-columna resaltado resaltado-menta">
                          Aprobado
                        </span>
                      )}
                      {v.estado === 'rechazado' && (
                        <span className="inline-flex px-2.5 text-[13px] text-cuaderno-roja border border-cuaderno-columna resaltado resaltado-rosa">
                          Rechazado
                        </span>
                      )}
                    </td>

                    {/* Acciones */}
                    <td className="px-4 py-3.5">
                      {v.estado === 'pendiente' ? (
                        <div className="flex gap-2">
                          <button
                            onClick={() => onAprobar(v)}
                            className="px-3 py-1.5 bg-cuaderno-verde hover:bg-cuaderno-verde text-cuaderno-hoja text-[14px] rounded-md transition-all"
                          >
                            Aprobar
                          </button>
                          <button
                            onClick={() => onRechazar(v)}
                            className="px-3 py-1.5 bg-cuaderno-roja hover:bg-cuaderno-roja text-cuaderno-hoja text-[14px] rounded-md transition-all"
                          >
                            Rechazar
                          </button>
                        </div>
                      ) : (
                        <span className="text-[14px] text-cuaderno-grafito italic">Sin acciones</span>
                      )}
                    </td>
                  </tr>
                );
              })}

              {filteredVacaciones.length === 0 && (
                <tr>
                  <td colSpan={7} className="text-center py-8 text-[14px] text-cuaderno-grafito bg-cuaderno-papel/30">
                    No se encontraron solicitudes de vacaciones.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function SolicitarVacacionesModal({ isOpen, onClose, trabajadores, vacaciones = [], contratos = [], onSave }) {
  const [trabajadorId, setTrabajadorId] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [observaciones, setObservaciones] = useState('');
  
  const diasSolicitados = calcularDiasHabiles(desde, hasta);
  const selectedWorker = trabajadores.find(t => t.id === trabajadorId);
  // Saldo calculado: saldo inicial + devengado − aprobadas (Art. 67-69).
  const saldoDe = (t) => {
    const c = contratos.find(x => x.trabajadorId === t.id && x.estado === 'vigente');
    return resumenVacaciones({ trabajador: t, fechaIngreso: c?.fechaInicio, vacaciones }).saldo;
  };
  const diasDisponibles = selectedWorker ? saldoDe(selectedWorker) : 0;

  const handleSave = () => {
    if (!trabajadorId) {
      alert('Debe seleccionar un trabajador.');
      return;
    }
    if (!desde || !hasta) {
      alert('Debe especificar ambas fechas.');
      return;
    }
    if (diasSolicitados <= 0) {
      alert('La fecha de término debe ser posterior a la fecha de inicio y contemplar días hábiles.');
      return;
    }
    
    onSave({
      trabajadorId,
      trabajadorNombre: `${selectedWorker.nombre} ${selectedWorker.apellidoPaterno || ''} ${selectedWorker.apellidoMaterno || ''}`.trim(),
      diasSolicitados,
      diasDisponibles,
      desde,
      hasta,
      observaciones
    });
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Solicitar Vacaciones" subtitle="Crear una nueva solicitud de días libres">
      <div className="space-y-4">
        <div>
          <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Seleccionar Trabajador</label>
          <select 
            className="w-full border-2 border-cuaderno-renglon rounded-md px-3 py-2.5 text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" 
            value={trabajadorId} 
            onChange={e => setTrabajadorId(e.target.value)}
          >
            <option value="">Seleccione un trabajador...</option>
            {trabajadores.map(t => (
              <option key={t.id} value={t.id}>
                {t.nombre} {t.apellidoPaterno} - Saldo: {saldoDe(t)} días
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Desde</label>
            <input 
              type="date" 
              className="w-full border-2 border-cuaderno-renglon rounded-md px-3 py-2.5 text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" 
              value={desde} 
              onChange={e => setDesde(e.target.value)} 
            />
          </div>
          <div>
            <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Hasta</label>
            <input 
              type="date" 
              className="w-full border-2 border-cuaderno-renglon rounded-md px-3 py-2.5 text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja" 
              value={hasta} 
              onChange={e => setHasta(e.target.value)} 
            />
          </div>
        </div>

        {desde && hasta && (
          <div className="p-3 bg-cuaderno-hoja border border-cuaderno-columna rounded-md flex items-center justify-between text-[14px] text-cuaderno-tinta">
            <div>
              <span className="block text-cuaderno-tinta text-[13px] ">Cálculo de Días Hábiles</span>
              <span className="text-[16px] text-cuaderno-tinta">{diasSolicitados} días solicitados</span>
            </div>
            {selectedWorker && (
              <div className="text-right">
                <span className="block text-cuaderno-tinta text-[13px] ">Saldo Proyectado</span>
                <span className={`text-[16px] ${diasDisponibles - diasSolicitados < 0 ? 'text-cuaderno-roja' : 'text-cuaderno-tinta'}`}>
                  {(diasDisponibles - diasSolicitados).toFixed(2)} días
                </span>
              </div>
            )}
          </div>
        )}

        <div>
          <label className="block text-[14px] text-cuaderno-grafito mb-1.5">Observaciones</label>
          <textarea 
            className="w-full border-2 border-cuaderno-renglon rounded-md px-3 py-2.5 text-[16px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja resize-none" 
            rows={3} 
            placeholder="Ej: Vacaciones correspondientes al periodo 2025." 
            value={observaciones} 
            onChange={e => setObservaciones(e.target.value)} 
          />
        </div>

        <div className="flex justify-end gap-2 pt-4">
          <button onClick={onClose} className="px-4 py-2 bg-cuaderno-papel hover:bg-cuaderno-separador text-cuaderno-tinta text-[16px] rounded-md">
            Cancelar
          </button>
          <button
            onClick={handleSave}
            className="px-6 py-2 text-cuaderno-tinta text-[16px] rounded-md"
            style={{ background: '#F5F8EF' }}
          >
            Crear Solicitud
          </button>
        </div>
      </div>
    </Modal>
  );
}

function AusenciasTabContent({ ausencias, trabajadores, onAdd, onEdit, onDelete }) {
  const [filtroTipo, setFiltroTipo] = useState('todos');
  const [busqueda, setBusqueda] = useState('');

  const now = new Date();
  const currentYearStr = String(now.getFullYear());
  const currentMonthStr = String(now.getMonth() + 1).padStart(2, '0');
  const currentMonthPrefix = `${currentYearStr}-${currentMonthStr}`;

  const isAusenciaActiva = (a) => {
    if (!a.fechaDesde) return false;
    const start = new Date(a.fechaDesde + 'T00:00:00');
    const end = new Date(start);
    end.setDate(end.getDate() + (Number(a.dias) || 1));
    const normalizedToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return normalizedToday >= start && normalizedToday < end;
  };

  const totalAusenciasMes = ausencias.filter(a => a.fechaDesde && a.fechaDesde.startsWith(currentMonthPrefix)).length;

  const licenciasMedicasActivas = ausencias.filter(a => 
    (a.tipo === 'licencia medica' || a.tipo === 'licencia maternal') && isAusenciaActiva(a)
  ).length;

  const permisosSinGoceActivos = ausencias.filter(a => 
    a.tipo === 'sin goce' && isAusenciaActiva(a)
  ).length;

  const enrichedAusencias = ausencias.map(a => {
    const worker = trabajadores.find(t => t.id === a.trabajadorId);
    return {
      ...a,
      _worker: worker,
      trabajadorNombre: worker ? `${worker.nombre} ${worker.apellidoPaterno}` : 'Trabajador no encontrado'
    };
  });

  const filteredAusencias = enrichedAusencias.filter(a => {
    const nameMatch = !busqueda || a.trabajadorNombre.toLowerCase().includes(busqueda.toLowerCase()) || (a._worker?.rut && a._worker.rut.toLowerCase().includes(busqueda.toLowerCase()));
    const tipoMatch = filtroTipo === 'todos' || a.tipo === filtroTipo;
    return nameMatch && tipoMatch;
  });

  const TIPOS_AUSENCIA = [
    { value: 'permiso con goce', label: 'permiso con goce' },
    { value: 'sin goce', label: 'sin goce' },
    { value: 'licencia medica', label: 'licencia medica' },
    { value: 'licencia maternal', label: 'licencia maternal' },
    { value: 'falta injustificada', label: 'falta injustificada' },
    { value: 'accidente', label: 'accidente' },
  ];

  return (
    <div className="space-y-6">
      {/* ── KPI CARDS ── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Card 1 */}
        <div className="relative overflow-hidden rounded-md bg-cuaderno-tinta p-5 text-cuaderno-hoja ">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[13px] text-cuaderno-tinta/80">Total Ausencias (Este Mes)</p>
              <h4 className="text-[28px] mt-2 ">{totalAusenciasMes}</h4>
            </div>
            <div className="p-2 bg-cuaderno-hoja rounded-md">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            </div>
          </div>
          <div className="absolute right-0 bottom-0 translate-x-4 translate-y-4 w-24 h-24 bg-cuaderno-hoja rounded-full blur-xl pointer-events-none" />
        </div>

        {/* Card 2 */}
        <div className="relative overflow-hidden rounded-md bg-cuaderno-tinta p-5 text-cuaderno-hoja ">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[13px] text-cuaderno-margen/80">Licencias Médicas Activas</p>
              <h4 className="text-[28px] mt-2 ">{licenciasMedicasActivas}</h4>
            </div>
            <div className="p-2 bg-cuaderno-hoja rounded-md">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
              </svg>
            </div>
          </div>
          <div className="absolute right-0 bottom-0 translate-x-4 translate-y-4 w-24 h-24 bg-cuaderno-hoja rounded-full blur-xl pointer-events-none" />
        </div>

        {/* Card 3 */}
        <div className="relative overflow-hidden rounded-md bg-cuaderno-tinta p-5 text-cuaderno-hoja ">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[13px] text-cuaderno-roja/80">Permisos Sin Goce Activos</p>
              <h4 className="text-[28px] mt-2 ">{permisosSinGoceActivos}</h4>
            </div>
            <div className="p-2 bg-cuaderno-hoja rounded-md">
              <svg className="w-5 h-5 text-cuaderno-tinta" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
          </div>
          <div className="absolute right-0 bottom-0 translate-x-4 translate-y-4 w-24 h-24 bg-cuaderno-hoja rounded-full blur-xl pointer-events-none" />
        </div>
      </div>

      {/* ── FILTERS AND ACTION BAR ── */}
      <div className="bg-cuaderno-papel/50 border border-cuaderno-renglon rounded-md p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          {/* Search */}
          <div className="relative w-full sm:w-64">
            <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cuaderno-grafito" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z"/>
            </svg>
            <input
              className="w-full pl-9 pr-3 py-2.5 border border-cuaderno-renglon rounded-md text-[14px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja"
              placeholder="Buscar por trabajador o RUT..."
              value={busqueda}
              onChange={e => setBusqueda(e.target.value)}
            />
          </div>

          {/* Type Select */}
          <div className="w-full sm:w-48">
            <select
              className="w-full px-3 py-2.5 border border-cuaderno-renglon rounded-md text-[14px] focus:outline-none focus:border-cuaderno-tinta bg-cuaderno-hoja"
              value={filtroTipo}
              onChange={e => setFiltroTipo(e.target.value)}
            >
              <option value="todos">Todos los Tipos</option>
              {TIPOS_AUSENCIA.map(t => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Action Button */}
        <div>
          <button
            onClick={onAdd}
            className="w-full sm:w-auto px-5 py-2.5 text-cuaderno-tinta text-[14px] rounded-md flex items-center justify-center gap-2 transition-all"
            style={{ background: '#F5F8EF' }}
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            Registrar Ausencia
          </button>
        </div>
      </div>

      {/* ── AUSENCIAS TABLE ── */}
      <div className="bg-cuaderno-hoja border border-cuaderno-renglon rounded-md overflow-hidden ">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[800px]">
            <thead>
              <tr className="shadow-[inset_0_-1.5px_0_rgb(var(--cuaderno-tinta))]">
                {['Trabajador', 'Tipo', 'Fecha Desde', 'Duración', 'Motivo / Licencia', 'Médico', 'Observaciones', 'Acciones'].map(h => (
                  <th key={h} className="px-4 py-3.5 text-left text-[14px] text-cuaderno-grafito ">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cuaderno-renglon">
              {filteredAusencias.map(a => {
                const ini = a.trabajadorNombre ? `${a.trabajadorNombre[0]}`.toUpperCase() : 'T';
                const isLic = a.tipo === 'licencia medica' || a.tipo === 'licencia maternal';
                return (
                  <tr key={a.id} className="hover:bg-cuaderno-papel/50 transition-colors">
                    {/* Trabajador */}
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-md bg-cuaderno-papel text-cuaderno-tinta flex items-center justify-center text-[14px]">
                          {ini}
                        </div>
                        <div>
                          <span className=" text-cuaderno-tinta text-[16px] block">{a.trabajadorNombre}</span>
                          {a._worker?.rut && (
                            <span className="text-[13px] text-cuaderno-grafito block mt-0.5">
                              {a._worker.rut}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Tipo */}
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[13px] ${
                        a.tipo === 'sin goce' ? 'bg-cuaderno-rosa text-cuaderno-roja' :
                        a.tipo === 'permiso con goce' ? 'bg-cuaderno-menta text-cuaderno-verde' :
                        a.tipo?.startsWith('licencia') ? 'bg-cuaderno-durazno text-cuaderno-margen' :
                        'bg-cuaderno-papel text-cuaderno-tinta'
                      }`}>
                        {a.tipo}
                      </span>
                    </td>

                    {/* Fecha Desde */}
                    <td className="px-4 py-3 text-cuaderno-tinta text-[14px]">
                      {a.fechaDesde ? new Date(a.fechaDesde + 'T00:00:00').toLocaleDateString('es-CL') : '—'}
                    </td>

                    {/* Duración */}
                    <td className="px-4 py-3 text-cuaderno-tinta text-[14px]">
                      {a.medioDia ? (
                        <span className=" text-cuaderno-tinta">Medio día</span>
                      ) : (
                        <span className=" text-cuaderno-tinta">{a.dias} {a.dias === 1 ? 'día' : 'días'}</span>
                      )}
                      {a.horaDesde && (
                        <div className="text-[13px] text-cuaderno-grafito mt-0.5">
                          {a.horaDesde} ({a.horas}h {a.minutos}m)
                        </div>
                      )}
                    </td>

                    {/* Motivo / Licencia */}
                    <td className="px-4 py-3 text-[14px]">
                      <div className=" text-cuaderno-tinta">{a.motivo || '—'}</div>
                      {isLic && a.nroLicencia && (
                        <div className="text-[13px] text-cuaderno-grafito mt-0.5">
                          Lic: {a.nroLicencia} {a.esContinuacion && ' (Continuación)'}
                        </div>
                      )}
                    </td>

                    {/* Médico */}
                    <td className="px-4 py-3 text-[14px] text-cuaderno-tinta ">
                      {isLic ? a.nombreMedico || '—' : '—'}
                    </td>

                    {/* Observaciones */}
                    <td className="px-4 py-3 text-[14px] text-cuaderno-grafito max-w-[200px] truncate" title={a.observaciones}>
                      {a.observaciones || '—'}
                    </td>

                    {/* Acciones */}
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => onEdit(a)}
                          className="p-1.5 bg-cuaderno-papel hover:bg-cuaderno-lavanda text-cuaderno-tinta rounded-md transition-colors"
                          title="Editar"
                        >
                          
                        </button>
                        <button
                          onClick={() => onDelete(a)}
                          className="p-1.5 bg-cuaderno-rosa/60 hover:bg-cuaderno-rosa text-cuaderno-roja rounded-md transition-colors"
                          title="Eliminar"
                        >
                          
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}

              {filteredAusencias.length === 0 && (
                <tr>
                  <td colSpan={8} className="text-center py-8 text-[14px] text-cuaderno-grafito bg-cuaderno-papel/30">
                    No se encontraron registros de ausencias.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
