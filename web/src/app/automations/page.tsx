'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, RotateCcw, Plus } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { EmptyState, StatusChip } from '@/components/StatusChip';

export default function AutomationsPage() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [triggerType, setTriggerType] = useState('record_created');
  const [entityType, setEntityType] = useState('lead');
  const [subject, setSubject] = useState('Follow up with customer');

  const canViewAutomations = !!user && ['sales_rep', 'sales_manager', 'crm_admin'].includes(user.role);

  const { data: rulesData } = useQuery({
    queryKey: ['automation-rules', user?.id],
    queryFn: () => apiFetch('/automations'),
    enabled: canViewAutomations,
  });

  const { data: runsData } = useQuery({
    queryKey: ['automation-runs', user?.id],
    queryFn: () => apiFetch('/automations/runs'),
    enabled: canViewAutomations,
  });

  const { data: deadData } = useQuery({
    queryKey: ['automation-dead-letters', user?.id],
    queryFn: () => apiFetch('/automations/dead-letters'),
    enabled: canViewAutomations && (user?.role === 'crm_admin' || user?.role === 'sales_manager'),
  });

  const createRuleMut = useMutation({
    mutationFn: () =>
      apiFetch('/automations', {
        method: 'POST',
        body: JSON.stringify({
          name,
          triggerType,
          entityType,
          conditions: { op: 'AND', rules: [] },
          actions: [{ type: 'create_task', subject }],
        }),
      }),
    onSuccess: () => {
      notifySuccess('Workflow rule created');
      setName('');
      qc.invalidateQueries({ queryKey: ['automation-rules'] });
    },
    onError: (e) => notifyError(e),
  });

  const sweepMut = useMutation({
    mutationFn: () => apiFetch('/automations/process-outbox', { method: 'POST' }),
    onSuccess: (res) => {
      notifySuccess(`Processed ${res.processed} queued events (${res.runsCreated} workflows started)`);
      qc.invalidateQueries({ queryKey: ['automation-runs'] });
      qc.invalidateQueries({ queryKey: ['automation-dead-letters'] });
    },
    onError: (e) => notifyError(e),
  });

  const replayMut = useMutation({
    mutationFn: (stepId: string) => apiFetch(`/automations/steps/${stepId}/replay`, { method: 'POST' }),
    onSuccess: () => {
      notifySuccess('Step retried');
      qc.invalidateQueries({ queryKey: ['automation-runs'] });
      qc.invalidateQueries({ queryKey: ['automation-dead-letters'] });
    },
    onError: (e) => notifyError(e),
  });

  const friendlyTrigger: Record<string, string> = {
    record_created: 'When created',
    stage_changed: 'When deal stage changes',
    field_changed: 'When field updates',
    task_overdue: 'When task is overdue',
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">Workflows</h1>
          <p className="text-sm text-secondary mt-1">
            Automated follow-ups with built-in loop protection, hourly safety limits, and manual retries.
          </p>
        </div>
        <button
          type="button"
          onClick={() => sweepMut.mutate()}
          disabled={sweepMut.isPending}
          className="inline-flex items-center gap-1.5 rounded-lg border bg-surface px-3.5 py-2 text-sm font-medium text-ink hover:bg-raised transition-colors duration-150"
        >
          <Play className="h-4 w-4 text-muted" strokeWidth={1.5} /> Run pending workflows
        </button>
      </div>

      {(user?.role === 'crm_admin' || user?.role === 'sales_manager') && (
        <section className="rounded-xl border bg-surface p-5 space-y-3">
          <h2 className="text-sm font-medium text-ink">New Follow-Up Rule</h2>
          <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Rule name"
              className="rounded-lg border bg-surface px-3 py-1.5 text-sm sm:col-span-2"
            />
            <select
              value={triggerType}
              onChange={(e) => setTriggerType(e.target.value)}
              className="rounded-lg border bg-surface px-2.5 py-1.5 text-sm"
            >
              <option value="record_created">When created</option>
              <option value="stage_changed">When stage changes</option>
              <option value="field_changed">When field changes</option>
              <option value="task_overdue">When task is overdue</option>
            </select>
            <select
              value={entityType}
              onChange={(e) => setEntityType(e.target.value)}
              className="rounded-lg border bg-surface px-2.5 py-1.5 text-sm"
            >
              <option value="lead">Lead</option>
              <option value="opportunity">Deal</option>
              <option value="contact">Contact</option>
              <option value="activity">Task</option>
            </select>
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Task subject"
              className="rounded-lg border bg-surface px-3 py-1.5 text-sm"
            />
            <button
              type="button"
              disabled={!name.trim() || createRuleMut.isPending}
              onClick={() => createRuleMut.mutate()}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              <Plus className="h-4 w-4" strokeWidth={1.5} /> Add rule
            </button>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl border bg-surface p-5 space-y-3">
          <h2 className="text-sm font-medium text-ink">Active Rules</h2>
          {(rulesData?.items || []).length === 0 ? (
            <EmptyState message="No workflow rules configured." />
          ) : (
            <div className="divide-y text-sm">
              {(rulesData?.items || []).map((r: any) => (
                <div key={r.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium text-ink">{r.name}</div>
                    <div className="text-xs text-muted mt-0.5">
                      {friendlyTrigger[r.trigger_type] || r.trigger_type} · max {r.rate_limit_per_hour}/hr
                    </div>
                  </div>
                  <StatusChip status={r.is_active ? 'active' : r.disabled_reason || 'disabled'} />
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border bg-surface p-5 space-y-3">
          <h2 className="text-sm font-medium text-ink">Actions Needing Retry</h2>
          {(deadData?.items || []).length === 0 ? (
            <EmptyState message="All automated steps succeeded." />
          ) : (
            <div className="divide-y text-sm">
              {(deadData?.items || []).map((s: any) => (
                <div key={s.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-ink capitalize">
                      {s.action_type.replace(/_/g, ' ')} ({s.attempts} attempts)
                    </div>
                    <div className="text-xs text-lost truncate">{s.last_error}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => replayMut.mutate(s.id)}
                    className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium text-ink hover:bg-raised shrink-0"
                  >
                    <RotateCcw className="h-3 w-3" strokeWidth={1.5} /> Retry
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="rounded-xl border bg-surface p-5 space-y-3">
        <h2 className="text-sm font-medium text-ink">Recent Workflow Runs</h2>
        {(runsData?.runs || []).length === 0 ? (
          <EmptyState message="No workflow runs recorded yet." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-raised border-b text-left text-xs font-medium text-muted">
                <tr className="h-9">
                  <th className="px-3">Rule</th>
                  <th className="px-3">Record</th>
                  <th className="px-3">Status</th>
                  <th className="px-3">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(runsData?.runs || []).map((run: any) => (
                  <tr key={run.id} className="h-10">
                    <td className="px-3 font-medium text-ink">{run.rule_name}</td>
                    <td className="px-3 text-secondary capitalize">{run.record_type}</td>
                    <td className="px-3"><StatusChip status={run.status} /></td>
                    <td className="px-3 text-xs text-muted tabular-nums">
                      {new Date(run.started_at).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
