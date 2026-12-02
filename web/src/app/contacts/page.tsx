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
import { EmptyState, TableSkeleton } from '@/components/StatusChip';

const createSchema = z.object({
  firstName: z.string().min(1, 'First name required'),
  lastName: z.string().min(1, 'Last name required'),
  email: z.string().email('Valid email required').or(z.literal('')).optional(),
  phone: z.string().optional(),
  jobTitle: z.string().optional(),
});

export default function ContactsPage() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [openCreate, setOpenCreate] = useState(false);

  const canViewContacts = !!user && ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'].includes(user.role);

  const { data, isLoading } = useQuery({
    queryKey: ['contacts', user?.id, q],
    queryFn: () => apiFetch(`/contacts${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
    enabled: canViewContacts,
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<z.infer<typeof createSchema>>({ resolver: zodResolver(createSchema) });

  const createMut = useMutation({
    mutationFn: (vals: z.infer<typeof createSchema>) =>
      apiFetch('/contacts', {
        method: 'POST',
        body: JSON.stringify({ ...vals, email: vals.email || null, phone: vals.phone || null }),
      }),
    onSuccess: () => {
      notifySuccess('Contact created');
      setOpenCreate(false);
      reset();
      qc.invalidateQueries({ queryKey: ['contacts'] });
    },
    onError: (e) => notifyError(e),
  });

  const handleExport = async () => {
    try {
      const csv = await apiFetch<string>('/contacts/export');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'contacts.csv';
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
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">Contacts</h1>
        <div className="flex items-center gap-2">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter contacts..."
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
            <Plus className="h-4 w-4" /> New Contact
          </button>
        </div>
      </div>

      {isLoading ? (
        <TableSkeleton />
      ) : items.length === 0 ? (
        <EmptyState message="No contacts visible for your filter." actionLabel="Create Contact" onAction={() => setOpenCreate(true)} />
      ) : (
        <div className="rounded border bg-surface overflow-x-auto max-h-[650px]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-bg border-b text-left text-xs text-muted">
              <tr className="h-9">
                <th className="px-3">Name</th>
                <th className="px-3">Primary Company</th>
                <th className="px-3">Job Title</th>
                <th className="px-3">Email</th>
                <th className="px-3">Phone</th>
                <th className="px-3">Owner</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.map((c: any) => (
                <tr key={c.id} className="h-9 hover:bg-bg/70">
                  <td className="px-3 font-medium">
                    <Link href={`/contacts/${c.id}`} className="text-ink hover:text-accent">
                      {c.first_name} {c.last_name}
                    </Link>
                  </td>
                  <td className="px-3 text-muted">{c.primary_company_name || '—'}</td>
                  <td className="px-3 text-muted">{c.job_title || '—'}</td>
                  <td className="px-3 text-muted">{c.email || '—'}</td>
                  <td className="px-3 text-muted tabular-nums">{c.phone || '—'}</td>
                  <td className="px-3 text-muted">{c.owner_name || '—'}</td>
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
            <Dialog.Title className="text-base font-semibold text-ink">New Contact</Dialog.Title>
            <form onSubmit={handleSubmit((v) => createMut.mutate(v))} className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">First Name</label>
                  <input {...register('firstName')} className="w-full rounded border bg-surface px-2.5 py-1.5 text-base" />
                  {errors.firstName && <p className="text-xs text-lost mt-0.5">{errors.firstName.message}</p>}
                </div>
                <div>
                  <label className="block text-xs font-medium text-muted mb-1">Last Name</label>
                  <input {...register('lastName')} className="w-full rounded border bg-surface px-2.5 py-1.5 text-base" />
                  {errors.lastName && <p className="text-xs text-lost mt-0.5">{errors.lastName.message}</p>}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Email</label>
                <input {...register('email')} className="w-full rounded border bg-surface px-2.5 py-1.5 text-base" />
                {errors.email && <p className="text-xs text-lost mt-0.5">{errors.email.message}</p>}
              </div>
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Phone</label>
                <input {...register('phone')} className="w-full rounded border bg-surface px-2.5 py-1.5 text-base" />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted mb-1">Job Title</label>
                <input {...register('jobTitle')} className="w-full rounded border bg-surface px-2.5 py-1.5 text-base" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setOpenCreate(false)} className="rounded border px-3 py-1.5 text-sm">
                  Cancel
                </button>
                <button type="submit" disabled={createMut.isPending} className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-white">
                  Create Contact
                </button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
