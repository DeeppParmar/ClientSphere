'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, Plus } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { EmptyState, StatusChip, TableSkeleton } from '@/components/StatusChip';

const TYPES = ['all', 'task', 'call', 'email', 'meeting', 'note'];

export default function ActivitiesPage() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();
  const [typeFilter, setTypeFilter] = useState('all');
  const [openCreate, setOpenCreate] = useState(false);
  const [form, setForm] = useState({
    type: 'task',
    subject: '',
    body: '',
    contactId: '',
    dueAt: new Date(Date.now() + 3600000).toISOString().slice(0, 16),
    sendInvite: false,
  });

  const canViewActivities = !!user && ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'].includes(user.role);

  const { data, isLoading } = useQuery({
    queryKey: ['activities', user?.id, typeFilter],
    queryFn: () => apiFetch(`/activities${typeFilter !== 'all' ? `?type=${typeFilter}` : ''}`),
    enabled: canViewActivities,
  });

  const { data: contactsData } = useQuery({
    queryKey: ['contacts-picker', user?.id],
    queryFn: () => apiFetch('/contacts?limit=50'),
    enabled: canViewActivities,
  });

  const completeMut = useMutation({
    mutationFn: (a: any) =>
      apiFetch(`/activities/${a.id}`, {
        method: 'PATCH',
        headers: { 'If-Match': String(a.version || 1) },
        body: JSON.stringify({ status: 'completed', version: a.version || 1 }),
      }),
    onSuccess: () => {
      notifySuccess('Activity completed');
      qc.invalidateQueries({ queryKey: ['activities'] });
    },
    onError: (e) => notifyError(e),
  });

  const createMut = useMutation({
    mutationFn: () =>
      apiFetch('/activities', {
        method: 'POST',
        body: JSON.stringify({
          type: form.type,
          subject: form.subject,
          body: form.body,
          contactId: form.contactId,
          dueAt: form.dueAt ? new Date(form.dueAt).toISOString() : null,
          status: form.type === 'task' || form.type === 'meeting' ? 'open' : 'completed',
          sendInvite: form.sendInvite,
        }),
      }),
    onSuccess: (res) => {
      const msg = res?.emailDelivery?.status === 'SKIPPED_NO_CONSENT'
        ? 'Activity logged (email skipped: no consent)'
        : 'Activity logged';
      notifySuccess(msg);
      setOpenCreate(false);
      setForm({ ...form, subject: '', body: '' });
      qc.invalidateQueries({ queryKey: ['activities'] });
    },
    onError: (e) => notifyError(e),
  });

  const items = data?.items || [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">Activities &amp; Tasks</h1>
        <button
          type="button"
          onClick={() => setOpenCreate(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white"
        >
          <Plus className="h-4 w-4" /> Log Activity
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {TYPES.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTypeFilter(t)}
            className={`rounded border px-2.5 py-1 text-xs font-medium capitalize ${
              typeFilter === t ? 'border-accent bg-accent/10 text-accent' : 'bg-surface text-muted hover:text-ink'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {isLoading ? (
        <TableSkeleton />
      ) : items.length === 0 ? (
        <EmptyState message="No activities recorded for this filter." actionLabel="Log Activity" onAction={() => setOpenCreate(true)} />
      ) : (
        <div className="rounded border bg-surface overflow-x-auto max-h-[650px]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-bg border-b text-left text-xs text-muted">
              <tr className="h-9">
                <th className="px-3">Type</th>
                <th className="px-3">Subject</th>
                <th className="px-3">Status</th>
                <th className="px-3">Due</th>
                <th className="px-3">Owner</th>
                <th className="px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.map((a: any) => (
                <tr key={a.id} className="h-9 hover:bg-bg/70">
                  <td className="px-3"><StatusChip status={a.type} /></td>
                  <td className="px-3 font-medium text-ink">{a.subject}</td>
                  <td className="px-3"><StatusChip status={a.status} /></td>
                  <td className="px-3 text-muted tabular-nums text-xs">
                    {a.due_at ? new Date(a.due_at).toLocaleString() : '—'}
                  </td>
                  <td className="px-3 text-muted">{a.owner_name || '—'}</td>
                  <td className="px-3 text-right">
                    {a.status === 'open' && (
                      <button
                        type="button"
                        onClick={() => completeMut.mutate(a)}
                        className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs hover:border-won hover:text-won"
                      >
                        <Check className="h-3 w-3" /> Complete
                      </button>
                    )}
                  </td>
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
            <Dialog.Title className="text-base font-semibold text-ink">Log Activity</Dialog.Title>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Type</label>
                <select
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value })}
                  className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                >
                  <option value="task">task</option>
                  <option value="call">call</option>
                  <option value="email">email</option>
                  <option value="meeting">meeting</option>
                  <option value="note">note</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Contact</label>
                <select
                  value={form.contactId}
                  onChange={(e) => setForm({ ...form, contactId: e.target.value })}
                  className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                >
                  <option value="">Select contact...</option>
                  {(contactsData?.items || []).map((c: any) => (
                    <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Subject</label>
                <input
                  value={form.subject}
                  onChange={(e) => setForm({ ...form, subject: e.target.value })}
                  className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Due / Start Time</label>
                <input
                  type="datetime-local"
                  value={form.dueAt}
                  onChange={(e) => setForm({ ...form, dueAt: e.target.value })}
                  className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                />
              </div>
              {form.type === 'meeting' && (
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={form.sendInvite}
                    onChange={(e) => setForm({ ...form, sendInvite: e.target.checked })}
                  />
                  Send .ics calendar invite via sandbox email
                </label>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setOpenCreate(false)} className="rounded border px-3 py-1.5 text-sm">
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!form.subject || !form.contactId || createMut.isPending}
                  onClick={() => createMut.mutate()}
                  className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                >
                  Save Activity
                </button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
