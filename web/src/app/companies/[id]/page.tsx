'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { ProfileTabs } from '@/components/ProfileTabs';
import { ConflictDialog } from '@/components/ConflictDialog';

export default function CompanyDetailPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { user, notifyError, notifySuccess } = useApp();
  const canViewCompanies = !!user && ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'].includes(user.role);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['company', user?.id, id],
    queryFn: () => apiFetch(`/companies/${id}`),
    enabled: canViewCompanies && !!id,
  });

  const [form, setForm] = useState({ name: '', domain: '', industry: '' });
  const [conflictVer, setConflictVer] = useState<number | null>(null);

  useEffect(() => {
    if (data?.company) {
      setForm({
        name: data.company.name || '',
        domain: data.company.domain || '',
        industry: data.company.industry || '',
      });
    }
  }, [data?.company]);

  const saveMut = useMutation({
    mutationFn: async (overrideVersion?: number) => {
      const ver = overrideVersion ?? data.company.version;
      return apiFetch(`/companies/${id}`, {
        method: 'PATCH',
        headers: { 'If-Match': String(ver) },
        body: JSON.stringify({ ...form, version: ver }),
      });
    },
    onSuccess: () => {
      notifySuccess('Company updated');
      setConflictVer(null);
      qc.invalidateQueries({ queryKey: ['company', id] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409 && err.details?.currentVersion) {
        setConflictVer(err.details.currentVersion);
        return;
      }
      notifyError(err);
    },
  });

  if (isLoading) return <div className="h-64 rounded border bg-surface animate-pulse" />;
  const company = data?.company;
  if (!company) return <div className="text-sm text-muted">Company not found (404).</div>;

  const relationships = (data?.contacts || []).map((ct: any) => ({
    id: ct.id,
    title: `${ct.first_name} ${ct.last_name}`,
    subtitle: ct.email || ct.phone,
    badge: ct.role_title,
    isPrimary: ct.is_primary,
    href: `/contacts/${ct.id}`,
  }));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded border bg-surface p-4">
        <Link href="/companies" className="rounded border p-1.5 text-muted hover:text-ink">
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div>
          <h1 className="text-lg font-semibold text-ink">{company.name}</h1>
          <div className="text-xs text-muted">
            {company.domain || 'No domain'} • {company.industry || 'Industry unset'}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded border bg-surface p-4 space-y-3 h-fit">
          <h2 className="text-sm font-semibold text-ink">Details (v{company.version})</h2>
          <div>
            <label className="block text-xs text-muted mb-1">Name</label>
            <input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
            />
          </div>
          <div>
            <label className="block text-xs text-muted mb-1">Domain</label>
            <input
              value={form.domain}
              onChange={(e) => setForm({ ...form, domain: e.target.value })}
              className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
            />
          </div>
          <div>
            <label className="block text-xs text-muted mb-1">Industry</label>
            <input
              value={form.industry}
              onChange={(e) => setForm({ ...form, industry: e.target.value })}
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

        <div className="lg:col-span-2">
          <ProfileTabs
            activities={data?.activities || []}
            relationships={relationships}
            opportunities={data?.opportunities || []}
            auditLog={data?.auditLog || []}
            onAddNote={async (subject) => {
              await apiFetch('/activities', {
                method: 'POST',
                body: JSON.stringify({ type: 'note', subject, companyId: id, status: 'completed' }),
              });
              qc.invalidateQueries({ queryKey: ['company', id] });
            }}
          />
        </div>
      </div>

      <ConflictDialog
        open={conflictVer !== null}
        currentVersion={conflictVer || 1}
        onKeepMine={() => conflictVer && saveMut.mutate(conflictVer)}
        onTakeTheirs={() => {
          setConflictVer(null);
          refetch();
        }}
        onClose={() => setConflictVer(null)}
      />
    </div>
  );
}
