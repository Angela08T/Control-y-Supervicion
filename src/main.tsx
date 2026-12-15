import React from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { PersistGate } from 'redux-persist/integration/react'
import { store, persistor } from './store'
import App from './App'
import '@fontsource-variable/ibm-plex-sans'
import './index.css'
import { Buffer } from 'buffer'

declare global {
  interface Window {
    Buffer: typeof Buffer
  }
}

// La autenticación anterior se guardaba en localStorage y sobrevivía al cierre del navegador.
try {
  localStorage.removeItem('persist:root')
} catch {
  // El almacenamiento local puede estar deshabilitado por el navegador.
}

// Polyfill para @react-pdf/renderer
window.Buffer = Buffer

const LoadingScreen = () => (
  <div className="flex h-screen items-center justify-center bg-page text-sm text-muted">
    Cargando…
  </div>
)

createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <PersistGate loading={<LoadingScreen />} persistor={persistor}>
      <App />
    </PersistGate>
  </Provider>
)