import React, { useState, useEffect } from 'react';
import { Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { db } from '../../lib/firebase';
import { collection, getDocs, query, orderBy } from 'firebase/firestore';
import { useEmpresa } from '../../lib/useEmpresa';
import { fetchTrabajadores } from '../../lib/trabajadores';
import AppShellLayout from '../../components/AppShellLayout';
import { Titulo, FechaHoja } from '../finanzas/cuaderno';
import { DashboardSection, TrabajadoresSection, ContratosSection,
  RemuneracionesSection, FiniquitosSection, PortalTrabajadoresPanel } from './sections.a';
import { AnexosSection, ImpuestosSection,
  OrganizacionSection, ReportesSection, ContabilidadSection,
  PreviredAvanzadoSection, ArchivoPagoSection } from './sections.b';
import AsistenciaSection from './AsistenciaSection';
import AnticiposSection from './AnticiposSection';
import TrabajadorPerfil from './TrabajadorPerfil';
// Estas dos secciones existían pero no tenían ruta: no había forma de llegar a
// ellas desde la app, así que no se podía generar el LRE ni registrar licencias.
import LRESection from './LRESection';
import LicenciasSection from './LicenciasSection';
// Archivo de carga Previred de 105 campos. Reemplaza al "Previred avanzado"
// de Contabilidad, que bajaba un CSV resumen que Previred no acepta.
import PreviredSection from './PreviredSection';

// ── Nav groups (shared with AppShellLayout) ──────────────────────────────────
export const NAV_GROUPS = [
  {
    label: 'Gestión',
    tabs: [
      { id: 'dashboard',    label: 'Dashboard',    icon: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6' },
      { id: 'organizacion', label: 'Organización', icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10' },
      { id: 'trabajadores', label: 'Trabajadores', icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z' },
      { id: 'portal',       label: 'Portal',       icon: 'M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14' },
      { id: 'contratos',    label: 'Contratos',    icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z' },
      { id: 'anexos',       label: 'Anexos',       icon: 'M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13' },
    ],
  },
  {
    label: 'Remuneraciones',
    tabs: [
      { id: 'remuneraciones', label: 'Remuneraciones', icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
      { id: 'anticipos',      label: 'Anticipos',      icon: 'M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z' },
      { id: 'finiquitos',     label: 'Finiquitos',     icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4' },
      { id: 'asistencia',     label: 'Asistencia',     icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z' },
      { id: 'licencias',      label: 'Licencias',      icon: 'M9 12h6m-3-3v6m-7 4h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z' },
    ],
  },
  {
    label: 'Obligaciones',
    tabs: [
      { id: 'previred_avanzado', label: 'Previred',          icon: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z' },
      { id: 'archivo_pago',      label: 'Archivo de Pago',  icon: 'M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4' },
      { id: 'lre',               label: 'Libro Remuneraciones (LRE)', icon: 'M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253' },
      { id: 'impuestos',         label: 'Impuestos',        icon: 'M9 7h6m0 10v-3m-3 3h.01M9 17h.01M9 14h.01M12 14h.01M15 11h.01M12 11h.01M9 11h.01M7 21h10a2 2 0 002-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14a2 2 0 002 2z' },
    ],
  },
  {
    label: 'Análisis',
    tabs: [
      { id: 'reportes',     label: 'Reportes',     icon: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z' },
      { id: 'contabilidad', label: 'Contabilidad', icon: 'M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253' },
    ],
  },
];

// ── Encabezado de cada sección ──────────────────────────────────────────────
// Igual que en Finanzas y Contabilidad: fecha de hoy en la esquina de la hoja
// y el título en letra ligada. Cada sección dibuja debajo sus propios
// controles; el título vive acá para que todas lo tengan igual.
const SUBTITULOS = {
  dashboard:         'Resumen de dotación, nómina y vencimientos',
  organizacion:      'Organigrama, bandas salariales y centros de costo',
  trabajadores:      'Fichas del personal',
  portal:            'Acceso de los trabajadores a sus documentos',
  contratos:         'Contratos de trabajo y sus vencimientos',
  anexos:            'Modificaciones a los contratos',
  remuneraciones:    'Liquidaciones de sueldo del mes',
  anticipos:         'Anticipos de remuneración',
  finiquitos:        'Términos de contrato e indemnizaciones',
  asistencia:        'Días trabajados, ausencias y horas extra',
  licencias:         'Licencias médicas',
  previred_avanzado: 'Archivo de carga de cotizaciones',
  archivo_pago:      'Nómina de pago para el banco',
  lre:               'Libro de Remuneraciones Electrónico para la DT',
  impuestos:         'Impuesto único de segunda categoría',
  reportes:          'Informes de remuneraciones y dotación',
  contabilidad:      'Centralización y asientos de remuneraciones',
};

function EncabezadoSeccion() {
  const location = useLocation();
  const allTabs = NAV_GROUPS.flatMap(g => g.tabs);
  const seg = location.pathname.split('/').filter(Boolean)[1]; // segmento después de "rrhh"
  const tab = allTabs.find(t => t.id === seg);
  return (
    <header>
      <Titulo>{tab?.label || 'Recursos Humanos'}</Titulo>
      {SUBTITULOS[seg] && <p className="m-0 text-[17px] text-cuaderno-grafito">{SUBTITULOS[seg]}</p>}
    </header>
  );
}

// ── Hoja de cada sección normal ──────────────────────────────────────────────
function SectionLayout() {
  return (
    <div className="cuaderno px-4 sm:px-8 pt-5 pb-10 space-y-5">
      <FechaHoja />
      <EncabezadoSeccion />
      <Outlet />
    </div>
  );
}

// ── Portal tab needs to load workers itself ───────────────────────────────────
function PortalRoute() {
  const { empresaId } = useEmpresa();
  const [trabajadores, setTrabajadores] = useState([]);

  useEffect(() => {
    if (!empresaId) return;
    fetchTrabajadores(empresaId)
      .then(setTrabajadores)
      .catch(err => console.error('Error cargando trabajadores del portal:', err));
  }, [empresaId]);

  return <PortalTrabajadoresPanel trabajadores={trabajadores} />;
}

// ── Root RRHH component ───────────────────────────────────────────────────────
export default function RRHH({ user, userRole, onLogout, onBackToSelector, onAdminPanel, onAdminEmpresaPanel }) {
  // Tema cuaderno (el mismo de Finanzas y Contabilidad): el papel también va
  // bajo <html>, para que no asome el fondo gris al desplazar.
  useEffect(() => {
    // rrhh-activo: reglas de index.css que llevan al cuaderno las fichas y
    // tarjetas de color que quedaron del diseño anterior.
    document.documentElement.classList.add('cuaderno-activo', 'rrhh-activo');
    return () => document.documentElement.classList.remove('cuaderno-activo', 'rrhh-activo');
  }, []);

  return (
    <Routes>
      {/* La marca, la empresa activa y el menú de usuario viven en la barra
          lateral, no en un header propio: así RRHH recupera la franja superior
          y queda igual que Finanzas. */}
      <Route element={
        <AppShellLayout
          navGroups={NAV_GROUPS}
          basePath="/rrhh"
          variante="cuaderno"
          marca={{ titulo: 'Fleet', resalte: 'Core', subtitulo: 'Recursos Humanos', logoSrc: '/logo-fleetcore-f.png' }}
          user={user} userRole={userRole} onLogout={onLogout}
          onBackToSelector={onBackToSelector}
          onAdminPanel={onAdminPanel} onAdminEmpresaPanel={onAdminEmpresaPanel}
        />
      }>

        {/* Redirect root to dashboard */}
        <Route index element={<Navigate to="dashboard" replace />} />

        {/* Todas las secciones comparten la hoja con fecha y título */}
        <Route element={<SectionLayout />}>
          <Route path="dashboard"         element={<DashboardSection />} />
          <Route path="organizacion"      element={<OrganizacionSection />} />
          <Route path="trabajadores"      element={<TrabajadoresSection />} />
          <Route path="portal"            element={<PortalRoute />} />
          <Route path="contratos"         element={<ContratosSection />} />
          <Route path="anexos"            element={<AnexosSection />} />
          <Route path="remuneraciones"    element={<RemuneracionesSection />} />
          <Route path="anticipos"         element={<AnticiposSection />} />
          <Route path="finiquitos"        element={<FiniquitosSection />} />
          <Route path="asistencia"        element={<AsistenciaSection />} />
          <Route path="licencias"         element={<LicenciasSection />} />
          <Route path="lre"               element={<LRESection />} />
          <Route path="previred_avanzado" element={<PreviredSection />} />
          <Route path="archivo_pago"      element={<ArchivoPagoSection />} />
          <Route path="impuestos"         element={<ImpuestosSection />} />
          <Route path="reportes"          element={<ReportesSection />} />
          <Route path="contabilidad"      element={<ContabilidadSection />} />
        </Route>

        {/* La ficha del trabajador trae su propio encabezado */}
        <Route path="trabajadores/:id" element={<div className="cuaderno"><TrabajadorPerfil /></div>} />

        <Route path="*" element={<Navigate to="dashboard" replace />} />
      </Route>
    </Routes>
  );
}
