'use client';

import React, { createContext, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { X, AlertCircle, CheckCircle2, Copy, Check } from 'lucide-react';
import {
  apiFetch,
  clearInMemoryAuth,
  setInMemoryAuth,
  tryRefreshSession,
  type SessionUser,
  ApiError,
} from '@/lib/api';
import { isRouteAllowed } from '@/lib/roles';

interface ToastItem {
  id: string;
  kind: 'error' | 'success';
  message: string;
  requestId?: string;
}

interface AppContextValue {
  user: SessionUser | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  notifyError: (err: unknown, fallback?: string) => void;
  notifySuccess: (message: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside Providers');
  return ctx;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 10_000, retry: 1 } },
      })
  );
  const [user, setUser] = useState<SessionUser | null>(null);
  const [ready, setReady] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    // Hydrate in-memory JWT from httpOnly refresh cookie on initial load
    tryRefreshSession()
      .then((res) => {
        if (active && res) setUser(res.user);
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const pushToast = (item: Omit<ToastItem, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((t) => [...t.slice(-3), { ...item, id }]);
    // Error toasts persist until explicitly dismissed so users can read/copy requestId; success toasts auto-close
    if (item.kind === 'success') {
      setTimeout(() => {
        setToasts((t) => t.filter((x) => x.id !== id));
      }, 5000);
    }
  };

  const notifyError = (err: unknown, fallback = 'Request failed') => {
    if (err instanceof ApiError) {
      pushToast({ kind: 'error', message: err.message, requestId: err.requestId });
    } else if (err instanceof Error) {
      pushToast({ kind: 'error', message: err.message });
    } else {
      pushToast({ kind: 'error', message: fallback });
    }
  };

  const notifySuccess = (message: string) => {
    pushToast({ kind: 'success', message });
  };

  const login = async (email: string, password: string) => {
    const res = await apiFetch<{
      accessToken: string;
      user: SessionUser;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    await queryClient.cancelQueries();
    queryClient.clear();
    setInMemoryAuth(res.accessToken, res.user);
    setUser(res.user);
    if (typeof window !== 'undefined' && !isRouteAllowed(window.location.pathname, res.user.role)) {
      router.replace('/');
    }
  };

  const logout = async () => {
    await apiFetch('/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Refresh': '1' },
      body: JSON.stringify({}),
    }).catch(() => undefined);
    await queryClient.cancelQueries();
    clearInMemoryAuth();
    queryClient.clear();
    setUser(null);
    router.replace('/');
  };

  const copyReqId = (rid: string) => {
    navigator.clipboard?.writeText(rid).catch(() => undefined);
    setCopiedId(rid);
    setTimeout(() => setCopiedId((prev) => (prev === rid ? null : prev)), 2000);
  };

  return (
    <QueryClientProvider client={queryClient}>
      <AppContext.Provider value={{ user, ready, login, logout, notifyError, notifySuccess }}>
        {children}
        <div
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              role="alert"
              className={`flex items-start gap-2 rounded border bg-surface px-3 py-2 text-sm shadow-lg ${
                t.kind === 'error' ? 'border-lost text-ink' : 'border-won text-ink'
              }`}
            >
              {t.kind === 'error' ? (
                <AlertCircle className="h-4 w-4 shrink-0 text-lost mt-0.5" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-won mt-0.5" />
              )}
              <div className="flex-1 min-w-0">
                <p className="font-medium leading-snug">{t.message}</p>
                {t.requestId && (
                  <div className="mt-1 flex items-center gap-1.5 text-xs text-muted font-mono">
                    <span className="truncate">requestId: {t.requestId}</span>
                    <button
                      type="button"
                      onClick={() => copyReqId(t.requestId!)}
                      className="inline-flex items-center gap-0.5 rounded border px-1 py-0.5 text-[11px] hover:bg-bg hover:text-ink"
                      title="Copy request ID"
                    >
                      {copiedId === t.requestId ? <Check className="h-3 w-3 text-won" /> : <Copy className="h-3 w-3" />}
                      {copiedId === t.requestId ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
                className="text-muted hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      </AppContext.Provider>
    </QueryClientProvider>
  );
}
