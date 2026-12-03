import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

if (
  typeof window !== 'undefined' &&
  'serviceWorker' in navigator &&
  (window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1')
) {
  window.addEventListener('load', () => {
    const isViteDev = Boolean((import.meta as any).env?.DEV);
    if (isViteDev) {
      navigator.serviceWorker
        .getRegistrations()
        .then(regs => Promise.all(regs.map(reg => reg.unregister())))
        .catch(() => undefined);
      if ('caches' in window) {
        caches
          .keys()
          .then(keys =>
            Promise.all(
              keys
                .filter(k => k.startsWith('gmeck-home-shell-'))
                .map(k => caches.delete(k))
            )
          )
          .catch(() => undefined);
      }
      return;
    }

    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Ignore registration failure in unsupported environments
    });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
