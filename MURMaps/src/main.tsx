import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

function reloadOncePerSession(flagKey: string) {
  try {
    if (window.sessionStorage.getItem(flagKey) === '1') return;
    window.sessionStorage.setItem(flagKey, '1');
  } catch {
    return;
  }
  window.location.reload();
}

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  reloadOncePerSession('murs_preload_reloaded_v1');
});

if (import.meta.env.DEV && 'serviceWorker' in navigator) {
  const wasControlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker
    .getRegistrations()
    .then(async (registrations) => {
      let removedAny = false;
      for (const reg of registrations) {
        const scriptUrl =
          reg.active?.scriptURL || reg.installing?.scriptURL || reg.waiting?.scriptURL || '';
        if (scriptUrl.includes('dev-sw.js') || scriptUrl.includes('/sw.js')) {
          const ok = await reg.unregister().catch(() => false);
          if (ok) removedAny = true;
        }
      }
      if (removedAny && 'caches' in window) {
        const keys = await caches.keys().catch(() => [] as string[]);
        await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
      }
      if (removedAny && wasControlled) {
        reloadOncePerSession('murs_sw_cleaned_v1');
      }
    })
    .catch(() => {});
}

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('MURMaps render error:', error, info);
  }

  private handleResetAndReload = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
      }
    } catch {
      // Ignore cache API restrictions
    }
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete('murs_retry');
      u.searchParams.set('murs_reset', String(Date.now()));
      window.location.replace(u.toString());
    } catch {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="flex h-full w-full items-center justify-center bg-[#F4F2EA] p-6 text-neutral-900 dark:bg-[#191B20] dark:text-neutral-100">
        <div className="w-full max-w-md rounded-2xl border border-neutral-200 bg-white p-6 shadow-xl dark:border-neutral-700 dark:bg-neutral-900">
          <h1 className="text-lg font-semibold">Ошибка отображения карты</h1>
          <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-300">
            Произошёл сбой при отрисовке интерфейса. Попробуйте обновить страницу или сбросить кэш.
          </p>
          <pre className="mt-3 max-h-36 overflow-auto rounded-lg bg-neutral-100 p-3 text-xs text-red-700 dark:bg-neutral-800 dark:text-red-300">
            {this.state.error.message || String(this.state.error)}
          </pre>
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex-1 rounded-xl bg-[#FFCC00] px-4 py-2 text-sm font-semibold text-neutral-950"
            >
              Перезагрузить
            </button>
            <button
              type="button"
              onClick={this.handleResetAndReload}
              className="flex-1 rounded-xl border border-neutral-300 px-4 py-2 text-sm font-medium dark:border-neutral-600"
            >
              Сбросить кэш
            </button>
          </div>
        </div>
      </div>
    );
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  );
  document.documentElement.dataset.mursBoot = 'mounted';
  try {
    const u = new URL(window.location.href);
    if (u.searchParams.has('murs_reset') || u.searchParams.has('murs_retry')) {
      u.searchParams.delete('murs_reset');
      u.searchParams.delete('murs_retry');
      window.history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
  } catch {
    // Ignore history API restrictions
  }
}
