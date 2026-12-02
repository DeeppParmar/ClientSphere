'use client';

import React, { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRightLeft } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { StatusChip } from '@/components/StatusChip';
import { ProfileTabs } from '@/components/ProfileTabs';
import { ConflictDialog } from '@/components/ConflictDialog';

export default function LeadDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const { user, notifyError, notifySuccess } = useApp();

  const canViewLeads = !!user && ['sales_rep', 'sales_manager', 'marketing_user'].includes(user.role);
  const canConvert = user?.role === 'sales_rep' || user?.role === 'sales_manager';

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['lead', user?.id, id],
    queryFn: () => apiFetch(`/leads/${id}`),
    enabled: canViewLeads && !!id,
  });

  const [form, setForm] = useState({ firstName: '', lastName: '', companyName: '', jobTitle: '', status: 'new' });
  const [conflict, setConflict] = useState<{ version: number; theirs?: Record<string, unknown> } | null>(null);

  useEffect(() => {
    if (data?.lead) {
      setForm({
        firstName: data.lead.first_name || '',
        lastName: data.lead.last_name || '',
        companyName: data.lead.company_name || '',
        jobTitle: data.lead.job_title || '',
        status: data.lead.status || 'new',
      });
    }
  }, [data?.lead]);

  const isDirty = Boolean(
    data?.lead &&
      (form.firstName !== (data.lead.first_name || '') ||
        form.lastName !== (data.lead.last_name || '') ||
        form.companyName !== (data.lead.company_name || '') ||
        form.jobTitle !== (data.lead.job_title || '') ||
        form.status !== (data.lead.status || 'new'))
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
      const ver = overrideVersion ?? data.lead.version;
      return apiFetch(`/leads/${id}`, {
        method: 'PATCH',
        headers: { 'If-Match': String(ver) },
        body: JSON.stringify({ ...form, version: ver }),
      });
    },
    onSuccess: () => {
      notifySuccess('Lead updated');
      setConflict(null);
      qc.invalidateQueries({ queryKey: ['lead', id] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409 && err.details?.currentVersion) {
        const cur = err.details.current || {};
        setConflict({
          version: err.details.currentVersion,
          theirs: {
            firstName: cur.first_name,
            lastName: cur.last_name,
            companyName: cur.company_name,
            jobTitle: cur.job_title,
            status: cur.status,
          },
        });
        return;
      }
      notifyError(err);
    },
  });

  const convertMut = useMutation({
    mutationFn: () =>
      apiFetch(`/leads/${id}/convert`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `convert-${id}` },
        body: JSON.stringify({ createOpportunity: true }),
      }),
    onSuccess: (res) => {
      notifySuccess('Lead converted to Contact, Company & Opportunity');
      if (res.opportunityId) router.push(`/opportunities/${res.opportunityId}`);
      else qc.invalidateQueries({ queryKey: ['lead', id] });
    },
    onError: (e) => notifyError(e),
  });

  if (isLoading) return <div className="h-64 rounded border bg-surface animate-pulse" />;
  const lead = data?.lead;
  if (!lead) return <div className="text-sm text-muted">Lead not found (404).</div>;

  const relationships = [
    ...(lead.converted_contact_id
      ? [{ id: lead.converted_contact_id, title: 'Converted Contact', href: `/contacts/${lead.converted_contact_id}`, badge: 'Contact' }]
      : []),
    ...(lead.converted_company_id
      ? [{ id: lead.converted_company_id, title: 'Converted Company', href: `/companies/${lead.converted_company_id}`, badge: 'Company' }]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border bg-surface p-4">
        <div className="flex items-center gap-3">
          <Link href="/leads" className="rounded border p-1.5 text-muted hover:text-ink">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-lg font-semibold text-ink">
              {lead.first_name} {lead.last_name}
            </h1>
            <div className="flex items-center gap-2 text-xs text-muted">
              <span>{lead.company_name || 'No company'}</span>
              <span>•</span>
              <span>Score: {lead.score}</span>
              <StatusChip status={lead.status} />
            </div>
          </div>
        </div>
        {lead.status !== 'converted' && (user?.role === 'sales_rep' || user?.role === 'sales_manager') && (
          <button
            type="button"
            onClick={() => convertMut.mutate()}
            disabled={convertMut.isPending}
            className="inline-flex items-center gap-1.5 rounded bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
          >
            <ArrowRightLeft className="h-4 w-4" />
            {convertMut.isPending ? 'Converting...' : 'Convert Lead'}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded border bg-surface p-4 space-y-3 h-fit">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink">Details (v{lead.version})</h2>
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
            <label className="block text-xs text-muted mb-1">Company</label>
            <input
              value={form.companyName}
              onChange={(e) => setForm({ ...form, companyName: e.target.value })}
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
          <div>
            <label className="block text-xs text-muted mb-1">Status</label>
            <select
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
              className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
              disabled={lead.status === 'converted'}
            >
              <option value="new">new</option>
              <option value="contacted">contacted</option>
              <option value="qualified">qualified</option>
              <option value="disqualified">disqualified</option>
              {lead.status === 'converted' && <option value="converted">converted</option>}
            </select>
          </div>
          <div className="text-xs text-muted pt-1">
            <div>Email: {lead.email || '—'}</div>
            <div>Phone: {lead.phone || '—'}</div>
          </div>
          <button
            type="button"
            onClick={() => saveMut.mutate(undefined)}
            disabled={saveMut.isPending}
            className="w-full rounded bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
          >
            {saveMut.isPending ? 'Saving...' : 'Save Changes'}
          </button>
        </div>

        <div className="lg:col-span-2">
          <ProfileTabs
            activities={data?.activities || []}
            relationships={relationships}
            opportunities={
              canConvert && lead.converted_opportunity_id
                ? [{ id: lead.converted_opportunity_id, title: 'Converted Opportunity', amount: '0.00', role: 'Converted' }]
                : []
            }
            auditLog={data?.auditLog || []}
            onAddNote={async (subject) => {
              await apiFetch('/activities', {
                method: 'POST',
                body: JSON.stringify({ type: 'note', subject, leadId: id, status: 'completed' }),
              });
              qc.invalidateQueries({ queryKey: ['lead', id] });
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
