import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import type { AuthState } from '@/types';

// Función para obtener el token desde localStorage (redux-persist)
const getTokenFromStorage = (): AuthState['token'] => {
  try {
    const persistRoot = sessionStorage.getItem('persist:root');
    if (persistRoot) {
      const parsed: { auth?: string } = JSON.parse(persistRoot);
      if (parsed.auth) {
        const authState: Pick<AuthState, 'token'> = JSON.parse(parsed.auth);
        return authState.token;
      }
    }
  } catch (error) {
    // Error silencioso en producción
  }
  return null;
};

// Variable global para almacenar el token (mantener para compatibilidad)
let globalToken: string | null = null;

// Función para actualizar el token globalmente
export const setToken = (token: string | null): void => {
  globalToken = token;
}

// Función para limpiar el token al hacer logout
export const clearToken = (): void => {
  globalToken = null;
}

export const currentToken = () => globalToken || getTokenFromStorage();

// Configuración base para la API principal
const config = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
});

// Configuración especifica para el endpoint de codigo incidencias
const incidenceConfig = axios.create({
  baseURL: import.meta.env.VITE_API_CODE_INCIDENCE,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 3000,
});

// Configuración específica para el endpoint de offender
const offenderConfig = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 5000,
});

// Función especial para offender que intenta con y sin token
const addAuthTokenOffender = (config: InternalAxiosRequestConfig): InternalAxiosRequestConfig => {
  const token = globalToken || getTokenFromStorage();

  if (token) {
    config.headers.Authorization = `Bearer ${token.trim()}`;
  }

  // Agregar IP LAN del cliente desde localStorage
  const lanIP = localStorage.getItem("lan_ip");
  if (lanIP) {
    config.headers["X-Client-LAN-IP"] = lanIP;
  }

  return config;
};


const addAuthToken = (config: InternalAxiosRequestConfig): InternalAxiosRequestConfig => {
  // Intentar primero con globalToken, luego desde localStorage
  const token = globalToken || getTokenFromStorage();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  // Agregar IP LAN del cliente desde localStorage
  const lanIP = localStorage.getItem("lan_ip");
  if (lanIP) {
    config.headers["X-Client-LAN-IP"] = lanIP;
  }

  return config;
};

// Variable para controlar el modal de sesión expirada
let sessionExpiredCallback: (() => void) | null = null;

// Función para establecer el callback del modal de sesión expirada
export const setSessionExpiredCallback = (callback: (() => void) | null): void => {
  sessionExpiredCallback = callback;
};

// Interceptor de respuesta para manejar errores 401
const handleUnauthorizedError = (error: unknown): Promise<never> => {
  if (error instanceof AxiosError && error.response && error.response.status === 401) {
    // Verificar si no estamos en la página de login
    if (!window.location.pathname.includes('/login')) {
      // Llamar al callback para mostrar el modal
      if (sessionExpiredCallback) {
        sessionExpiredCallback();
      }
    }
  }
  // 403 generico del backend ("Forbidden resource"): el rol no tiene permiso para esa accion
  if (error instanceof AxiosError && error.response?.status === 403) {
    const data = error.response.data as { message?: unknown } | undefined;
    if (data && typeof data === 'object' && (!data.message || data.message === 'Forbidden resource')) {
      data.message = 'Tu rol no tiene permiso para realizar esta acción. Pide a un administrador que te lo habilite.';
    }
  }
  return Promise.reject(error);
};

// Aplicar interceptors a todas las configuraciones
config.interceptors.request.use(addAuthToken, (error) => Promise.reject(error));
config.interceptors.response.use((response) => response, handleUnauthorizedError);

incidenceConfig.interceptors.request.use(addAuthToken, error => Promise.reject(error));
incidenceConfig.interceptors.response.use((response) => response, handleUnauthorizedError);

offenderConfig.interceptors.request.use(addAuthTokenOffender, error => Promise.reject(error));
offenderConfig.interceptors.response.use((response) => response, handleUnauthorizedError);


// Exportar todas las configuraciones
export const mainApi = config;
export const incidenceApi = incidenceConfig;
export const offenderApi = offenderConfig;


export default config;
