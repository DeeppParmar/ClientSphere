'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  UserPlus,
  Users,
  Building2,
  Kanban,
  CalendarClock,
  Upload,
  Workflow,
  Settings,
  Search,
  PanelLeftClose,
  PanelLeftOpen,
  LogOut,
} from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useApp } from './Providers';
import { GlobalSearchDialog } from './GlobalSearchDialog';
import { isRouteAllowed, roleLabel, roleSummary, type CrmRole } from '@/lib/roles';

const loginSchema = z.object({
  email: z.string().email('Valid email required'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

const DEMO_USERS: Array<{ name: string; role: CrmRole; email: string }> = [
  { name: 'Clara Vance', role: 'sales_rep', email: 'emea.rep1@clientsphere.local' },
  { name: 'Henrik Lindqvist', role: 'sales_rep', email: 'emea.rep2@clientsphere.local' },
  { name: 'Nadia Al-Mansoor', role: 'sales_manager', email: 'emea.mgr@clientsphere.local' },
  { name: 'Liam Brooks', role: 'sales_rep', email: 'na.rep1@clientsphere.local' },
  { name: 'Priya Nair', role: 'marketing_user', email: 'marketing@clientsphere.local' },
  { name: 'Samuel Khoury', role: 'support_user', email: 'support@clientsphere.local' },
  { name: 'Elena Rostova', role: 'crm_admin', email: 'admin@clientsphere.local' },
];

function LoginScreen() {
  const { login, notifyError } = useApp();
  const [submitting, setSubmitting] = useState(false);
  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<z.infer<typeof loginSchema>>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: 'emea.rep1@clientsphere.local', password: 'ClientSphere!2026' },
  });

  const currentEmail = watch('email');
  const selectedPersona = DEMO_USERS.find((u) => u.email === currentEmail);

  const onSubmit = async (vals: z.infer<typeof loginSchema>) => {
    setSubmitting(true);
    try {
      await login(vals.email, vals.password);
    } catch (err) {
      notifyError(err, 'Sign in failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-bg px-4 py-8">
      <div className="w-full max-w-lg rounded-xl border bg-surface p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-medium tracking-[-0.02em] text-ink">ClientSphere CRM</h1>
            <p className="text-sm text-secondary mt-1">
              Sign in to open your team workspace.
            </p>
          </div>
          <span className="rounded-md border bg-raised px-2 py-1 text-xs font-medium text-secondary whitespace-nowrap">
            SANDBOX - synthetic data
          </span>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-ink mb-1.5">
              Email address
            </label>
            <input
              id="email"
              type="email"
              {...register('email')}
              className="w-full rounded-lg border bg-surface px-3 py-2 text-base text-ink transition-colors duration-150 focus:border-accent focus:outline-none"
            />
            {errors.email && <p className="mt-1 text-xs text-lost">{errors.email.message}</p>}
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-ink mb-1.5">
              Password
            </label>
            <input
              id="password"
              type="password"
              {...register('password')}
              className="w-full rounded-lg border bg-surface px-3 py-2 text-base text-ink transition-colors duration-150 focus:border-accent focus:outline-none"
            />
            {errors.password && <p className="mt-1 text-xs text-lost">{errors.password.message}</p>}
          </div>

          {selectedPersona && (
            <div className="rounded-lg border bg-raised px-3 py-2 text-xs text-secondary">
              <span className="font-medium text-ink">{roleLabel(selectedPersona.role)}:</span>{' '}
              {roleSummary(selectedPersona.role)}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-accent px-4 py-2.5 text-sm font-medium text-white transition-opacity duration-150 hover:opacity-90 disabled:opacity-50"
          >
            {submitting ? 'Signing in' : 'Sign in'}
          </button>
        </form>

        <div className="border-t pt-4">
          <p className="text-xs font-medium text-secondary mb-2">
            Quick switch demo accounts (Password: ClientSphere!2026)
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {DEMO_USERS.map((u) => {
              const active = u.email === currentEmail;
              return (
                <button
                  key={u.email}
                  type="button"
                  onClick={() => {
                    setValue('email', u.email);
                    setValue('password', 'ClientSphere!2026');
                  }}
                  className={`flex items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition-colors duration-150 ${
                    active ? 'border-accent bg-raised text-ink font-medium' : 'bg-surface text-secondary hover:bg-raised hover:text-ink'
                  }`}
                >
                  <span className="truncate">{u.name}</span>
                  <span className="ml-2 shrink-0 text-[11px] text-muted">{roleLabel(u.role, true)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

const NAV_ITEMS = [
  { href: '/', label: 'Overview', icon: LayoutDashboard, roles: ['sales_rep', 'sales_manager', 'marketing_user', 'support_user', 'crm_admin'] },
  { href: '/leads', label: 'Leads', icon: UserPlus, roles: ['sales_rep', 'sales_manager', 'marketing_user'] },
  { href: '/contacts', label: 'Contacts', icon: Users, roles: ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'] },
  { href: '/companies', label: 'Companies', icon: Building2, roles: ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'] },
  { href: '/pipeline', label: 'Deals', icon: Kanban, roles: ['sales_rep', 'sales_manager'] },
  { href: '/activities', label: 'Activities', icon: CalendarClock, roles: ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'] },
  { href: '/imports', label: 'Imports', icon: Upload, roles: ['sales_rep', 'sales_manager', 'marketing_user'] },
  { href: '/automations', label: 'Workflows', icon: Workflow, roles: ['sales_rep', 'sales_manager', 'crm_admin'] },
  { href: '/settings', label: 'Admin', icon: Settings, roles: ['crm_admin'] },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, ready, logout } = useApp();
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const routeAllowed = user ? isRouteAllowed(pathname, user.role) : true;

  useEffect(() => {
    if (user && !isRouteAllowed(pathname, user.role)) {
      router.replace('/');
    }
  }, [user, pathname, router]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((o) => !o);
        return;
      }
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement | null)?.isContentEditable) {
          return;
        }
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!ready) {
    return <div className="min-h-screen bg-bg" />;
  }
  if (!user) {
    return <LoginScreen />;
  }

  const visibleNav = NAV_ITEMS.filter((n) => n.roles.includes(user.role));

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-bg text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white"
      >
        Skip to content
      </a>

      {/* Desktop collapsible left rail (240px expanded / 64px collapsed) */}
      <aside
        className={`hidden md:flex flex-col border-r bg-surface shrink-0 transition-[width] duration-150 ${
          collapsed ? 'w-16' : 'w-60'
        }`}
      >
        <div className="h-14 flex items-center justify-between border-b px-4">
          {!collapsed && <span className="font-medium text-base tracking-[-0.01em] text-ink">ClientSphere</span>}
          <button
            type="button"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setCollapsed((c) => !c)}
            className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-ink transition-colors duration-150"
          >
            {collapsed ? <PanelLeftOpen className="h-4 w-4" strokeWidth={1.5} /> : <PanelLeftClose className="h-4 w-4" strokeWidth={1.5} />}
          </button>
        </div>

        <nav aria-label="Primary" className="flex-1 p-3 space-y-1">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors duration-150 ${
                  active ? 'bg-raised text-ink font-medium' : 'text-secondary hover:bg-raised/60 hover:text-ink font-normal'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-accent' : 'text-muted'}`} strokeWidth={1.5} />
                {!collapsed && <span>{item.label}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="border-t p-3 space-y-1">
          {!collapsed && (
            <div className="px-2.5 py-1.5">
              <div className="text-sm font-medium text-ink truncate">{user.fullName}</div>
              <div className="text-xs text-muted truncate">{roleLabel(user.role)}</div>
            </div>
          )}
          <button
            type="button"
            onClick={logout}
            className="w-full flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm text-secondary hover:bg-raised hover:text-ink transition-colors duration-150"
          >
            <LogOut className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.5} />
            {!collapsed && <span>Sign out</span>}
          </button>
        </div>
      </aside>

      {/* Main area */}
      <div className="flex-1 flex flex-col min-w-0 pb-16 md:pb-0">
        <header className="h-14 border-b bg-surface px-4 md:px-6 flex items-center justify-between gap-3 sticky top-0 z-20">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex items-center gap-2.5 rounded-lg border bg-raised/60 px-3 py-1.5 text-sm text-muted hover:text-ink hover:bg-raised w-full max-w-sm transition-colors duration-150"
          >
            <Search className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <span className="flex-1 text-left">Search</span>
            <kbd className="font-mono text-[11px] border bg-surface rounded px-1.5 py-0.5 text-muted">/</kbd>
          </button>

          <div className="flex items-center gap-2">
            <span className="rounded-md border bg-raised px-2 py-1 text-xs font-medium text-secondary">
              SANDBOX - synthetic data
            </span>
            <span className="hidden sm:inline-block rounded-md border bg-surface px-2.5 py-1 text-xs font-medium text-ink">
              {roleLabel(user.role, true)}
            </span>
          </div>
        </header>

        <main id="main-content" className="flex-1 p-4 md:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {routeAllowed ? (
            <React.Fragment key={`${user.id}:${user.role}`}>{children}</React.Fragment>
          ) : (
            <div className="rounded-xl border bg-surface p-8 text-center space-y-3 max-w-md mx-auto mt-10">
              <h1 className="text-lg font-medium text-ink">
                Section restricted for {roleLabel(user.role)}
              </h1>
              <p className="text-sm text-secondary">
                Your role does not have access to this page. Returning you to your workspace overview.
              </p>
              <Link
                href="/"
                className="inline-flex items-center rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90"
              >
                Go to Overview
              </Link>
            </div>
          )}
        </main>
      </div>

      {/* Mobile bottom tab bar */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t bg-surface flex justify-around py-1.5"
      >
        {visibleNav.slice(0, 5).map((item) => {
          const Icon = item.icon;
          const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex flex-col items-center px-2 py-1 text-[11px] ${
                active ? 'text-accent font-medium' : 'text-muted'
              }`}
            >
              <Icon className="h-4 w-4" strokeWidth={1.5} />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <GlobalSearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}
