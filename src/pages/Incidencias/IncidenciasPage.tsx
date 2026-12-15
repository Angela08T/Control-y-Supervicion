import { serviceAssignment } from '../../utils/serviceAssignment'
import { useLocation } from 'react-router-dom'
import React, { useEffect, useRef, useState } from 'react'
import IncidenciasTable from '../../components/IncidenciasTable'
import ModalIncidencia from '../../components/ModalIncidencia'
import ModalPDFInforme from '../../components/ModalPDFInforme'
import ModalInformeAprobado from '../../components/ModalInformeAprobado'
import ModalPDFInasistencias from '../../components/ModalPDFInasistencias'
import AlertModal, { type AlertModalType } from '../../components/AlertModal'
import ConfirmModal, { type ConfirmModalType } from '../../components/ConfirmModal'
import Button from '@/components/UI/Button'
import SearchInput from '@/components/UI/SearchInput'
import Pagination from '@/components/UI/Pagination'
import { PAGE_SIZE } from '@/hooks/usePagedList'
import Badge from '@/components/UI/Badge'
import Modal from '@/components/UI/Modal'
import { Field, Textarea } from '@/components/UI/Field'
import Dropdown from '@/components/UI/Dropdown'
import { EmptyState, LoadingState } from '@/components/UI/EmptyState'
import { loadIncidencias, saveIncidencias } from '../../utils/storage'
import { createReport, mapFormDataToAPI, getReports, getReportById, deleteReport, searchReport, sendToValidator, validateReport, exportReportsExcel } from '../../api/report'
import { getSubgerencias } from '../../api/offender'
import useSubjects from '../../hooks/Subject/useSubjects'
import useLacks from '../../hooks/Lack/useLacks'
import useJurisdictions from '../../hooks/Jurisdiction/useJurisdictions'
import { getModulePermissions } from '../../utils/permissions'
import { useAppSelector } from '../../store/hooks'
import { FiAlertTriangle, FiClock, FiDownload, FiFileText, FiFilter, FiLayers, FiMapPin, FiMoon, FiPlus, FiSend, FiSun, FiSunset, FiX } from 'react-icons/fi'
import { initSocket, onReportStatusChanged, onReportStatusValidate } from '../../services/websocket'
import type {
  ISODateString,
  ID,
  Incidencia,
  IncidenciaForm,
  IncidenciaStatus,
  Lead,
  NamedRef,
  PaginationMeta,
  Process,
  Report,
  ReportFilters,
  Shift,
  StoredIncidencia,
  TablePagination,
} from '@/types'
import { cardClass, cn, fitPage } from '../../utils/classes'

/** Forma mínima de un error (axios / NestJS) que lee esta página. */
interface ApiErrorLike {
  response?: { data?: { message?: string | string[] } };
  message?: string;
}

/** Cuerpo de respuesta de acciones (ApiResponse o ApiMessageResponse): solo se leen `message`. */
interface ActionResponse {
  message?: string | null;
  data?: { message?: string | null } | null;
}

/** Estado de los filtros. Los valores de los <select> llegan como string. */
interface IncidenciasFilters {
  turno: string;
  search: string;
  lackId: string;
  subjectId: string;
  jurisdictionId: string;
  subgerencia: string;
  showDeleted: 'all' | 'active' | 'deleted';
  process: string;
}

interface AlertModalState {
  isOpen: boolean;
  title: string;
  message: string;
  type: AlertModalType;
}

interface ConfirmModalState {
  isOpen: boolean;
  title: string;
  message: string;
  type: ConfirmModalType;
  confirmText?: string;
  onConfirm: (() => void) | null;
}

/** Reporte de búsqueda: el lack puede traer fechas de auditoría. */
interface SearchReportRecord extends Report {
  lack: NamedRef & { created_at?: ISODateString; updated_at?: ISODateString };
}

/** Opciones del control de estado (mismos valores que los antiguos <option> de filters.process) */
const STATUS_OPTIONS: { value: string; label: string; dot?: string }[] = [
  { value: '', label: 'Todos' },
  { value: 'null', label: 'Borrador', dot: '#94a3b8' },
  { value: 'PENDING', label: 'Pendiente', dot: 'var(--c-amber)' },
  { value: 'APPROVED', label: 'Aprobado', dot: 'var(--c-lime)' },
  { value: 'CORRECTION', label: 'Por corregir', dot: 'var(--c-amber)' },
  { value: 'REJECTED', label: 'Rechazado', dot: 'var(--c-red)' },
]

/** Clase de los selects de filtros avanzados (`!w-auto` porque el kit Select fuerza w-full) */
const SENT_STATUS_OPTIONS = STATUS_OPTIONS.filter(option => option.value !== 'null')
/** Ancho de cada filtro avanzado */
const advancedSelect = 'w-[210px] max-sm:w-full'

/** Convierte incidencias de la API al formato legado de localStorage (utils/storage.ts). */
function toStoredList(list: Incidencia[]): StoredIncidencia[] {
  return list as unknown as StoredIncidencia[];
}

/** Convierte el formato legado de localStorage a incidencias (campos faltantes se heredan tal cual). */
function fromStoredList(list: StoredIncidencia[]): Incidencia[] {
  return list as unknown as Incidencia[];
}

/** Mensaje de error para AlertModal: `response.data.message` (puede ser lista), luego `message`, luego fallback. */
function errorMessageOf(error: unknown, fallback: string): string {
  const err = error as ApiErrorLike;
  return (err.response?.data?.message as string | undefined) || err.message || fallback;
}

export default function IncidenciasPage() {
  const { role: userRole, roleKey, id: currentUserId } = useAppSelector((state) => state.auth)
  const permissions = getModulePermissions(userRole, 'incidencias')
  const statusOptions = userRole === 'validator' ? SENT_STATUS_OPTIONS : STATUS_OPTIONS

  /** Valores iniciales de los filtros; "Limpiar filtros" vuelve a ellos */
  const defaultFilters: IncidenciasFilters = {
    turno: '', // Ahora usa letras: M=Mañana, T=Tarde, N=Noche, ''=Todos
    search: '',
    lackId: '', // Filtro por ID de falta
    subjectId: '', // Filtro por ID de asunto
    jurisdictionId: '', // Filtro por ID de jurisdicción
    subgerencia: '', // Filtro por subgerencia
    showDeleted: permissions.canDelete ? 'all' : 'active', // 'all' = todos, 'active' = solo activos, 'deleted' = solo eliminados
    process: '' // '' = todos, 'PENDING', 'APPROVED', 'REJECTED', null=draft
  }

  const [incidencias, setIncidencias] = useState<Incidencia[]>([])
  const [showModal, setShowModal] = useState(false)
  const [readOnlyPreview, setReadOnlyPreview] = useState(false)
  const [approvedReportId, setApprovedReportId] = useState<ID | null>(null)
  const [showPDFModal, setShowPDFModal] = useState(false)
  const [editItem, setEditItem] = useState<Incidencia | null>(null)
  const location = useLocation()
  const [filters, setFilters] = useState<IncidenciasFilters>(() =>
    location.state?.openPendingInbox ? { ...defaultFilters, process: 'PENDING' } : defaultFilters)
  const [showAdvanced, setShowAdvanced] = useState(false) // Panel de filtros avanzados (asunto, falta, jurisdicción, subgerencia, turno)
  const [subgerencias, setSubgerencias] = useState<string[]>([])
  const [currentPage, setCurrentPage] = useState(1)
  const itemsPerPage = PAGE_SIZE
  const [pagination, setPagination] = useState<TablePagination>({
    currentPage: 1,
    totalPages: 1,
    perPage: PAGE_SIZE,
    total: 0,
    from: 0,
    to: 0
  })
  const lastLoadedQuery = useRef('')
  const fetchingList = useRef(false)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [refreshTrigger, setRefreshTrigger] = useState(0) // Trigger para forzar recarga
  const [searchResult, setSearchResult] = useState<Incidencia[] | null>(null) // Resultado de búsqueda por ID
  const [isSearching, setIsSearching] = useState(false) // Indica si está buscando
  const [searchPagination, setSearchPagination] = useState<TablePagination | null>(null) // Paginación de búsqueda
  const [isSearchMode, setIsSearchMode] = useState(false) // Indica si está en modo búsqueda

  // Estados para modales personalizados
  const [alertModal, setAlertModal] = useState<AlertModalState>({ isOpen: false, title: '', message: '', type: 'success' })
  const [sendId, setSendId] = useState<ID | null>(null)
  const [department, setDepartment] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [correction, setCorrection] = useState(false)
  const [fixedDepartment, setFixedDepartment] = useState(false)
  const [rejectId, setRejectId] = useState<ID | null>(null)
  const [reason, setReason] = useState('')
  const [rejectError, setRejectError] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const [confirmModal, setConfirmModal] = useState<ConfirmModalState>({ isOpen: false, title: '', message: '', type: 'warning', onConfirm: null })

  const { subjects, loading: subjectsLoading } = useSubjects()
  const { lacks, loading: lacksLoading } = useLacks()
  const { jurisdictions, loading: jurisdictionsLoading } = useJurisdictions()

  useEffect(() => {
    getSubgerencias().then(data => {
      const lista: string[] = Array.isArray(data) ? data : []
      const seen = new Map<string, string>()
      lista.forEach(s => {
        const key = s.trim().toUpperCase()
        if (key && !seen.has(key)) seen.set(key, s.trim())
      })
      setSubgerencias([...seen.values()].sort())
    }).catch(() => {})
  }, [])

  useEffect(() => {
    const refresh = () => setRefreshTrigger(value => value + 1)
    const socket = initSocket()
    socket?.on('connect', refresh)
    const offSent = onReportStatusChanged(refresh)
    const offValidated = onReportStatusValidate(refresh)
    // IIS puede servir la API aunque el canal de notificaciones esté desconectado.
    const fallback = userRole === 'validator' ? window.setInterval(() => {
      if (!document.hidden && !socket?.connected && !fetchingList.current) refresh()
    }, 8000) : undefined
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(fallback)
      offSent()
      offValidated()
      socket?.off('connect', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [userRole])

  // Cargar incidencias desde la API con paginación y filtros
  useEffect(() => {
    let active = true
    async function fetchIncidencias() {
      const query = JSON.stringify([userRole, currentPage, itemsPerPage, filters.lackId, filters.subjectId,
        filters.jurisdictionId, filters.turno, filters.process, filters.subgerencia])
      const background = lastLoadedQuery.current === query
      fetchingList.current = true
      setLoading(!background)
      try {
        // Construir objeto de filtros solo con valores no vacíos
        const apiFilters: ReportFilters = {}
        if (filters.lackId) apiFilters.lackId = filters.lackId
        if (filters.subjectId) apiFilters.subjectId = filters.subjectId
        if (filters.jurisdictionId) apiFilters.jurisdictionId = filters.jurisdictionId
        if (filters.turno) apiFilters.shift = filters.turno as Shift
        if (filters.process) apiFilters.process = filters.process as Process
        if (filters.subgerencia) apiFilters.subgerencia = filters.subgerencia

        console.log('🔍 Filtros enviados al backend:', apiFilters)

        const result = await getReports(currentPage, itemsPerPage, apiFilters)
        if (!active) return
        lastLoadedQuery.current = query
        setIncidencias(result.data)
        setPagination(result.pagination)
        saveIncidencias(toStoredList(result.data)) // opcional: respaldo local
      } catch (error) {
        if (active && !background) setIncidencias(userRole === 'validator' ? [] : fromStoredList(loadIncidencias()))
      } finally {
        if (active) { fetchingList.current = false; setLoading(false) }
      }
    }

    fetchIncidencias()
    return () => { active = false }
  }, [userRole, currentPage, itemsPerPage, refreshTrigger, filters.lackId, filters.subjectId, filters.jurisdictionId, filters.turno, filters.process, filters.subgerencia])

  // Cantidad por estado para los chips de la barra (respeta los demas filtros)
  const [conteos, setConteos] = useState<Record<string, number | null>>({})
  useEffect(() => {
    let vigente = true
    const base: ReportFilters = {}
    if (filters.lackId) base.lackId = filters.lackId
    if (filters.subjectId) base.subjectId = filters.subjectId
    if (filters.jurisdictionId) base.jurisdictionId = filters.jurisdictionId
    if (filters.turno) base.shift = filters.turno as Shift
    if (filters.subgerencia) base.subgerencia = filters.subgerencia
    Promise.all(
      statusOptions.map(async ({ value }) => {
        try {
          const r = await getReports(1, 1, value ? { ...base, process: value as Process } : base)
          return [value, r.pagination.total] as const
        } catch {
          return [value, null] as const
        }
      })
    ).then(pares => {
      if (vigente) setConteos(Object.fromEntries(pares))
    })
    return () => {
      vigente = false
    }
  }, [statusOptions, refreshTrigger, filters.lackId, filters.subjectId, filters.jurisdictionId, filters.turno, filters.subgerencia])

  // Mantener sincronizado localStorage si cambian las incidencias
  useEffect(() => {
    saveIncidencias(toStoredList(incidencias))
  }, [incidencias])

  // Crear o editar incidencia
  async function handleCreate(data: IncidenciaForm, allLeads: Lead[] = []): Promise<void> {
    if (editItem) {
      setIncidencias(prev =>
        prev.map(i =>
          i.id === editItem.id ? ({ ...i, ...data, updatedAt: new Date().toISOString() } as Incidencia) : i
        )
      )
      setEditItem(null)
      setShowModal(false)
    } else {
      try {
        const apiData = mapFormDataToAPI(data, allLeads)
        const response = await createReport(apiData)

        setShowModal(false)
        setAlertModal({
          isOpen: true,
          title: '¡Éxito!',
          message: 'Incidencia creada exitosamente',
          type: 'success'
        })

        // Recargar la primera página para ver la nueva incidencia
        setCurrentPage(1)

        // Forzar recarga de datos
        setRefreshTrigger(prev => prev + 1)
      } catch (error) {
        const err = error as ApiErrorLike

        // Mostrar error más detallado
        let errorMessage = 'Error al crear la incidencia';

        if (err.response?.data?.message) {
          // Si el mensaje es un array, convertirlo a string
          if (Array.isArray(err.response.data.message)) {
            errorMessage = 'Errores de validación:\n' + err.response.data.message.join('\n');
          } else {
            errorMessage = err.response.data.message;
          }
        } else if (err.message) {
          errorMessage = err.message;
        }

        setAlertModal({
          isOpen: true,
          title: 'Error',
          message: errorMessage,
          type: 'error'
        })
      }
    }
  }

  async function handleDelete(id: ID, status: IncidenciaStatus): Promise<void> {
    // Función para ejecutar la eliminación
    const executeDelete = async () => {
      try {
        const response: ActionResponse = await deleteReport(id)

        setAlertModal({
          isOpen: true,
          title: '¡Éxito!',
          message: response.data?.message || response.message || 'Incidencia deshabilitada exitosamente',
          type: 'success'
        })

        // Recargar datos desde la API
        setRefreshTrigger(prev => prev + 1)
      } catch (error) {
        const err = error as ApiErrorLike

        let errorMessage = 'Error al deshabilitar la incidencia'

        if (err.response?.data?.message) {
          errorMessage = Array.isArray(err.response.data.message)
            ? err.response.data.message.join('\n')
            : err.response.data.message
        } else if (err.message) {
          errorMessage = err.message
        }

        setAlertModal({
          isOpen: true,
          title: 'Error',
          message: errorMessage,
          type: 'error'
        })
      }
    }

    // Advertencia especial para registros aprobados
    if (status === 'approved') {
      setConfirmModal({
        isOpen: true,
        title: 'Advertencia: informe aprobado',
        message: 'Este informe está aprobado y tiene un código oficial asignado.\n\nAl eliminarlo:\n• El código quedará "consumido" y no se reutilizará\n• El informe puede ser restaurado más tarde si es necesario\n• Se recomienda consultar con un supervisor antes de proceder\n\n¿Está completamente seguro de que desea deshabilitar este informe aprobado?',
        type: 'danger',
        onConfirm: () => {
          setConfirmModal({ ...confirmModal, isOpen: false })
          // Segunda confirmación para informes aprobados
          setConfirmModal({
            isOpen: true,
            title: 'Confirmación final',
            message: 'Esta es su última oportunidad para cancelar.\n\n¿Realmente desea deshabilitar este informe aprobado?',
            type: 'danger',
            confirmText: 'Sí, deshabilitar',
            onConfirm: () => {
              setConfirmModal({ ...confirmModal, isOpen: false })
              executeDelete()
            }
          })
        }
      })
    } else {
      // Confirmación normal para otros estados
      setConfirmModal({
        isOpen: true,
        title: 'Confirmar acción',
        message: '¿Estás seguro de deshabilitar esta incidencia?\n\nPodrá ser restaurada más tarde.',
        type: 'warning',
        confirmText: 'Sí, deshabilitar',
        onConfirm: () => {
          setConfirmModal({ ...confirmModal, isOpen: false })
          executeDelete()
        }
      })
    }
  }

  function handleSendToValidator(reportId: ID) {
    const item = filteredData.find(row => row.id === reportId)
    const original = item?.status === 'correction' ? item.destination_department : null
    setFixedDepartment(!!original)
    setDepartment(original || '')
    setSendError('')
    setSendId(reportId)
  }

  async function confirmSend() {
    if (!sendId || !department || sending) return
    setSending(true)
    try {
      await sendToValidator(sendId, department)
      setSearchResult(null)
      setSendId(null)
      setRefreshTrigger(prev => prev + 1)
      setAlertModal({ isOpen: true, title: 'Informe enviado', message: 'La subgerencia seleccionada ya puede revisar el informe.', type: 'success' })
    } catch (error) {
      setSendError(errorMessageOf(error, 'Error al enviar el informe'))
    } finally {
      setSending(false)
    }
  }

  async function handleApprove(reportId: ID): Promise<void> {
    setConfirmModal({
      isOpen: true,
      title: 'Aprobar incidencia',
      message: '¿Aprobar esta incidencia?\n\nSe generará automáticamente un código oficial para el informe.',
      type: 'info',
      confirmText: 'Sí, aprobar',
      onConfirm: async () => {
        setConfirmModal({ ...confirmModal, isOpen: false })
        try {
          await validateReport(reportId, true)
          setReadOnlyPreview(false)
          setApprovedReportId(reportId)
          setRefreshTrigger(prev => prev + 1)
        } catch (error) {
          setAlertModal({
            isOpen: true,
            title: 'Error',
            message: errorMessageOf(error, 'Error al aprobar incidencia'),
            type: 'error'
          })
        }
      }
    })
  }

  function handleReject(reportId: ID, forCorrection = false) {
    setCorrection(forCorrection)
    setReason('')
    setRejectError('')
    setRejectId(reportId)
  }

  async function confirmRejection() {
    if (!rejectId || rejecting || !reason.trim()) return
    setRejecting(true)
    try {
      await validateReport(rejectId, false, reason.trim(), correction)
      setSearchResult(null)
      setRejectId(null)
      setRefreshTrigger(prev => prev + 1)
      setAlertModal({ isOpen: true, title: correction ? 'Informe devuelto para corregir' : 'Incidencia rechazada', message: 'La observación quedó guardada en el informe.', type: 'info' })
    } catch (error) {
      setRejectError(errorMessageOf(error, 'No se pudo guardar la decisión'))
    } finally {
      setRejecting(false)
    }
  }

  function handleEdit(item: Incidencia) {
    const canCorrect = item.reporter_id === currentUserId || permissions.canEdit || permissions.canSend
    if (item.status === 'approved' || roleKey === 'VIEWER' || (item.status === 'correction' && !canCorrect)) {
      setReadOnlyPreview(item.status !== 'approved')
      setApprovedReportId(item.id)
      return
    }
    setEditItem(item)
    setShowPDFModal(true)
  }

  function getInasistenciasPorDNI(dni: string): Incidencia[] {
    return incidencias.filter(inc => inc.dni === dni && inc.falta && inc.falta.startsWith('Inasistencia'))
  }

  // Funciones de paginación
  function handlePageChange(newPage: number) {
    // Usar searchPagination si está en modo búsqueda, sino usar pagination normal
    const paginationToUse = isSearchMode && searchPagination ? searchPagination : pagination

    if (newPage >= 1 && newPage <= paginationToUse.totalPages) {
      setCurrentPage(newPage)
      window.scrollTo({ top: 0, behavior: 'smooth' }) // Scroll to top al cambiar página
    }
  }

  // Verificar si el término de búsqueda es un UUID
  const isUUID = (str: string): boolean => {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    return uuidRegex.test(str)
  }

  // Buscar incidencia por ID o por otros campos cuando el usuario escribe
  useEffect(() => {
    const searchTerm = filters.search.trim()

    // Si no hay término de búsqueda, limpiar resultados y salir del modo búsqueda
    if (!searchTerm) {
      setSearchResult(null)
      setSearchPagination(null)
      // Solo resetear página si estábamos en modo búsqueda
      if (isSearchMode) {
        setCurrentPage(1)
      }
      setIsSearchMode(false)
      return
    }

    // Activar modo búsqueda (y resetear a página 1 solo si acabamos de entrar al modo búsqueda)
    if (!isSearchMode) {
      setCurrentPage(1)
    }
    setIsSearchMode(true)

    // Si es un UUID, buscar por ID
    if (isUUID(searchTerm)) {
      const searchById = async () => {
        setIsSearching(true)
        try {
          const result = await getReportById(searchTerm)

          if (result.found && result.data.length > 0) {
            setSearchResult(result.data)
            setSearchPagination(null) // Búsqueda por ID no tiene paginación
          } else {
            setSearchResult([])
            setSearchPagination(null)
          }
        } catch (error) {
          setSearchResult(null)
          setSearchPagination(null)
        } finally {
          setIsSearching(false)
        }
      }

      searchById()
    } else {
      // Si NO es UUID, buscar por DNI, nombre, etc. en toda la base de datos
      const searchByFields = async () => {
        setIsSearching(true)
        try {
          // Construir la URL con paginación
          const response = await searchReport(searchTerm, currentPage, itemsPerPage)

          // La API devuelve los datos en response.data?.data?.data
          const results = (response?.data?.data || []) as SearchReportRecord[]
          const paginationData: Partial<PaginationMeta> = response?.data || {}

          if (results.length > 0) {
            // Transformar los resultados al formato esperado
            const transformed = results.map(r => {
              // Mismo criterio de inasistencias que el listado normal (api/report.ts)
              const isAbsenceReport = r.absences && r.absences.length > 0
              const absenceData = isAbsenceReport ? r.absences[0] : null

              return {
                id: r.id,
                dni: r.reported_dni ?? r.offender?.dni ?? '',
                asunto: r.subject?.name || '',
                falta: r.lack?.name || '',
                tipoInasistencia: r.subject?.name === 'Inasistencia' ? r.lack?.name : null,
                medio: r.bodycam ? 'Bodycam' : 'Otro',
                fechaIncidente: new Date(r.date).toLocaleDateString('es-PE'),
                horaIncidente: new Date(r.date).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }),
                turno: r.offender?.shift || '',
                cargo: r.reported_job ?? r.offender?.job ?? '',
                regLab: r.reported_regime ?? r.offender?.regime ?? '',
                subgerencia: r.offender?.subgerencia || '',
                jurisdiccion: r.jurisdiction?.name || r.offender?.subgerencia || '',
                bodycamNumber: r.bodycam?.name || '',
                bodycamAsignadaA: r.bodycam_user || '',
                encargadoBodycam: r.bodycam_supervisor || (r.user ? `${r.user.name} ${r.user.lastname}` : ''),
                registradoPor: r.user ? `${r.user.name} ${r.user.lastname}`.trim() : '',
                dirigidoA: r.header?.to?.job || '',
                destinatario: r.header?.to?.name || '',
                copias: r.header?.cc || [],
                media: r.media?.length ? r.media : r.bodycam ? [r.bodycam] : [],
                ...serviceAssignment(r),
                nombreCompleto: r.offender ? `${r.reported_name ?? r.offender.name} ${r.reported_lastname ?? r.offender.lastname}` : '',
                destination_department: r.destination_department,
                rejection_reason: r.rejection_reason,
                correction_saved: r.correction_saved,
                review_history: r.review_history,
                reporter_id: r.user?.id,
                createdBy: r.user ? `${r.user.name} ${r.user.lastname}`.trim() : undefined,
                status: r.process ? r.process.toLowerCase() : 'draft', // process: PENDING/APPROVED/REJECTED
                evidences: r.evidences || [],
                // Datos específicos de reportes de inasistencias
                isAbsenceReport: isAbsenceReport,
                absences: r.absences || [],
                absenceStart: absenceData?.start || null,
                absenceEnd: absenceData?.end || null,
                absenceMode: absenceData?.mode || null, // JUSTIFIED o UNJUSTIFIED
                createdAt: r.created_at,
                updatedAt: r.updated_at
              }
            }) as Incidencia[]

            setSearchResult(transformed)

            // Guardar paginación de búsqueda
            const currentPageNum = paginationData.currentPage || currentPage
            const totalNum = paginationData.totalCount || transformed.length
            const perPageNum = itemsPerPage
            const totalPagesNum = paginationData.totalPages || Math.ceil(totalNum / perPageNum)
            const from = totalNum === 0 ? 0 : ((currentPageNum - 1) * perPageNum) + 1
            const to = Math.min(currentPageNum * perPageNum, totalNum)

            setSearchPagination({
              currentPage: currentPageNum,
              totalPages: totalPagesNum,
              perPage: perPageNum,
              total: totalNum,
              from: from,
              to: to
            })
          } else {
            setSearchResult([])
            setSearchPagination(null)
          }
        } catch (error) {
          setSearchResult(null)
          setSearchPagination(null)
        } finally {
          setIsSearching(false)
        }
      }

      searchByFields()
    }
  }, [filters.search, currentPage, itemsPerPage, refreshTrigger])

  async function handleExportExcel() {
    setExporting(true)
    try {
      // Los filtros de tabla (turno/process) son strings de los <select>; la API los espera como ReportFilters
      await exportReportsExcel(filters as unknown as ReportFilters)
    } catch (error) {
      setAlertModal({
        isOpen: true,
        title: 'Error',
        message: 'No se pudo exportar el Excel. Intente nuevamente.',
        type: 'error'
      })
    } finally {
      setExporting(false)
    }
  }

  // Todos los filtros se manejan en el backend, incluyendo turno y process
  // Filtrar por estado (activos/eliminados) en el frontend
  const applyFrontendFilters = (data: Incidencia[]): Incidencia[] => {
    let result = data

    // Filtrar por activos/eliminados
    if (filters.showDeleted === 'active') {
      result = result.filter(item => !item.deletedAt)
    } else if (filters.showDeleted === 'deleted') {
      result = result.filter(item => item.deletedAt)
    }

    return result
  }

  const filteredData = searchResult !== null
    ? applyFrontendFilters(searchResult) // Si hay resultado de búsqueda, aplicar filtros
    : applyFrontendFilters(incidencias) // Aplicar filtros a incidencias

  // Filtros avanzados activos (para el contador de "Más filtros")
  const advancedCount = [filters.subjectId, filters.lackId, filters.jurisdictionId, filters.subgerencia, filters.turno].filter(Boolean).length

  // Hay algún filtro distinto de su valor inicial (búsqueda, estado o avanzados)
  const hasActiveFilters = (Object.keys(defaultFilters) as (keyof IncidenciasFilters)[]).some(key => filters[key] !== defaultFilters[key])

  // Paginación que se muestra: la de búsqueda si está en modo búsqueda, sino la normal
  const paginationData = isSearchMode && searchPagination ? searchPagination : pagination

  function handleClearFilters() {
    setFilters(defaultFilters)
    setCurrentPage(1)
  }

  return (
    // La página ocupa justo el alto disponible (h-full): solo la tabla desplaza, la paginación queda a la vista.
    // En pantallas muy bajas el mínimo evita aplastar la tabla y es el <main> el que desplaza.
    <div className={fitPage}>
      {/* Encabezado como el de Inicio: titulo grande a la izquierda y acciones a la derecha */}
      <header className="mb-4 flex shrink-0 flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <p className="m-0 text-xs font-bold tracking-[0.14em] text-primary/70 uppercase dark:text-accent-light">Operación · Informes</p>
          <h2 className="m-0 mt-0.5 text-[30px] leading-tight font-bold tracking-[-0.02em] text-ink dark:text-content">Incidencias</h2>
          <p className="m-0 mt-1 text-sm text-content-2">
            Registra, envía y valida los informes del personal ·{' '}
            <strong className="font-semibold text-ink dark:text-content">{pagination.total}</strong> registros
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            icon={<FiDownload />}
            onClick={handleExportExcel}
            loading={exporting}
            title="Exportar lista a Excel con los filtros actuales"
          >
            Exportar a Excel
          </Button>
          {permissions.canCreate && (
            <Button icon={<FiPlus />} onClick={() => { setEditItem(null); setShowModal(true) }}>
              Nueva incidencia
            </Button>
          )}
        </div>
      </header>

      {/* Barra: busqueda, estados con su cantidad y mas filtros */}
      <div className="mb-4 flex shrink-0 flex-col gap-3 rounded-2xl border border-[#d3dceb] bg-surface p-3 shadow-[0_1px_2px_rgba(12,26,75,0.06),0_12px_28px_-14px_rgba(12,26,75,0.28)] dark:border-line">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-[240px] flex-1">
            <SearchInput
              value={filters.search}
              onChange={v => setFilters(f => ({ ...f, search: v }))}
              placeholder="Buscar por DNI, nombre o código"
              loading={isSearching}
            />
          </div>

          <div role="tablist" aria-label="Filtrar por estado" className="flex flex-wrap items-center gap-1.5">
            {statusOptions.map(option => {
              const active = filters.process === option.value
              const n = conteos[option.value]
              return (
                <button
                  key={option.value || 'todos'}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setFilters(f => ({ ...f, process: option.value }))
                    setCurrentPage(1)
                  }}
                  className={cn(
                    'inline-flex h-9 cursor-pointer items-center gap-2 rounded-xl border px-3 text-[13.5px] font-semibold transition-colors duration-150',
                    active
                      ? 'border-primary bg-primary text-white shadow-[0_6px_14px_-8px_rgba(30,58,138,0.9)]'
                      : 'border-line bg-surface text-content hover:border-line-strong hover:bg-subtle'
                  )}
                >
                  {option.dot && <span aria-hidden className="size-2 rounded-full" style={{ background: option.dot }} />}
                  {option.label}
                  {typeof n === 'number' && (
                    <span
                      className={cn(
                        'min-w-6 rounded-md px-1.5 py-px text-center text-xs font-bold tabular-nums',
                        active ? 'bg-white/20 text-white' : 'bg-subtle text-content-2'
                      )}
                    >
                      {n}
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          <Button
            variant="secondary"
            icon={<FiFilter />}
            onClick={() => setShowAdvanced(v => !v)}
            aria-expanded={showAdvanced}
            aria-controls={showAdvanced ? 'incidencias-filtros-avanzados' : undefined}
          >
            Más filtros
            {advancedCount > 0 && <Badge tone="info" dot={false}>{advancedCount}</Badge>}
          </Button>

          {hasActiveFilters && (
            <Button variant="ghost" icon={<FiX />} onClick={handleClearFilters}>
              Limpiar
            </Button>
          )}
        </div>

        {showAdvanced && (
          <div id="incidencias-filtros-avanzados" className="flex w-full flex-wrap items-center gap-2 border-t border-line pt-3">
            {/* Filtro por Asunto */}
            <div className={advancedSelect}>
              <Dropdown
                aria-label="Asunto"
                icon={<FiFileText />}
                loading={subjectsLoading}
                placeholder={subjectsLoading ? 'Cargando asuntos…' : 'Todos los asuntos'}
                value={filters.subjectId}
                onChange={selectedSubjectId => {
                  setFilters(f => ({ ...f, subjectId: selectedSubjectId, lackId: '' })) // Limpiar falta al cambiar asunto
                  setCurrentPage(1)
                }}
                options={[
                  { value: '', label: 'Todos los asuntos' },
                  ...(subjects || []).filter(subject => !subject.deleted_at).map(subject => ({ value: subject.id, label: subject.name })),
                ]}
              />
            </div>

            {/* Filtro por Falta: las del asunto elegido o todas */}
            <div className={advancedSelect}>
              <Dropdown
                aria-label="Falta"
                icon={<FiAlertTriangle />}
                loading={subjectsLoading}
                placeholder={subjectsLoading ? 'Cargando faltas…' : 'Todas las faltas'}
                value={filters.lackId || ''}
                onChange={selectedLackId => {
                  setFilters(f => ({ ...f, lackId: selectedLackId }))
                  setCurrentPage(1)
                }}
                options={[
                  { value: '', label: 'Todas las faltas' },
                  ...(filters.subjectId
                    ? subjects.find(s => s.id === filters.subjectId)?.lacks || []
                    : subjects.filter(subject => !subject.deleted_at).flatMap(subject => subject.lacks || [])
                  )
                    .filter(lack => !lack.deleted_at)
                    .map(lack => ({ value: lack.id, label: lack.name })),
                ]}
              />
            </div>

            {/* Filtro por Jurisdicción - Envía ID al backend */}
            <div className={advancedSelect}>
              <Dropdown
                aria-label="Jurisdicción"
                icon={<FiMapPin />}
                loading={jurisdictionsLoading}
                placeholder={jurisdictionsLoading ? 'Cargando jurisdicciones…' : 'Todas las jurisdicciones'}
                value={filters.jurisdictionId}
                onChange={value => {
                  setFilters(f => ({ ...f, jurisdictionId: value }))
                  setCurrentPage(1)
                }}
                options={[
                  { value: '', label: 'Todas las jurisdicciones' },
                  ...jurisdictions.filter(j => !j.deleted_at).map(j => ({ value: j.id, label: j.name })),
                ]}
              />
            </div>

            {/* Filtro por Subgerencia */}
            <div className={advancedSelect}>
              <Dropdown
                aria-label="Subgerencia"
                icon={<FiLayers />}
                placeholder="Todas las subgerencias"
                value={filters.subgerencia}
                onChange={value => {
                  setFilters(f => ({ ...f, subgerencia: value }))
                  setCurrentPage(1)
                }}
                options={[{ value: '', label: 'Todas las subgerencias' }, ...subgerencias.map(s => ({ value: s, label: s }))]}
              />
            </div>

            {/* Filtro por Turno */}
            <div className={advancedSelect}>
              <Dropdown
                aria-label="Turno"
                icon={<FiClock />}
                placeholder="Todos los turnos"
                value={filters.turno}
                onChange={value => setFilters(f => ({ ...f, turno: value }))}
                options={[
                  { value: '', label: 'Todos los turnos' },
                  { value: 'M', label: 'Mañana', icon: <FiSun /> },
                  { value: 'T', label: 'Tarde', icon: <FiSunset /> },
                  { value: 'N', label: 'Noche', icon: <FiMoon /> },
                ]}
              />
            </div>
          </div>
        )}
      </div>

      {/* Aviso para CENTINELA: solo puede crear */}
      {!permissions.canDelete && permissions.canCreate && (
        <p className="m-0 mb-3 shrink-0 rounded-xl border border-line bg-surface px-4 py-2.5 text-[13px] font-medium text-content-2">
          Solo puedes crear incidencias. No puedes eliminar incidencias existentes.
        </p>
      )}

      {loading ? (
        <div className={cn(cardClass, 'rounded-2xl')}>
          <LoadingState label="Cargando incidencias..." />
        </div>
      ) : filteredData.length === 0 && hasActiveFilters ? (
        <div className={cardClass}>
          <EmptyState
            title="Sin resultados"
            description={filters.search.trim()
              ? `No hay incidencias que coincidan con “${filters.search.trim()}”.`
              : 'No hay incidencias que coincidan con los filtros seleccionados.'}
            action={<Button variant="secondary" onClick={handleClearFilters}>Limpiar filtros</Button>}
          />
        </div>
      ) : (
        <IncidenciasTable
          data={filteredData}
          onDelete={handleDelete}
          onEdit={handleEdit}
          onSend={handleSendToValidator}
          onApprove={handleApprove}
          onReject={handleReject}
          currentUserId={currentUserId}
          startIndex={searchResult !== null ? ((isSearchMode && searchPagination) ? searchPagination.from - 1 : 0) : pagination.from - 1}
          canDelete={permissions.canDelete}
          canEdit={permissions.canEdit}
          canSend={permissions.canSend}
          canValidate={permissions.canValidate}
          footer={
            (!isSearchMode || searchPagination) && (
              <Pagination
                page={currentPage}
                totalPages={paginationData.totalPages}
                total={paginationData.total}
                from={paginationData.from}
                to={paginationData.to}
                onPageChange={handlePageChange}
              />
            )
          }
        />
      )}

      {showModal && (
        <ModalIncidencia
          initial={editItem}
          onClose={() => { setShowModal(false); setEditItem(null) }}
          onSave={handleCreate}
        />
      )}

      {approvedReportId && (
        <ModalInformeAprobado key={approvedReportId} id={approvedReportId} allowUnapproved={readOnlyPreview} onClose={() => setApprovedReportId(null)} />
      )}

      {showPDFModal && editItem && (
        // Mostrar modal diferente según el tipo de incidencia
        editItem.asunto === 'Inasistencia' ? (
          <ModalPDFInasistencias
            incidencia={editItem}
            inasistenciasHistoricas={getInasistenciasPorDNI(editItem.dni)}
            onClose={() => { setShowPDFModal(false); setEditItem(null) }}
            onSave={() => { setSearchResult(null); setRefreshTrigger(prev => prev + 1) }}
          />
        ) : (
          <ModalPDFInforme
            incidencia={editItem}
            inasistenciasHistoricas={getInasistenciasPorDNI(editItem.dni)}
            onClose={() => { setShowPDFModal(false); setEditItem(null) }}
            onSave={() => { setSearchResult(null); setRefreshTrigger(prev => prev + 1) }}
          />
        )
      )}

      {sendId && (
        <Modal title="Enviar a validación" onClose={() => { if (!sending) setSendId(null) }}
          footer={<>
            <Button variant="secondary" disabled={sending} onClick={() => setSendId(null)}>Cancelar</Button>
            <Button disabled={!department} loading={sending} onClick={confirmSend}>Confirmar envío</Button>
          </>}>
          <Field label="Subgerencia de destino" required error={sendError}>
            <Dropdown
              aria-label="Subgerencia de destino"
              icon={<FiSend />}
              placeholder="Selecciona una subgerencia"
              value={department}
              disabled={sending || fixedDepartment}
              invalid={!!sendError}
              onChange={setDepartment}
              options={[
                { value: 'SERENAZGO', label: 'Serenazgo' },
                { value: 'FISCALIZACION', label: 'Fiscalización' },
                { value: 'TRANSPORTE', label: 'Transporte', description: 'Movilidad Urbana' },
              ]}
            />
          </Field>
        </Modal>
      )}

      {rejectId && (
        <Modal title={correction ? 'Solicitar corrección' : 'Rechazar informe'} onClose={() => { if (!rejecting) setRejectId(null) }}
          footer={<>
            <Button variant="secondary" disabled={rejecting} onClick={() => setRejectId(null)}>Cancelar</Button>
            <Button variant="danger" disabled={rejecting || !reason.trim()} onClick={confirmRejection}>
              {rejecting ? 'Guardando…' : correction ? 'Devolver para corregir' : 'Rechazar informe'}
            </Button>
          </>}>
          <Field label={correction ? 'Qué debe corregir el reportante' : 'Observación del rechazo'} required hint="Quien registró el informe podrá leer esta observación." error={rejectError}>
            <Textarea required autoFocus rows={4} maxLength={2000} value={reason} disabled={rejecting}
              placeholder={correction ? 'Indica qué debe cambiar antes de reenviarlo.' : 'Explica por qué rechazas el informe.'} onChange={e => setReason(e.target.value)} />
          </Field>
        </Modal>
      )}

      {/* Modales personalizados */}
      <AlertModal
        isOpen={alertModal.isOpen}
        title={alertModal.title}
        message={alertModal.message}
        type={alertModal.type}
        onClose={() => setAlertModal({ ...alertModal, isOpen: false })}
      />

      <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        type={confirmModal.type}
        confirmText={confirmModal.confirmText}
        onConfirm={confirmModal.onConfirm ?? (() => {})}
        onCancel={() => setConfirmModal({ ...confirmModal, isOpen: false })}
      />
    </div>
  )
}
