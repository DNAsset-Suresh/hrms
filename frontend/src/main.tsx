import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from './services/api';
import { AuthProvider } from './hooks/auth';
import { I18nProvider } from './hooks/i18n';
import { ToastProvider } from './components/ui';
import { App } from './App';
import './styles/app.css';

try {
  const saved = localStorage.getItem('hrms-theme');
  document.documentElement.setAttribute('data-theme', saved === 'light' || saved === 'dark' ? saved : 'dark');
} catch {
  document.documentElement.setAttribute('data-theme', 'dark');
}

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      // Don't retry permission or validation errors; retry transient failures once.
      retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 1,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <I18nProvider>
          <BrowserRouter>
            <AuthProvider>
              <App />
            </AuthProvider>
          </BrowserRouter>
        </I18nProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
