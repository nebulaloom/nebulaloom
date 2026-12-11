import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { I18nProvider } from './i18n';
import { tryGuardedChunkReload } from './lib/lazy-retry';
import { ThemeProvider } from './theme';
import './index.css';

// Transparently recover if Vite fails to preload a stale hashed chunk after a server deploy
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    if (tryGuardedChunkReload()) {
      event.preventDefault();
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <I18nProvider>
        <AppErrorBoundary>
          <App />
        </AppErrorBoundary>
      </I18nProvider>
    </ThemeProvider>
  </StrictMode>
);
