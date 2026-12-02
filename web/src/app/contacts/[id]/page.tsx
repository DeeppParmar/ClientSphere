'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, GitMerge, Building2, Phone } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { ProfileTabs } from '@/components/ProfileTabs';
import { ConflictDialog } from '@/components/ConflictDialog';
import { ConfirmDialog } from '@/components/ConfirmDialog';

export default function ContactDetailPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { user, notifyError, notifySuccess } = useApp();

  const canViewContacts = !!user && ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'].includes(user.role);
  const canManageRelationships = user?.role === 'sales_rep' || user?.role === 'sales_manager' || user?.role === 'marketing_user';
  const canMerge = user?.role === 'sales_rep' || user?.role === 'sales_manager';

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['contact', user?.id, id],
    queryFn: () => apiFetch(`/contacts/${id}`),
    enabled: canViewContacts && !!id,
  });

  const [companyQ, setCompanyQ] = useState('');
  const [contactQ, setContactQ] = useState('');

  const { data: companiesData } = useQuery({
    queryKey: ['companies-picker', user?.id, companyQ],
    queryFn: () => apiFetch(`/companies?limit=25${companyQ.trim() ? `&q=${encodeURIComponent(companyQ.trim())}` : ''}`),
    enabled: canManageRelationships,
  });

  const { data: contactsData } = useQuery({
    queryKey: ['contacts-picker', user?.id, contactQ],
    queryFn: () => apiFetch(`/contacts?limit=25${contactQ.trim() ? `&q=${encodeURIComponent(contactQ.trim())}` : ''}`),
    enabled: canMerge,
  });

  const [form, setForm] = useState({ firstName: '', lastName: '', jobTitle: '' });
  const [conflict, setConflict] = useState<{ version: number; theirs?: Record<string, unknown> } | null>(null);
  const [confirmMergeOpen, setConfirmMergeOpen] = useState(false);
  const [linkCompanyId, setLinkCompanyId] = useState('');
  const [linkRole, setLinkRole] = useState('Advisor');
  const [mergeSourceId, setMergeSourceId] = useState('');

  useEffect(() => {
    if (data?.contact) {
      setForm({
        firstName: data.contact.first_name || '',
        lastName: data.contact.last_name || '',
        jobTitle: data.contact.job_title || '',
      });
    }
  }, [data?.contact]);

  const isDirty = Boolean(
    data?.contact &&
      (form.firstName !== (data.contact.first_name || '') ||
        form.lastName !== (data.contact.last_name || '') ||
        form.jobTitle !== (data.contact.job_title || ''))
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
      const ver = overrideVersion ?? data.contact.version;
      return apiFetch(`/contacts/${id}`, {
        method: 'PATCH',
        headers: { 'If-Match': String(ver) },
        body: JSON.stringify({ ...form, version: ver }),
      });
    },
    onSuccess: () => {
      notifySuccess('Contact updated');
      setConflict(null);
      qc.invalidateQueries({ queryKey: ['contact', id] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409 && err.details?.currentVersion) {
        const cur = err.details.current || {};
        setConflict({
          version: err.details.currentVersion,
          theirs: {
            firstName: cur.first_name,
            lastName: cur.last_name,
            jobTitle: cur.job_title,
          },
        });
        return;
      }
      notifyError(err);
    },
  });

  const linkCompanyMut = useMutation({
    mutationFn: () =>
      apiFetch(`/contacts/${id}/companies`, {
        method: 'POST',
        body: JSON.stringify({ companyId: linkCompanyId, roleTitle: linkRole, isPrimary: false }),
      }),
    onSuccess: () => {
      notifySuccess('Company linked');
      setLinkCompanyId('');
      qc.invalidateQueries({ queryKey: ['contact', id] });
    },
    onError: (e) => notifyError(e),
  });

  const makePrimaryMut = useMutation({
    mutationFn: (companyId: string) =>
      apiFetch(`/contacts/${id}/companies/${companyId}/primary`, { method: 'PATCH' }),
    onSuccess: () => {
      notifySuccess('Primary company updated');
      qc.invalidateQueries({ queryKey: ['contact', id] });
    },
    onError: (e) => notifyError(e),
  });

  const mergeMut = useMutation({
    mutationFn: () =>
      apiFetch(`/contacts/${id}/merge`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `merge-${id}-${mergeSourceId}` },
        body: JSON.stringify({ sourceContactId: mergeSourceId }),
      }),
    onSuccess: () => {
      notifySuccess('Contacts merged cleanly');
      setMergeSourceId('');
      qc.invalidateQueries({ queryKey: ['contact', id] });
    },
    onError: (e) => notifyError(e),
  });

  const clickToCallMut = useMutation({
    mutationFn: () =>
      apiFetch('/integrations/telephony/call', {
        method: 'POST',
        body: JSON.stringify({
          subjectType: 'contact',
          subjectId: id,
          toPhone: data?.contact?.phone || '+14155551000',
        }),
      }),
    onSuccess: () => {
      notifySuccess('[MOCK] Outbound call logged');
      qc.invalidateQueries({ queryKey: ['contact', id] });
    },
    onError: (e) => notifyError(e),
  });

  if (isLoading) return <div className="h-64 rounded border bg-surface animate-pulse" />;
  const contact = data?.contact;
  if (!contact) return <div className="text-sm text-muted">Contact not found (404).</div>;

  const mergeSourceCandidate = (contactsData?.items || []).find((c: any) => c.id === mergeSourceId);

  const relationships = (data?.companies || []).map((co: any) => ({
    id: co.company_id,
    title: co.name,
    subtitle: co.domain || co.industry,
    badge: co.role_title,
    isPrimary: co.is_primary,
    href: `/companies/${co.company_id}`,
    action:
      !co.is_primary && canManageRelationships ? (
        <button
          type="button"
          onClick={() => makePrimaryMut.mutate(co.company_id)}
          className="rounded border px-2 py-0.5 text-xs font-medium text-ink hover:border-accent"
        >
          Make Primary
        </button>
      ) : null,
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border bg-surface p-4">
        <div className="flex items-center gap-3">
          <Link href="/contacts" className="rounded border p-1.5 text-muted hover:text-ink">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-lg font-semibold text-ink">
              {contact.first_name} {contact.last_name}
            </h1>
            <div className="text-xs text-muted">
              {contact.job_title || 'Contact'} • {contact.email || '—'} • {contact.phone || '—'}
            </div>
          </div>
        </div>
        {contact.phone && contact.phone !== '****' && (
          <button
            type="button"
            onClick={() => clickToCallMut.mutate()}
            disabled={clickToCallMut.isPending}
            className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium text-ink hover:border-accent"
          >
            <Phone className="h-3.5 w-3.5" /> MOCK Call Contact
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="space-y-4">
          <div className="rounded border bg-surface p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Details (v{contact.version})</h2>
              {isDirty && <span className="text-[11px] font-medium text-warn">Unsaved edits</span>}
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">First Name</label>
              <input
                value={form.firstName}
                onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
              />
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">Last Name</label>
              <input
                value={form.lastName}
                onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
              />
            </div>
            <div>
              <label className="block text-xs text-muted mb-1">Job Title</label>
              <input
                value={form.jobTitle}
                onChange={(e) => setForm({ ...form, jobTitle: e.target.value })}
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

          {canManageRelationships && (
            <div className="rounded border bg-surface p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
                <Building2 className="h-4 w-4 text-muted" /> Link Company
              </h3>
              <input
                value={companyQ}
                onChange={(e) => setCompanyQ(e.target.value)}
                placeholder="Search companies..."
                className="w-full rounded border bg-bg px-2.5 py-1 text-xs"
              />
              <select
                value={linkCompanyId}
                onChange={(e) => setLinkCompanyId(e.target.value)}
                className="w-full rounded border bg-surface px-2.5 py-1.5 text-sm"
              >
                <option value="">Select company...</option>
                {(companiesData?.items || []).map((c: any) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <input
                value={linkRole}
                onChange={(e) => setLinkRole(e.target.value)}
                placeholder="Role / title"
                className="w-full rounded border bg-surface px-2.5 py-1.5 text-sm"
              />
              <button
                type="button"
                disabled={!linkCompanyId || linkCompanyMut.isPending}
                onClick={() => linkCompanyMut.mutate()}
                className="w-full rounded border px-3 py-1.5 text-sm font-medium text-ink hover:border-accent disabled:opacity-50"
              >
                Add Company Link
              </button>
            </div>
          )}

          {canMerge && (
            <div className="rounded border bg-surface p-4 space-y-2.5">
              <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5">
                <GitMerge className="h-4 w-4 text-muted" /> Merge Duplicate Contact
              </h3>
              <input
                value={contactQ}
                onChange={(e) => setContactQ(e.target.value)}
                placeholder="Search contacts..."
                className="w-full rounded border bg-bg px-2.5 py-1 text-xs"
              />
              <select
                value={mergeSourceId}
                onChange={(e) => setMergeSourceId(e.target.value)}
                className="w-full rounded border bg-surface px-2.5 py-1.5 text-sm"
              >
                <option value="">Select duplicate to merge in...</option>
                {(contactsData?.items || [])
                  .filter((c: any) => c.id !== id)
                  .map((c: any) => (
                    <option key={c.id} value={c.id}>
                      {c.first_name} {c.last_name} ({c.job_title || c.id.slice(0, 8)})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                disabled={!mergeSourceId || mergeMut.isPending}
                onClick={() => setConfirmMergeOpen(true)}
                className="w-full rounded border border-warn/40 px-3 py-1.5 text-sm font-medium text-warn hover:bg-warn/10 disabled:opacity-50"
              >
                Merge Into This Contact
              </button>
            </div>
          )}
        </div>

        <div className="lg:col-span-2">
          <ProfileTabs
            activities={data?.activities || []}
            relationships={relationships}
            opportunities={data?.opportunities || []}
            auditLog={data?.auditLog || []}
            onAddNote={async (subject) => {
              await apiFetch('/activities', {
                method: 'POST',
                body: JSON.stringify({ type: 'note', subject, contactId: id, status: 'completed' }),
              });
              qc.invalidateQueries({ queryKey: ['contact', id] });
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

      <ConfirmDialog
        open={confirmMergeOpen}
        title={`Merge into ${contact.first_name} ${contact.last_name}?`}
        description={`This will move all company links, activities, and opportunities from ${
          mergeSourceCandidate ? `${mergeSourceCandidate.first_name} ${mergeSourceCandidate.last_name}` : mergeSourceId
        } into ${contact.first_name} ${contact.last_name} and archive the source record.`}
        confirmLabel="Confirm Merge"
        destructive
        onConfirm={() => mergeMut.mutate()}
        onClose={() => setConfirmMergeOpen(false)}
      />
    </div>
  );
}
