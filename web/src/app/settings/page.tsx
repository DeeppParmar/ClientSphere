'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Shield, Users } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { StatusChip, EmptyState } from '@/components/StatusChip';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { integrationLabel, roleLabel, roleSummary } from '@/lib/roles';

export default function AdminSettingsPage() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();
  const [newKeyName, setNewKeyName] = useState('');
  const [generatedKey, setGeneratedKey] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<{ id: string; name: string } | null>(null);
  const [statusTarget, setStatusTarget] = useState<{ id: string; fullName: string; nextStatus: 'active' | 'disabled' } | null>(null);

  const isAdmin = user?.role === 'crm_admin';

  const { data: usersData } = useQuery({
    queryKey: ['admin-users', user?.id],
    queryFn: () => apiFetch('/users'),
    enabled: !!user && isAdmin,
  });

  const { data: teamsData } = useQuery({
    queryKey: ['admin-teams', user?.id],
    queryFn: () => apiFetch('/teams'),
    enabled: !!user && isAdmin,
  });

  const { data: policiesData } = useQuery({
    queryKey: ['field-policies', user?.id],
    queryFn: () => apiFetch('/field-policies'),
    enabled: !!user && isAdmin,
  });

  const { data: integrationsData } = useQuery({
    queryKey: ['integrations', user?.id],
    queryFn: () => apiFetch('/integrations'),
    enabled: !!user && isAdmin,
  });

  const { data: auditData } = useQuery({
    queryKey: ['audit-logs', user?.id],
    queryFn: () => apiFetch('/audit-logs'),
    enabled: !!user && isAdmin,
  });

  const { data: accessData } = useQuery({
    queryKey: ['audit-access-logs', user?.id],
    queryFn: () => apiFetch('/audit-access-logs'),
    enabled: !!user && isAdmin,
  });

  const createKeyMut = useMutation({
    mutationFn: () =>
      apiFetch('/integrations/lead-capture-keys', {
        method: 'POST',
        body: JSON.stringify({ name: newKeyName, source: 'web_form' }),
      }),
    onSuccess: (res) => {
      setGeneratedKey(res.apiKey);
      setNewKeyName('');
      notifySuccess('Web form capture key generated');
      qc.invalidateQueries({ queryKey: ['integrations'] });
    },
    onError: (e) => notifyError(e),
  });

  const revokeKeyMut = useMutation({
    mutationFn: (keyId: string) => apiFetch(`/integrations/lead-capture-keys/${keyId}`, { method: 'DELETE' }),
    onSuccess: () => {
      notifySuccess('Capture key revoked');
      qc.invalidateQueries({ queryKey: ['integrations'] });
    },
    onError: (e) => notifyError(e),
  });

  const toggleUserMut = useMutation({
    mutationFn: (vars: { id: string; nextStatus: 'active' | 'disabled' }) =>
      apiFetch(`/users/${vars.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: vars.nextStatus }),
      }),
    onSuccess: () => {
      notifySuccess('Team member status updated');
      qc.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (e) => notifyError(e),
  });

  if (!isAdmin) {
    return (
      <EmptyState message="Workspace administration is restricted to administrators." />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">
          Workspace Administration
        </h1>
        <p className="text-sm text-secondary mt-1">
          Manage team members, field visibility rules, connected services, and security activity logs.
        </p>
      </div>

      {/* 1. Team Members & Teams */}
      <section className="rounded-xl border bg-surface p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-ink flex items-center gap-2">
            <Users className="h-4 w-4 text-muted" strokeWidth={1.5} /> People &amp; Teams
          </h2>
          <div className="flex flex-wrap gap-1.5 text-xs text-secondary">
            {(teamsData?.teams || []).map((t: any) => (
              <span key={t.id} className="rounded-md border bg-raised px-2.5 py-0.5">
                {t.name} ({t.region || 'Global'})
              </span>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto max-h-72">
          <table className="w-full text-sm">
            <thead className="bg-raised border-b text-left text-xs font-medium text-muted">
              <tr className="h-9">
                <th className="px-3">Name</th>
                <th className="px-3">Role &amp; Permissions</th>
                <th className="px-3">Status</th>
                {user?.role === 'crm_admin' && <th className="px-3 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y">
              {(usersData?.users || []).map((u: any) => (
                <tr key={u.id} className="h-11">
                  <td className="px-3">
                    <div className="font-medium text-ink">{u.full_name}</div>
                    <div className="text-xs text-muted">{u.email}</div>
                  </td>
                  <td className="px-3">
                    <div className="text-sm font-medium text-ink">{roleLabel(u.role)}</div>
                    <div className="text-xs text-muted">{roleSummary(u.role)}</div>
                  </td>
                  <td className="px-3"><StatusChip status={u.status || 'active'} /></td>
                  {user?.role === 'crm_admin' && (
                    <td className="px-3 text-right">
                      {u.id !== user.id && (
                        <button
                          type="button"
                          onClick={() =>
                            setStatusTarget({
                              id: u.id,
                              fullName: u.full_name,
                              nextStatus: u.status === 'disabled' ? 'active' : 'disabled',
                            })
                          }
                          className="rounded-lg border px-2.5 py-1 text-xs font-medium text-ink hover:bg-raised"
                        >
                          {u.status === 'disabled' ? 'Reactivate' : 'Deactivate'}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. Connected Services */}
      <section className="rounded-xl border bg-surface p-5 space-y-4">
        <h2 className="text-sm font-medium text-ink">Connected Services</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {(integrationsData?.connections || []).map((conn: any) => {
            const info = integrationLabel(conn.type || conn.provider);
            const isMock = (conn.type || conn.provider) === 'telephony_mock';
            if (!isAdmin) {
    return (
      <EmptyState message="Workspace administration is restricted to administrators." />
    );
  }

  return (
              <div key={conn.id} className="rounded-lg border bg-raised/50 p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-1">
                  <div className="text-sm font-medium text-ink truncate">{info.name}</div>
                  {isMock && (
                    <span className="rounded border border-warn/30 px-1.5 py-0.5 text-[10px] font-medium text-warn">
                      MOCK
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted">{info.note}</p>
                <StatusChip status={conn.status} />
                <div className="text-[11px] text-muted">
                  {conn.last_success_at ? `Last check ${new Date(conn.last_success_at).toLocaleTimeString()}` : 'Not run yet'}
                </div>
                {conn.last_error && <div className="text-[11px] text-lost truncate">{conn.last_error}</div>}
              </div>
            );
          })}
        </div>
      </section>

      {user?.role === 'crm_admin' && (
        <section className="rounded-xl border bg-surface p-5 space-y-3">
          <h2 className="text-sm font-medium text-ink flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-muted" strokeWidth={1.5} /> Website Lead Form Keys
          </h2>
          <div className="flex gap-2 max-w-md">
            <input
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              placeholder="Form name (e.g. Contact Us page)"
              className="flex-1 rounded-lg border bg-surface px-3 py-1.5 text-sm"
            />
            <button
              type="button"
              disabled={!newKeyName.trim() || createKeyMut.isPending}
              onClick={() => createKeyMut.mutate()}
              className="rounded-lg bg-accent px-3.5 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              Generate key
            </button>
          </div>
          {generatedKey && (
            <div className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-xs font-mono">
              Copy now (shown once): <strong>{generatedKey}</strong>
            </div>
          )}
          <div className="divide-y text-sm">
            {(integrationsData?.captureKeys || []).map((k: any) => (
              <div key={k.id} className="py-2 flex items-center justify-between gap-2">
                <span className="font-medium text-ink">{k.name} <span className="font-mono text-xs text-muted">({k.key_prefix}...)</span></span>
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted">{k.source}</span>
                  <button
                    type="button"
                    onClick={() => setRevokeTarget({ id: k.id, name: k.name })}
                    className="rounded-lg border px-2.5 py-1 text-xs font-medium text-lost hover:bg-lost/5"
                  >
                    Revoke
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 3. Role Privacy Rules */}
      <section className="rounded-xl border bg-surface p-5 space-y-3">
        <h2 className="text-sm font-medium text-ink flex items-center gap-2">
          <Shield className="h-4 w-4 text-muted" strokeWidth={1.5} /> Field Privacy Rules by Role
        </h2>
        <div className="overflow-x-auto max-h-64">
          <table className="w-full text-sm">
            <thead className="bg-raised border-b text-left text-xs font-medium text-muted">
              <tr className="h-9">
                <th className="px-3">Record type</th>
                <th className="px-3">Field</th>
                <th className="px-3">Role</th>
                <th className="px-3">Visibility</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(policiesData?.policies || []).map((p: any) => (
                <tr key={p.id} className="h-9">
                  <td className="px-3 capitalize text-ink">{p.entity_type}</td>
                  <td className="px-3 text-secondary">{p.field_name.replace(/_/g, ' ')}</td>
                  <td className="px-3 text-secondary">{roleLabel(p.role)}</td>
                  <td className="px-3"><StatusChip status={p.mode || p.visibility} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Security & Change History (Workspace Admin) */}
      {user?.role === 'crm_admin' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <section className="rounded-xl border bg-surface p-5 space-y-3">
            <h2 className="text-sm font-medium text-ink">Sensitive Data Views &amp; Exports</h2>
            {(accessData?.items || []).length === 0 ? (
              <EmptyState message="No sensitive reads logged yet." />
            ) : (
              <div className="divide-y text-xs max-h-72 overflow-y-auto">
                {(accessData?.items || []).map((a: any) => (
                  <div key={a.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-medium text-ink">{a.actor_name || roleLabel(a.actor_role)}</span>
                      <span className="text-secondary">
                        {' '}viewed {a.entity_type} ({(a.fields_accessed || []).join(', ')})
                      </span>
                    </div>
                    <span className="text-muted tabular-nums">{new Date(a.created_at).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-xl border bg-surface p-5 space-y-3">
            <h2 className="text-sm font-medium text-ink">Record Change History</h2>
            {(auditData?.items || []).length === 0 ? (
              <EmptyState message="No changes recorded yet." />
            ) : (
              <div className="divide-y text-xs max-h-72 overflow-y-auto">
                {(auditData?.items || []).map((a: any) => (
                  <div key={a.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <span className="font-medium text-ink capitalize">{a.action.replace(/_/g, ' ')}</span>
                      <span className="text-secondary"> on {a.entity_type} by {a.actor_name || 'Automation'}</span>
                    </div>
                    <span className="text-muted tabular-nums">{new Date(a.created_at).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        open={revokeTarget !== null}
        title={`Revoke capture key "${revokeTarget?.name}"?`}
        description="External web forms using this key will stop submitting leads immediately."
        confirmLabel="Revoke Key"
        destructive
        onConfirm={() => revokeTarget && revokeKeyMut.mutate(revokeTarget.id)}
        onClose={() => setRevokeTarget(null)}
      />

      <ConfirmDialog
        open={statusTarget !== null}
        title={`${statusTarget?.nextStatus === 'disabled' ? 'Deactivate' : 'Reactivate'} ${statusTarget?.fullName}?`}
        description={
          statusTarget?.nextStatus === 'disabled'
            ? 'This team member will be signed out and blocked from signing back in.'
            : 'This team member will regain workspace access.'
        }
        confirmLabel={statusTarget?.nextStatus === 'disabled' ? 'Deactivate User' : 'Reactivate User'}
        destructive={statusTarget?.nextStatus === 'disabled'}
        onConfirm={() => statusTarget && toggleUserMut.mutate({ id: statusTarget.id, nextStatus: statusTarget.nextStatus })}
        onClose={() => setStatusTarget(null)}
      />
    </div>
  );
}
