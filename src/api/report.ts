import { assignmentFields, isOptionalAssignmentField, serviceAssignment } from '../utils/serviceAssignment'
import type { ServiceAssignment } from '../types/report.types'
import { AxiosError } from 'axios';
import api from './config';
import type {
  ApiMessageResponse,
  ApiResponse,
  FilterReportParams,
  FoundResult,
  ID,
  ISODateString,
  Incidencia,
  IncidenciaForm,
  IncidenciaStatus,
  Lead,
  NamedRef,
  PaginatedResponse,
  PaginationMeta,
  Report,
  ReportFilters,
  ReportFormPayload,
  ReportWithEvidences,
  EvidenceView,
  Evidence,
  TableResult,
} from '@/types';

/**
 * Reporte tal como llega del backend. Incluye campos que el front lee y que
 * no están declarados en Report (camera_number, bodycamUser, supervisor, etc.).
 */
interface ReportRecord extends Report {
  lack: NamedRef & { created_at?: ISODateString; updated_at?: ISODateString };
  camera_number?: string | null;
  bodycamUser?: string | null;
  bodycamSupervisor?: string;
  supervisor?: string;
}

/**
 * Buscar reportes por término (DNI, nombre, etc.)
 * @param {string} searchTerm - Término de búsqueda
 * @param {number} page - Número de página (default: 1)
 * @param {number} limit - Cantidad de items por página (default: 10)
 * @returns {Promise} - Respuesta con datos de reportes
 */
export const searchReport = async (searchTerm: string, page = 1, limit = 10): Promise<PaginatedResponse<Report>> => {
  try {
    const response = await api.get<PaginatedResponse<Report>>(`/report`, {
      params: { search: searchTerm, page, limit }
    });

    return response.data;
  } catch (error) {
    if (error instanceof AxiosError && error.response) {
      throw error;
    } else if (error instanceof AxiosError && error.request) {
      throw new Error('No se pudo conectar con el servidor. Verifique su conexión.');
    } else {
      throw new Error('Error al buscar reporte: ' + (error instanceof Error ? error.message : ''));
    }
  }
};

/**
 * Transformar datos del formulario al formato de la API
 * @param {Object} formData - Datos del formulario de incidencia
 * @param {Array} allLeads - Lista completa de leads para buscar cargos
 * @returns {Object} - Datos formateados para la API
 * @returns {Promise<Array>} - Lista de incidencias mapeadas al formato de tabla
 */
export function mapFormDataToAPI(form: IncidenciaForm, allLeads: Lead[]): ReportFormPayload {
  // Leaflet usa [latitude, longitude] - el orden ya es correcto
  const coords = form.ubicacion?.coordinates || [null, null];

  // Buscar el job del destinatario (dirigidoA)
  const to = {
    name: form.destinatario || '',
    job: form.dirigidoA || ''
  };

  // Mapeamos la lista CC a objetos con name y job
  let cc = (form.cc || []).map(nombre => {
    const lead = allLeads.find(l => `${l.name} ${l.lastname}`.trim() === nombre);
    return {
      name: nombre || '',
      job: lead?.job?.name || ''
    };
  });

  // Si no hay CC, agregar un array vacío (la API puede requerirlo)

  // Convertir fecha + hora a formato ISO sin conversión de zona horaria
  // Crear la fecha directamente en UTC con los valores exactos que ingresó el usuario
  const [year, month, day] = form.fechaIncidente.split('-');
  const [hour, minute] = form.horaIncidente.split(':');

  // Date.UTC crea timestamp UTC con los valores exactos (month es 0-indexed)
  const date = new Date(Date.UTC(
    parseInt(year),
    parseInt(month) - 1,
    parseInt(day),
    parseInt(hour),
    parseInt(minute),
    0
  )).toISOString();

  // Construir el payload base
  const payload: ReportFormPayload = {
    ...serviceAssignment(form),
    header: { to, cc },
    address: form.ubicacion?.address || '',
    latitude: coords[0] !== null ? parseFloat(String(coords[0])) : null,  // coords[0] es latitude
    longitude: coords[1] !== null ? parseFloat(String(coords[1])) : null, // coords[1] es longitude
    date,
    offender_dni: form.dni || '',
    lack_id: form.lackId || null,
    subject_id: form.subjectId || null,
    jurisdiction_id: form.jurisdictionId || null
  };

  if (!form.falta.startsWith('Inasistencia') && form.media) {
    payload.media = form.media.map(m => m.id ? { cam: m.cam, bodycam_id: m.id } : { cam: m.cam })
    const bodycam = form.media.find(m => m.cam === 'BODYCAM')
    if (bodycam?.id) {
      payload.bodycam_id = bodycam.id
      payload.bodycam_dni = form.dni
    }
  } else if (!form.media && form.bodycamId) {
    payload.bodycam_id = form.bodycamId
    if (form.tipoMedio === 'bodycam') payload.bodycam_dni = form.dni
  }

  for (const key of payload.omitted_assignment_fields ?? []) delete payload[key]
  return payload;
}

/**
 * Obtener reportes con paginación y filtros
 * @param {number} page - Número de página (default: 1)
 * @param {number} limit - Cantidad de items por página (default: 10)
 * @param {Object} filters - Filtros opcionales { lackId, subjectId, jurisdictionId, shift, process }
 * @returns {Promise<Object>} - Objeto con data (reportes) y pagination (metadata)
 */
export async function getPendingInbox() {
  const result = await api.get<ApiResponse<{ department: string | null; ids: string[] }>>('/report/pending-inbox')
  return result.data.data
}

export const getReports = async (page = 1, limit = 10, filters: ReportFilters = {}): Promise<TableResult<Incidencia>> => {
  try {
    // Construir parámetros de consulta
    const params: FilterReportParams = { page, limit }

    // Agregar filtros si existen
    if (filters.lackId) params.lack = filters.lackId
    if (filters.subjectId) params.subject = filters.subjectId
    if (filters.jurisdictionId) params.jurisdiction = filters.jurisdictionId
    if (filters.shift) params.shift = filters.shift
    if (filters.process) params.process = filters.process
    if (filters.subgerencia) params.subgerencia = filters.subgerencia

    const response = await api.get<PaginatedResponse<ReportRecord>>('/report', { params })

    const reports = response.data?.data?.data || []
    const paginationData: Partial<PaginationMeta> = response.data?.data || {}

    // Transformar al formato plano para la tabla
    const transformedReports = reports.map((r): Incidencia => {
      // Intentar obtener el encargado de bodycam de múltiples posibles campos
      const encargadoBodycam =
        r.bodycam_supervisor ||
        r.bodycamSupervisor ||
        r.supervisor ||
        (r.user ? `${r.user.name} ${r.user.lastname}`.trim() : '')

      // Determinar tipo de medio: si tiene bodycam es 'bodycam', si tiene camera_number es 'camara'
      const tipoMedio = r.bodycam ? 'bodycam' : (r.camera_number ? 'camara' : 'bodycam')
      const numeroCamara = r.camera_number || ''

      // Verificar si es un reporte de inasistencias (tiene absences)
      const isAbsenceReport = r.absences && r.absences.length > 0
      const absenceData = isAbsenceReport ? r.absences[0] : null

      return {
        id: r.id,
        code: r.code || null, // Código del informe (solo si está aprobado)
        dni: r.reported_dni ?? r.offender?.dni ?? '',
        asunto: r.subject?.name || '',
        falta: r.lack?.name || '',
        tipoInasistencia: r.subject?.name === 'Inasistencia' ? r.lack?.name : null,
        medio: r.bodycam ? 'Bodycam' : (r.camera_number ? 'Cámara' : 'Otro'),
        tipoMedio: tipoMedio,
        numeroCamara: numeroCamara,
        // Parsear la fecha ISO sin conversión de zona horaria
        fechaIncidente: r.date ? r.date.substring(0, 10).split('-').reverse().join('/') : '',
        horaIncidente: r.date ? r.date.substring(11, 16) : '',
        turno: r.offender?.shift || '',
        cargo: r.reported_job ?? r.offender?.job ?? '',
        regLab: r.reported_regime ?? r.offender?.regime ?? '',
        subgerencia: r.offender?.subgerencia || '',
        jurisdiccion: r.jurisdiction?.name || r.offender?.subgerencia || '',
        jurisdictionId: r.jurisdiction?.id || null,
        bodycamNumber: r.bodycam?.name || '',
        bodycamAsignadaA: r.bodycam_user || r.bodycamUser || '',
        encargadoBodycam: encargadoBodycam,
        registradoPor: r.user ? `${r.user.name} ${r.user.lastname}`.trim() : '',
        dirigidoA: r.header?.to?.job || '',
        destinatario: r.header?.to?.name || '',
        cargoDestinatario: r.header?.to?.job || '',
        copias: r.header?.cc || [],
        cc: (r.header?.cc || []).map(c => c.name),
        ubicacion: {
          address: r.address || '',
          coordinates: [r.latitude || null, r.longitude || null]
        },
        media: r.media?.length ? r.media : r.bodycam ? [r.bodycam] : [],
        ...serviceAssignment(r),
        nombreCompleto: r.offender ? `${r.reported_name ?? r.offender.name} ${r.reported_lastname ?? r.offender.lastname}`.trim() : '',
        destination_department: r.destination_department,
        rejection_reason: r.rejection_reason,
        correction_saved: r.correction_saved,
        review_history: r.review_history,
        reporter_id: r.user?.id,
        createdBy: r.user ? `${r.user.name} ${r.user.lastname}`.trim() : undefined,
        status: r.process ? (r.process.toLowerCase() as IncidenciaStatus) : 'draft', // process: PENDING/APPROVED/REJECTED
        evidences: r.evidences || [],
        message: r.message || '', // Mensaje/descripción adicional del reporte
        link: r.link || '', // Links del reporte (separados por \n)
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        deletedAt: r.deleted_at || null, // Fecha de eliminación (soft delete)
        // Datos específicos de reportes de inasistencias
        isAbsenceReport: isAbsenceReport,
        absences: r.absences || [],
        absenceStart: absenceData?.start || null,
        absenceEnd: absenceData?.end || null,
        absenceMode: absenceData?.mode || null // JUSTIFIED o UNJUSTIFIED
      }
    })

    // Calcular paginación correctamente
    // pageCount = items en la página ACTUAL (no es el límite por página)
    // limit = lo que enviamos en el request, es el límite real por página
    const currentPageNum = paginationData.currentPage || page
    const totalNum = paginationData.totalCount || transformedReports.length
    const perPageNum = limit // Usar el limit que enviamos, no pageCount
    const totalPagesNum = Math.ceil(totalNum / perPageNum)

    const from = totalNum === 0 ? 0 : ((currentPageNum - 1) * perPageNum) + 1
    const to = Math.min(currentPageNum * perPageNum, totalNum)

    // Retornar data y metadata de paginación adaptada
    return {
      data: transformedReports,
      pagination: {
        currentPage: currentPageNum,
        totalPages: totalPagesNum,
        perPage: perPageNum,
        total: totalNum,
        from: from,
        to: to
      }
    }
  } catch (error) {
    throw new Error('No se pudieron obtener los reportes')
  }
}

/**
 * Crear un nuevo reporte/incidencia
 * @param {Object} reportData - Datos del reporte a crear (ya formateados)
 * @returns {Promise} - Respuesta con el reporte creado
 */
export const createReport = async (reportData: ReportFormPayload): Promise<ApiResponse<Report>> => {
  try {
    const response = await api.post<ApiResponse<Report>>('/report', reportData);
    return response.data;
  } catch (error) {
    if (error instanceof AxiosError && error.response) {
      throw error;
    } else if (error instanceof AxiosError && error.request) {
      throw new Error('No se pudo conectar con el servidor. Verifique su conexión.');
    } else {
      throw new Error('Error al crear reporte: ' + (error instanceof Error ? error.message : ''));
    }
  }
};

/**
 * Obtener un reporte específico por ID
 * @param {string} reportId - ID del reporte (UUID)
 * @returns {Promise<Object>} - Objeto con el reporte encontrado
 */
export const getReportById = async (reportId: ID): Promise<FoundResult<Incidencia>> => {
  try {
    const response = await api.get<ApiResponse<ReportRecord>>(`/report/${reportId}`)

    if (response.data?.data) {
      // Transformar al formato de la tabla
      const r = response.data.data

      // Determinar tipo de medio: si tiene bodycam es 'bodycam', si tiene camera_number es 'camara'
      const tipoMedio = r.bodycam ? 'bodycam' : (r.camera_number ? 'camara' : 'bodycam')
      const numeroCamara = r.camera_number || ''

      // Verificar si es un reporte de inasistencias (tiene absences)
      const isAbsenceReport = r.absences && r.absences.length > 0
      const absenceData = isAbsenceReport ? r.absences[0] : null

      const transformed: Incidencia = {
        id: r.id,
        code: r.code || null, // Código del informe (solo si está aprobado)
        dni: r.reported_dni ?? r.offender?.dni ?? '',
        asunto: r.subject?.name || '',
        falta: r.lack?.name || '',
        tipoInasistencia: r.subject?.name === 'Inasistencia' ? r.lack?.name : null,
        medio: r.bodycam ? 'Bodycam' : (r.camera_number ? 'Cámara' : 'Otro'),
        tipoMedio: tipoMedio,
        numeroCamara: numeroCamara,
        // Parsear la fecha ISO sin conversión de zona horaria
        fechaIncidente: r.date ? r.date.substring(0, 10).split('-').reverse().join('/') : '',
        horaIncidente: r.date ? r.date.substring(11, 16) : '',
        turno: r.offender?.shift || '',
        cargo: r.reported_job ?? r.offender?.job ?? '',
        regLab: r.reported_regime ?? r.offender?.regime ?? '',
        subgerencia: r.offender?.subgerencia || '',
        jurisdiccion: r.jurisdiction?.name || r.offender?.subgerencia || '',
        jurisdictionId: r.jurisdiction?.id || null,
        bodycamNumber: r.bodycam?.name || '',
        bodycamAsignadaA: r.bodycam_user || '',
        encargadoBodycam: r.bodycam_supervisor || (r.user ? `${r.user.name} ${r.user.lastname}` : ''),
        registradoPor: r.user ? `${r.user.name} ${r.user.lastname}`.trim() : '',
        dirigidoA: r.header?.to?.job || '',
        destinatario: r.header?.to?.name || '',
        cargoDestinatario: r.header?.to?.job || '',
        copias: r.header?.cc || [],
        cc: (r.header?.cc || []).map(c => c.name),
        ubicacion: {
          address: r.address || '',
          coordinates: [r.latitude || null, r.longitude || null]
        },
        media: r.media?.length ? r.media : r.bodycam ? [r.bodycam] : [],
        ...serviceAssignment(r),
        nombreCompleto: r.offender ? `${r.reported_name ?? r.offender.name} ${r.reported_lastname ?? r.offender.lastname}`.trim() : '',
        destination_department: r.destination_department,
        rejection_reason: r.rejection_reason,
        correction_saved: r.correction_saved,
        review_history: r.review_history,
        reporter_id: r.user?.id,
        createdBy: r.user ? `${r.user.name} ${r.user.lastname}`.trim() : undefined,
        status: r.process ? (r.process.toLowerCase() as IncidenciaStatus) : 'draft', // process: PENDING/APPROVED/REJECTED
        evidences: r.evidences || [],
        message: r.message || '', // Mensaje/descripción adicional del reporte
        link: r.link || '', // Links del reporte (separados por \n)
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        deletedAt: r.deleted_at || null, // Fecha de eliminación (soft delete)
        // Datos específicos de reportes de inasistencias
        isAbsenceReport: isAbsenceReport,
        absences: r.absences || [],
        absenceStart: absenceData?.start || null,
        absenceEnd: absenceData?.end || null,
        absenceMode: absenceData?.mode || null // JUSTIFIED o UNJUSTIFIED
      }

      return {
        data: [transformed], // Retornar como array de 1 elemento
        found: true
      }
    }

    return { data: [], found: false }
  } catch (error) {
    if (error instanceof AxiosError && error.response?.status === 404) {
      return { data: [], found: false }
    }
    throw new Error('Error al buscar reporte: ' + (error instanceof Error ? error.message : ''))
  }
};

/**
 * Eliminar un reporte por ID
 * @param {string} reportId - ID del reporte (UUID)
 * @returns {Promise<Object>} - Objeto con el mensaje de confirmación
 */
export const deleteReport = async (reportId: ID): Promise<ApiMessageResponse> => {
  try {
    const response = await api.delete<ApiMessageResponse>(`/report/${reportId}`)
    return response.data
  } catch (error) {
    if (error instanceof AxiosError && error.response) {
      throw error
    } else if (error instanceof AxiosError && error.request) {
      throw new Error('No se pudo conectar con el servidor. Verifique su conexión.')
    } else {
      throw new Error('Error al eliminar reporte: ' + (error instanceof Error ? error.message : ''))
    }
  }
};

/**
 * Actualizar un reporte con evidencias (imágenes) y descripción adicional
 * @param {string} reportId - ID del reporte (UUID)
 * @param {Array<File>} files - Array de archivos de imagen
 * @param {Array<string>} descriptions - Array de descripciones (una por cada imagen)
 * @param {string} message - Descripción adicional del reporte
 * @param {string} link - Links del reporte (separados por \n)
 * @returns {Promise<Object>} - Objeto con el reporte actualizado
 */
export const updateReportWithEvidences = async (
  reportId: ID,
  files: File[] = [],
  descriptions: string[] = [],
  message = '',
  link = '',
  assignment?: ServiceAssignment,
  captions: Record<string, string> = {}
): Promise<ApiResponse<Report & { uploadedEvidenceIds?: string[] }>> => {
  try {
    const formData = new FormData()

    if (Object.keys(captions).length) formData.append('captions', JSON.stringify(captions))
    if (assignment) {
      const omitted = assignment.omitted_assignment_fields ?? []
      formData.append('omitted_assignment_fields', omitted.join(','))
      for (const [key] of assignmentFields) {
        if (isOptionalAssignmentField(key) && omitted.includes(key)) continue
        formData.append(key, assignment[key] ?? '')
      }
    }

    // Agregar cada imagen al FormData
    files.forEach((file, index) => {
      formData.append('files', file)
    })

    // Agregar cada descripción al FormData
    descriptions.forEach((desc, index) => {
      formData.append('descriptions', desc)
    })

    // Agregar el mensaje (descripción adicional)
    if (message) {
      formData.append('message', message)
    }

    // Agregar los links (separados por \n)
    if (link) {
      formData.append('link', link)
    }

    const response = await api.patch<ApiResponse<Report>>(`/report/${reportId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data'
      }
    })

    return response.data
  } catch (error) {
    if (error instanceof AxiosError && error.response) {
      throw error
    } else if (error instanceof AxiosError && error.request) {
      throw new Error('No se pudo conectar con el servidor. Verifique su conexión.')
    } else {
      throw new Error('Error al actualizar reporte: ' + (error instanceof Error ? error.message : ''))
    }
  }
};

/**
 * Obtener URL de imagen de evidencia
 * @param {string} evidencePath - Path de la evidencia (ej: evidence/2025-11-07/7d25c20e-5b8f-4318-885f-087442b2925a.jpeg)
 * @returns {string} - URL completa para acceder a la imagen
 */
export const getEvidenceImageUrl = (evidencePath: string): string => {
  const baseURL = api.defaults.baseURL
  if (!baseURL) return ''

  // Asegurarse de que no haya doble slash y que el path no empiece con /
  const cleanPath = evidencePath.startsWith('/') ? evidencePath.substring(1) : evidencePath

  return `${baseURL}/${cleanPath}`
};

/**
 * Obtener los detalles completos de un reporte con evidencias
 * @param {string} reportId - ID del reporte (UUID)
 * @returns {Promise<Object>} - Objeto con el reporte completo incluyendo evidencias
 */
export const getReportWithEvidences = async (reportId: ID): Promise<ReportWithEvidences | null> => {
  try {
    const response = await api.get<ApiResponse<ReportRecord>>(`/report/${reportId}`)

    if (response.data?.data) {
      const report = response.data.data

      // Mapear las evidencias a un formato más manejable
      const evidences: EvidenceView[] = (report.evidences || []).map((ev: Evidence) => ({
        id: ev.id,
        description: ev.description,
        path: ev.path,
        imageUrl: getEvidenceImageUrl(ev.path), // Usar path en lugar de id
        mimetype: ev.mimetype,
        size: ev.size,
        createdAt: ev.created_at
      }))

      return {
        ...report,
        evidences,
        message: report.message || '' // Descripción adicional del reporte
      }
    }

    return null
  } catch (error) {
    if (error instanceof AxiosError && error.response?.status === 404) {
      return null
    }
    throw new Error('Error al obtener reporte: ' + (error instanceof Error ? error.message : ''))
  }
};

/**
 * Exportar incidencias a Excel con los filtros actuales
 * @param {Object} filters - Filtros activos (lackId, subjectId, jurisdictionId, shift, process, search)
 */
export const exportReportsExcel = async (filters: ReportFilters = {}): Promise<void> => {
  const params: FilterReportParams = {};
  if (filters.lackId) params.lack = filters.lackId;
  if (filters.subjectId) params.subject = filters.subjectId;
  if (filters.jurisdictionId) params.jurisdiction = filters.jurisdictionId;
  if (filters.shift) params.shift = filters.shift;
  if (filters.process) params.process = filters.process;
  if (filters.search) params.search = filters.search;
  if (filters.subgerencia) params.subgerencia = filters.subgerencia;

  const response = await api.get<Blob>('/report/export', {
    params,
    responseType: 'blob',
  });

  const fecha = new Date().toISOString().substring(0, 10);
  const url = URL.createObjectURL(new Blob([response.data]));
  const link = document.createElement('a');
  link.href = url;
  link.download = `incidencias_${fecha}.xlsx`;
  link.click();
  URL.revokeObjectURL(url);
};

/**
 * Eliminar una evidencia (imagen) por su ID
 * @param {string} evidenceId - ID de la evidencia (UUID)
 * @returns {Promise<Object>} - Objeto con el mensaje de confirmación
 */
export const deleteEvidence = async (evidenceId: ID): Promise<ApiMessageResponse> => {
  try {
    const response = await api.delete<ApiMessageResponse>(`/evidence/${evidenceId}`)
    return response.data
  } catch (error) {
    if (error instanceof AxiosError && error.response) {
      throw error
    } else if (error instanceof AxiosError && error.request) {
      throw new Error('No se pudo conectar con el servidor. Verifique su conexión.')
    } else {
      throw new Error('Error al eliminar evidencia: ' + (error instanceof Error ? error.message : ''))
    }
  }
}

/**
 * Enviar incidencia al validador
 * @param {string} reportId - ID de la incidencia
 * @returns {Promise<Object>} - Respuesta del servidor
 */
export const sendToValidator = async (reportId: ID, destination_department: string): Promise<ApiResponse<Report>> => {
  try {
    const response = await api.patch<ApiResponse<Report>>(`/report/${reportId}/send`, { destination_department })
    return response.data
  } catch (error) {
    if (error instanceof AxiosError && error.response) {
      throw error
    } else if (error instanceof AxiosError && error.request) {
      throw new Error('No se pudo conectar con el servidor. Verifique su conexión.')
    } else {
      throw new Error('Error al enviar incidencia: ' + (error instanceof Error ? error.message : ''))
    }
  }
}

/**
 * Validar incidencia (aprobar o rechazar)
 * @param {string} reportId - ID de la incidencia
 * @param {boolean} approved - true para aprobar, false para rechazar
 * @returns {Promise<Object>} - Respuesta del servidor
 */
export const validateReport = async (reportId: ID, approved: boolean, rejection_reason?: string, correction = false): Promise<ApiResponse<Report>> => {
  try {
    const response = await api.patch<ApiResponse<Report>>(`/report/${reportId}/validate`, { approved, rejection_reason, correction })
    return response.data
  } catch (error) {
    if (error instanceof AxiosError && error.response) {
      throw error
    } else if (error instanceof AxiosError && error.request) {
      throw new Error('No se pudo conectar con el servidor. Verifique su conexión.')
    } else {
      throw new Error('Error al validar incidencia: ' + (error instanceof Error ? error.message : ''))
    }
  }
};
