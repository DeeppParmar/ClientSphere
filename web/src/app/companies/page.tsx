'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import * as Dialog from '@radix-ui/react-dialog';
import { Download, Plus } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { EmptyState, formatMoney, TableSkeleton } from '@/components/StatusChip';

const createSchema = z.object({
  name: z.string().min(1, 'Company name required'),
  domain: z.string().optional(),
  industry: z.string().optional(),
  annualRevenue: z.string().optional(),
});

export default function CompaniesPage() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [openCreate, setOpenCreate] = useState(false);

  const canViewCompanies = !!user && ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'].includes(user.role);

  const { data, isLoading } = useQuery({
    queryKey: ['companies', user?.id, q],
    queryFn: () => apiFetch(`/companies${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
    enabled: canViewCompanies,
  });

  const { register, handleSubmit, reset, formState: { errors } } = useForm<z.infer<typeof createSchema>>({
    resolver: zodResolver(createSchema),
  });

  const createMut = useMutation({
    mutationFn: (vals: z.infer<typeof createSchema>) =>
      apiFetch('/companies', {
        method: 'POST',
        body: JSON.stringify({
          ...vals,
          domain: vals.domain || null,
          annualRevenue: vals.annualRevenue || null,
        }),
      }),
    onSuccess: () => {
      notifySuccess('Company created');
      setOpenCreate(false);
      reset();
      qc.invalidateQueries({ queryKey: ['companies'] });
    },
    onError: (e) => notifyError(e),
  });

  const handleExport = async () => {
    try {
      const csv = await apiFetch<string>('/companies/export');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'companies.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      notifyError(e);
    }
  };

  const items = data?.items || [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">Companies</h1>
        <div className="flex items-center gap-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter companies..."
            className="rounded-lg border bg-surface px-3 py-1.5 text-sm text-ink w-56"
          />
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-lg border bg-surface px-3 py-1.5 text-sm font-medium text-ink hover:bg-bg"
          >
            <Download className="h-4 w-4" /> Export CSV
          </button>
          <button
            type="button"
            onClick={() => setOpenCreate(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
          >
            <Plus className="h-4 w-4" /> New Company
          </button>
        </div>
      </div>

      {isLoading ? (
        <TableSkeleton />
      ) : items.length === 0 ? (
        <EmptyState message="No companies visible." actionLabel="Create Company" onAction={() => setOpenCreate(true)} />
      ) : (
        <div className="rounded border bg-surface overflow-x-auto max-h-[650px]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-bg border-b text-left text-xs text-muted">
              <tr className="h-9">
                <th className="px-3">Name</th>
                <th className="px-3">Domain</th>
                <th className="px-3">Industry</th>
                <th className="px-3 text-right">Employees</th>
                <th className="px-3 text-right">Annual Revenue</th>
                <th className="px-3">Owner</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.map((co: any) => (
                <tr key={co.id} className="h-9 hover:bg-bg/70">
                  <td className="px-3 font-medium">
                    <Link href={`/companies/${co.id}`} className="text-ink hover:text-accent">
                      {co.name}
                    </Link>
                  </td>
                  <td className="px-3 text-muted">{co.domain || '—'}</td>
                  <td className="px-3 text-muted">{co.industry || '—'}</td>
                  <td className="px-3 text-right tabular-nums text-muted">{co.employee_count ?? '—'}</td>
                  <td className="px-3 text-right tabular-nums">{co.annual_revenue ? formatMoney(co.annual_revenue) : '—'}</td>
                  <td className="px-3 text-muted">{co.owner_name || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog.Root open={openCreate} onOpenChange={setOpenCreate}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded border bg-surface p-5 shadow-xl">
            <Dialog.Title className="text-base font-semibold text-ink">New Company</Dialog.Title>
            <form onSubmit={handleSubmit((v) => createMut.mutate(v))} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Company Name</label>
                <input {...register('name')} className="w-full rounded border bg-surface px-2.5 py-1.5 text-base" />
                {errors.name && <p className="text-xs text-lost mt-0.5">{errors.name.message}</p>}
              </div>
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Domain</label>
                <input {...register('domain')} placeholder="acme.example.com" className="w-full rounded border bg-surface px-2.5 py-1.5 text-base" />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Industry</label>
                <input {...register('industry')} className="w-full rounded border bg-surface px-2.5 py-1.5 text-base" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setOpenCreate(false)} className="rounded border px-3 py-1.5 text-sm">
                  Cancel
                </button>
                <button type="submit" disabled={createMut.isPending} className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-white">
                  Create Company
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
