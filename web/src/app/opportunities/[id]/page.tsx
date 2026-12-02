'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, UserPlus, Trash2 } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { formatMoney, StatusChip } from '@/components/StatusChip';
import { ProfileTabs } from '@/components/ProfileTabs';
import { ConflictDialog } from '@/components/ConflictDialog';
import { roleLabel } from '@/lib/roles';

export default function OpportunityDetailPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { user, notifyError, notifySuccess } = useApp();
  const canViewOpp = !!user && (user.role === 'sales_rep' || user.role === 'sales_manager');

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['opportunity', user?.id, id],
    queryFn: () => apiFetch(`/opportunities/${id}`),
    enabled: canViewOpp && !!id,
  });

  const { data: usersData } = useQuery({
    queryKey: ['org-users', user?.id],
    queryFn: () => apiFetch('/users'),
    enabled: canViewOpp,
  });

  const [form, setForm] = useState({ title: '', amount: '0.00', closeDate: '' });
  const [conflict, setConflict] = useState<{ version: number; theirs?: Record<string, unknown> } | null>(null);
  const [collabUserId, setCollabUserId] = useState('');

  useEffect(() => {
    if (data?.opportunity) {
      setForm({
        title: data.opportunity.title || '',
        amount: String(data.opportunity.amount || '0.00'),
        closeDate: data.opportunity.close_date ? String(data.opportunity.close_date).slice(0, 10) : '',
      });
    }
  }, [data?.opportunity]);

  const isDirty = Boolean(
    data?.opportunity &&
      (form.title !== (data.opportunity.title || '') ||
        form.amount !== String(data.opportunity.amount || '0.00') ||
        form.closeDate !== (data.opportunity.close_date ? String(data.opportunity.close_date).slice(0, 10) : ''))
  );

  useEffect(() => {
    if (!isDirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [isDirty]);

  const saveMut = useMutation({
    mutationFn: async (overrideVersion?: number) => {
      const ver = overrideVersion ?? data.opportunity.version;
      return apiFetch(`/opportunities/${id}`, {
        method: 'PATCH',
        headers: { 'If-Match': String(ver) },
        body: JSON.stringify({
          title: form.title,
          amount: form.amount,
          closeDate: form.closeDate || null,
          version: ver,
        }),
      });
    },
    onSuccess: () => {
      notifySuccess('Opportunity updated');
      setConflict(null);
      qc.invalidateQueries({ queryKey: ['opportunity', id] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409 && err.details?.currentVersion) {
        const cur = err.details.current || {};
        setConflict({
          version: err.details.currentVersion,
          theirs: {
            title: cur.title,
            amount: String(cur.amount ?? ''),
            closeDate: cur.close_date ? String(cur.close_date).slice(0, 10) : '',
          },
        });
        return;
      }
      notifyError(err);
    },
  });

  const stageMut = useMutation({
    mutationFn: (tr: any) =>
      apiFetch(`/opportunities/${id}/stage`, {
        method: 'POST',
        headers: { 'If-Match': String(data.opportunity.version) },
        body: JSON.stringify({
          toStageId: tr.to_stage_id,
          version: data.opportunity.version,
          amount: tr.is_won ? form.amount : undefined,
          closeDate: tr.is_won ? form.closeDate || new Date().toISOString().slice(0, 10) : undefined,
          lostReason: tr.is_lost ? 'Closed via deal detail' : undefined,
        }),
      }),
    onSuccess: () => {
      notifySuccess('Stage transitioned');
      qc.invalidateQueries({ queryKey: ['opportunity', id] });
    },
    onError: (e) => notifyError(e),
  });

  const addCollabMut = useMutation({
    mutationFn: () =>
      apiFetch(`/opportunities/${id}/collaborators`, {
        method: 'POST',
        body: JSON.stringify({ userId: collabUserId, role: 'collaborator' }),
      }),
    onSuccess: () => {
      notifySuccess('Collaborator added');
      setCollabUserId('');
      qc.invalidateQueries({ queryKey: ['opportunity', id] });
    },
    onError: (e) => notifyError(e),
  });

  const removeCollabMut = useMutation({
    mutationFn: (userId: string) =>
      apiFetch(`/opportunities/${id}/collaborators/${userId}`, { method: 'DELETE' }),
    onSuccess: () => {
      notifySuccess('Collaborator removed');
      qc.invalidateQueries({ queryKey: ['opportunity', id] });
    },
    onError: (e) => notifyError(e),
  });

  if (isLoading) return <div className="h-64 rounded border bg-surface animate-pulse" />;
  const opp = data?.opportunity;
  if (!opp) return <div className="text-sm text-muted">Opportunity not found (404).</div>;

  const relationships = (data?.contacts || []).map((c: any) => ({
    id: c.id,
    title: `${c.first_name} ${c.last_name}`,
    subtitle: c.email,
    badge: c.role,
    href: `/contacts/${c.id}`,
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border bg-surface p-4">
        <div className="flex items-center gap-3">
          <Link href="/pipeline" className="rounded border p-1.5 text-muted hover:text-ink">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-lg font-semibold text-ink">{opp.title}</h1>
            <div className="flex items-center gap-2 text-xs text-muted">
              <span>{opp.company_name}</span>
              <span>•</span>
              <span className="tabular-nums font-medium text-ink">{formatMoney(opp.amount)}</span>
              <StatusChip status={opp.stage_name} />
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(data?.allowedTransitions || [])
            .filter((tr: any) => !tr.requires_manager || user?.role === 'sales_manager')
            .map((tr: any) => (
              <button
                key={tr.to_stage_id}
                type="button"
                onClick={() => stageMut.mutate(tr)}
                className="rounded-lg border px-2.5 py-1 text-xs font-medium text-ink hover:border-accent"
              >
                Move → {tr.to_stage_name}
                {tr.requires_manager ? ' (Manager)' : ''}
              </button>
            ))}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="space-y-4">
          <div className="rounded border bg-surface p-4 space-y-3">
            <h2 className="text-sm font-semibold text-ink">Deal Fields (v{opp.version})</h2>
            <div>
              <label className="block text-xs text-muted mb-1">Title</label>
              <input
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
              />
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">Amount (USD)</label>
              <input
                value={form.amount}
                onChange={(e) => setForm({ ...form, amount: e.target.value })}
                className="w-full rounded border bg-surface px-2.5 py-1.5 text-base tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">Close Date</label>
              <input
                type="date"
                value={form.closeDate}
                onChange={(e) => setForm({ ...form, closeDate: e.target.value })}
                className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
              />
            </div>
            <button
              type="button"
              onClick={() => saveMut.mutate(undefined)}
              className="w-full rounded bg-accent px-3 py-1.5 text-sm font-medium text-white"
            >
              Save Changes
            </button>
          </div>

          <div className="rounded border bg-surface p-4 space-y-3">
            <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
              <UserPlus className="h-4 w-4 text-muted" /> Collaborators
            </h3>
            <div className="divide-y text-sm">
              {(data?.collaborators || []).map((co: any) => (
                <div key={co.user_id} className="flex items-center justify-between py-1.5">
                  <div>
                    <div className="font-medium text-ink">{co.full_name}</div>
                    <div className="text-xs text-muted">{roleLabel(co.role)}</div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${co.full_name}`}
                    onClick={() => removeCollabMut.mutate(co.user_id)}
                    className="rounded p-1 text-muted hover:text-lost"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <select
                value={collabUserId}
                onChange={(e) => setCollabUserId(e.target.value)}
                className="flex-1 rounded-lg border bg-surface px-2 py-1.5 text-sm"
              >
                <option value="">Add teammate...</option>
                {(usersData?.users || []).map((u: any) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} ({roleLabel(u.role, true)})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!collabUserId || addCollabMut.isPending}
                onClick={() => addCollabMut.mutate()}
                className="rounded border px-2.5 py-1 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
              >
                Add
              </button>
            </div>
          </div>

          <div className="rounded border bg-surface p-4 space-y-2">
            <h3 className="text-sm font-semibold text-ink">Stage History</h3>
            <div className="divide-y text-xs">
              {(data?.stageHistory || []).map((h: any) => (
                <div key={h.id} className="py-1.5">
                  <div className="font-medium text-ink">
                    {h.from_stage_name || 'Created'} → {h.to_stage_name}
                  </div>
                  <div className="text-muted">
                    {h.changed_by_name} • {new Date(h.changed_at).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-2">
          <ProfileTabs
            activities={data?.activities || []}
            relationships={relationships}
            opportunities={[{ id: opp.id, title: opp.title, amount: opp.amount, stage_name: opp.stage_name }]}
            auditLog={data?.auditLog || []}
            onAddNote={async (subject) => {
              await apiFetch('/activities', {
                method: 'POST',
                body: JSON.stringify({ type: 'note', subject, opportunityId: id, status: 'completed' }),
              });
              qc.invalidateQueries({ queryKey: ['opportunity', id] });
            }}
          />
        </div>
      </div>

      <ConflictDialog
        open={conflict !== null}
        currentVersion={conflict?.version || 1}
        mine={form}
        theirs={conflict?.theirs}
        onKeepMine={() => conflict && saveMut.mutate(conflict.version)}
        onTakeTheirs={() => {
          setConflict(null);
          refetch();
        }}
        onClose={() => setConflict(null)}
      />
    </div>
  );
}
