'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as Dialog from '@radix-ui/react-dialog';
import { Search, Users, Building2, Briefcase, UserPlus } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { useApp } from './Providers';
import { isRouteAllowed } from '@/lib/roles';

interface SearchResultItem {
  id: string;
  href: string;
  group: 'leads' | 'contacts' | 'companies' | 'opportunities';
  primary: string;
  secondary: string;
}

export function GlobalSearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { user } = useApp();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    setQ('');
    setDebounced('');
  }, [user?.id]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 150);
    return () => clearTimeout(t);
  }, [q]);

  const { data, isFetching } = useQuery({
    queryKey: ['global-search', user?.id, debounced],
    queryFn: () => apiFetch(`/search?q=${encodeURIComponent(debounced)}`),
    enabled: !!user && open && debounced.length >= 1,
  });

  const flatItems = useMemo<SearchResultItem[]>(() => {
    if (!data || !user) return [];
    const out: SearchResultItem[] = [];
    for (const l of (data.leads || []).slice(0, 5)) {
      if (isRouteAllowed(`/leads/${l.id}`, user.role)) {
        out.push({
          id: l.id,
          href: `/leads/${l.id}`,
          group: 'leads',
          primary: `${l.first_name} ${l.last_name}`,
          secondary: l.company_name || l.status || '',
        });
      }
    }
    for (const c of (data.contacts || []).slice(0, 5)) {
      if (isRouteAllowed(`/contacts/${c.id}`, user.role)) {
        out.push({
          id: c.id,
          href: `/contacts/${c.id}`,
          group: 'contacts',
          primary: `${c.first_name} ${c.last_name}`,
          secondary: c.job_title || c.company_name || '',
        });
      }
    }
    for (const co of (data.companies || []).slice(0, 5)) {
      if (isRouteAllowed(`/companies/${co.id}`, user.role)) {
        out.push({
          id: co.id,
          href: `/companies/${co.id}`,
          group: 'companies',
          primary: co.name,
          secondary: co.domain || co.industry || '',
        });
      }
    }
    for (const o of (data.opportunities || []).slice(0, 5)) {
      if (isRouteAllowed(`/opportunities/${o.id}`, user.role)) {
        out.push({
          id: o.id,
          href: `/opportunities/${o.id}`,
          group: 'opportunities',
          primary: o.title,
          secondary: o.stage_name || '',
        });
      }
    }
    return out;
  }, [data, user]);

  useEffect(() => {
    setActiveIdx(0);
  }, [debounced, data]);

  const close = () => onOpenChange(false);

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (flatItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % flatItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === 'Enter' && flatItems[activeIdx]) {
      e.preventDefault();
      router.push(flatItems[activeIdx].href);
      close();
    }
  };

  const renderGroup = (
    group: SearchResultItem['group'],
    title: string,
    Icon: React.ComponentType<{ className?: string; strokeWidth?: number }>
  ) => {
    const items = flatItems.filter((x) => x.group === group);
    if (items.length === 0) return null;
    return (
      <div>
        <div className="px-2.5 py-1.5 text-xs font-medium text-muted flex items-center gap-1.5">
          <Icon className="h-3.5 w-3.5" strokeWidth={1.5} /> {title}
        </div>
        {items.map((item) => {
          const idx = flatItems.indexOf(item);
          const highlighted = idx === activeIdx;
          return (
            <Link
              key={item.id}
              href={item.href}
              onClick={close}
              className={`flex h-9 items-center justify-between rounded-lg px-2.5 transition-colors duration-150 ${
                highlighted ? 'bg-raised text-ink font-medium' : 'hover:bg-raised/60 text-ink'
              }`}
            >
              <span className="font-medium text-ink truncate">{item.primary}</span>
              <span className="text-xs text-muted ml-2 shrink-0">{item.secondary}</span>
            </Link>
          );
        })}
      </div>
    );
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content className="fixed left-1/2 top-20 z-50 w-full max-w-xl -translate-x-1/2 rounded-xl border bg-surface shadow-lg overflow-hidden">
          <Dialog.Title className="sr-only">Search Workspace</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b px-4 py-3">
            <Search className="h-4 w-4 text-muted shrink-0" strokeWidth={1.5} />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onInputKeyDown}
              placeholder="Search leads, contacts, companies, or deals"
              className="w-full bg-transparent text-base text-ink outline-none placeholder:text-muted"
            />
            <kbd className="font-mono rounded border bg-raised px-1.5 py-0.5 text-[11px] text-muted">ESC</kbd>
          </div>

          <div className="max-h-96 overflow-y-auto p-2 text-sm">
            {!debounced && (
              <p className="px-2 py-6 text-center text-muted">
                Type a name, company, or deal title to search (use Up/Down + Enter)
              </p>
            )}
            {isFetching && debounced && (
              <p className="px-2 py-4 text-center text-muted">Searching</p>
            )}
            {data && (
              <div className="space-y-2">
                {renderGroup('leads', 'Leads', UserPlus)}
                {renderGroup('contacts', 'Contacts', Users)}
                {renderGroup('companies', 'Companies', Building2)}
                {renderGroup('opportunities', 'Deals', Briefcase)}
                {flatItems.length === 0 && !isFetching && (
                  <p className="px-2 py-6 text-center text-muted">No matching records found for &ldquo;{debounced}&rdquo;</p>
                )}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
