'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import * as Popover from '@radix-ui/react-popover';
import { Check, Table2, AreaChart as AreaIcon, Info, Clock, ArrowRight } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { formatMoney, formatCompactMoney, StatusChip, EmptyState } from '@/components/StatusChip';
import { formatShortPeriod, roleLabel, roleSummary } from '@/lib/roles';

function FormulaInfo({ title, formula }: { title: string; formula: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={`Explain ${title}`}
          className="rounded p-1 text-muted hover:text-ink transition-colors duration-150"
        >
          <Info className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} className="z-50 w-64 rounded-xl border bg-surface p-3 shadow-md text-xs">
          <div className="font-medium text-ink mb-1">{title}</div>
          <p className="text-secondary leading-relaxed">{formula}</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ForecastTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  if (!row) return null;
  return (
    <div className="rounded-xl border bg-surface p-3 shadow-md text-xs space-y-1.5 min-w-[190px]">
      <div className="font-medium text-ink">{row.label}</div>
      <div className="flex justify-between gap-4 text-secondary">
        <span>Weighted forecast</span>
        <span className="font-mono tabular-nums font-medium text-accent">{formatMoney(row.weighted_amount)}</span>
      </div>
      <div className="flex justify-between gap-4 text-secondary">
        <span>Best case</span>
        <span className="font-mono tabular-nums text-ink">{formatMoney(row.best_case)}</span>
      </div>
      <div className="flex justify-between gap-4 text-muted pt-1 border-t">
        <span>Deals closing</span>
        <span className="font-mono tabular-nums">{row.count}</span>
      </div>
    </div>
  );
}

function NonSalesWorkspaceOverview() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();

  const isMarketing = user?.role === 'marketing_user';
  const isSupport = user?.role === 'support_user';
  const isAdmin = user?.role === 'crm_admin';

  const { data: contactsData } = useQuery({
    queryKey: ['home-contacts', user?.id],
    queryFn: () => apiFetch('/contacts?limit=10'),
    enabled: !!user && (isMarketing || isSupport),
  });

  const { data: leadsData } = useQuery({
    queryKey: ['home-leads', user?.id],
    queryFn: () => apiFetch('/leads?limit=10'),
    enabled: !!user && isMarketing,
  });

  const { data: importsData } = useQuery({
    queryKey: ['home-imports', user?.id],
    queryFn: () => apiFetch('/imports'),
    enabled: !!user && isMarketing,
  });

  const { data: activitiesData } = useQuery({
    queryKey: ['home-activities', user?.id],
    queryFn: () => apiFetch('/activities?status=open&limit=10'),
    enabled: !!user && isSupport,
  });

  const { data: usersData } = useQuery({
    queryKey: ['home-admin-users', user?.id],
    queryFn: () => apiFetch('/users'),
    enabled: !!user && isAdmin,
  });

  const { data: rulesData } = useQuery({
    queryKey: ['home-admin-rules', user?.id],
    queryFn: () => apiFetch('/automations'),
    enabled: !!user && isAdmin,
  });

  const { data: deadData } = useQuery({
    queryKey: ['home-admin-dead', user?.id],
    queryFn: () => apiFetch('/automations/dead-letters'),
    enabled: !!user && isAdmin,
  });

  const { data: integrationsData } = useQuery({
    queryKey: ['home-admin-int', user?.id],
    queryFn: () => apiFetch('/integrations'),
    enabled: !!user && isAdmin,
  });

  const completeTask = useMutation({
    mutationFn: async (act: any) =>
      apiFetch(`/activities/${act.id}`, {
        method: 'PATCH',
        headers: { 'If-Match': String(act.version || 1) },
        body: JSON.stringify({ status: 'completed', version: act.version || 1 }),
      }),
    onSuccess: () => {
      notifySuccess('Task marked done');
      qc.invalidateQueries({ queryKey: ['home-activities'] });
    },
    onError: (e) => notifyError(e),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">
          {roleLabel(user?.role)} Overview
        </h1>
        <p className="text-sm text-secondary mt-1">{roleSummary(user?.role)}</p>
      </div>

      {isMarketing && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border bg-surface p-5">
              <div className="text-xs font-medium text-muted">Recent Leads Shown</div>
              <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
                {leadsData?.items?.length ?? 0}
              </div>
              <Link href="/leads" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
                Open leads <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
            <div className="rounded-xl border bg-surface p-5">
              <div className="text-xs font-medium text-muted">Recent Contacts Shown</div>
              <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
                {contactsData?.items?.length ?? 0}
              </div>
              <Link href="/contacts" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
                Open contacts <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
            <div className="rounded-xl border bg-surface p-5">
              <div className="text-xs font-medium text-muted">CSV Imports</div>
              <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
                {importsData?.items?.length ?? 0}
              </div>
              <Link href="/imports" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
                Import CSV <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          </div>

          <section className="rounded-xl border bg-surface p-5">
            <h2 className="text-sm font-medium text-ink mb-3">Latest Leads</h2>
            {(leadsData?.items || []).length === 0 ? (
              <EmptyState message="No leads visible right now." />
            ) : (
              <div className="divide-y">
                {(leadsData?.items || []).slice(0, 6).map((l: any) => (
                  <div key={l.id} className="flex h-11 items-center justify-between gap-3 text-sm">
                    <Link href={`/leads/${l.id}`} className="font-medium text-ink hover:text-accent truncate">
                      {l.first_name} {l.last_name}
                    </Link>
                    <span className="text-xs text-muted truncate">{l.company_name || 'Individual'}</span>
                    <StatusChip status={l.status} />
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {isSupport && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-xl border bg-surface p-5">
              <div className="text-xs font-medium text-muted">Open Follow-ups</div>
              <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
                {activitiesData?.items?.length ?? 0}
              </div>
              <Link href="/activities" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
                Open activities <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
            <div className="rounded-xl border bg-surface p-5">
              <div className="text-xs font-medium text-muted">Customer Contacts</div>
              <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
                {contactsData?.items?.length ?? 0}
              </div>
              <Link href="/contacts" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
                Browse contacts <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
          </div>

          <section className="rounded-xl border bg-surface p-5">
            <h2 className="text-sm font-medium text-ink mb-3">Open Tasks &amp; Call Follow-ups</h2>
            {(activitiesData?.items || []).length === 0 ? (
              <EmptyState message="No open customer follow-ups." />
            ) : (
              <div className="divide-y">
                {(activitiesData?.items || []).map((a: any) => (
                  <div key={a.id} className="flex h-12 items-center justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium text-ink truncate">{a.subject}</div>
                      <div className="text-xs text-muted">{a.type}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => completeTask.mutate(a)}
                      className="rounded-lg border px-2.5 py-1 text-xs font-medium text-ink hover:border-won hover:text-won"
                    >
                      Done
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {isAdmin && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border bg-surface p-5">
            <div className="text-xs font-medium text-muted">Team Members</div>
            <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
              {usersData?.users?.length ?? 0}
            </div>
            <Link href="/settings" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
              Manage team <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="rounded-xl border bg-surface p-5">
            <div className="text-xs font-medium text-muted">Workflow Rules</div>
            <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
              {rulesData?.items?.length ?? 0}
            </div>
            <Link href="/automations" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
              Open workflows <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="rounded-xl border bg-surface p-5">
            <div className="text-xs font-medium text-muted">Actions Needing Retry</div>
            <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
              {deadData?.items?.length ?? 0}
            </div>
            <Link href="/automations" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
              Review failed steps <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="rounded-xl border bg-surface p-5">
            <div className="text-xs font-medium text-muted">Connected Services</div>
            <div className="mt-2 text-[28px] leading-none font-medium tabular-nums text-ink">
              {(integrationsData?.connections || []).filter((c: any) => c.status === 'ACTIVE').length}/
              {integrationsData?.connections?.length ?? 0}
            </div>
            <Link href="/settings" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
              View integrations <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();
  const [period, setPeriod] = useState<'month' | 'quarter'>('month');
  const [scope, setScope] = useState<'teams' | 'me'>('teams');
  const [funnelAsTable, setFunnelAsTable] = useState(false);
  const [forecastAsTable, setForecastAsTable] = useState(false);

  const isSales = user?.role === 'sales_rep' || user?.role === 'sales_manager';
  const effectiveScope = user?.role === 'sales_manager' ? scope : 'me';

  const { data, isLoading } = useQuery({
    queryKey: ['dashboard', user?.id, period, effectiveScope],
    queryFn: () => apiFetch(`/dashboard?period=${period}&scope=${effectiveScope}`),
    enabled: !!user && isSales,
  });

  const completeTask = useMutation({
    mutationFn: async (act: any) =>
      apiFetch(`/activities/${act.id}`, {
        method: 'PATCH',
        headers: { 'If-Match': String(act.version || 1) },
        body: JSON.stringify({ status: 'completed', version: act.version || 1 }),
      }),
    onSuccess: () => {
      notifySuccess('Follow-up marked done');
      qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (e) => notifyError(e),
  });

  if (user && !isSales) {
    return <NonSalesWorkspaceOverview />;
  }

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl border bg-surface" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-8 h-80 rounded-xl border bg-surface" />
          <div className="lg:col-span-4 h-80 rounded-xl border bg-surface" />
        </div>
      </div>
    );
  }

  const funnel = data?.conversion?.funnel || [];
  const maxStageCount = Math.max(1, ...funnel.map((f: any) => Number(f.count || 0)));
  const forecastSeries = (data?.forecast?.by_month || []).map((m: any) => ({
    ...m,
    label: formatShortPeriod(m.period || m.month),
    weightedNum: Number(m.weighted_amount),
    bestNum: Number(m.best_case),
  }));
  const followUps = data?.followUps || [];
  const priorityLeads = data?.priorityLeads || [];
  const velocityInsufficient = data?.velocity?.status === 'insufficient_data';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">
            Sales Overview
          </h1>
          <p className="text-sm text-secondary mt-1">
            {user?.role === 'sales_manager' && effectiveScope === 'teams'
              ? 'Pipeline forecast and open follow-ups across teams you manage.'
              : 'Your active deals, projected revenue, and customer follow-ups.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {user?.role === 'sales_manager' && (
            <div className="inline-flex rounded-lg border bg-surface p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setScope('me')}
                className={`rounded-md px-3 py-1.5 font-medium transition-colors duration-150 ${
                  effectiveScope === 'me' ? 'bg-raised text-ink' : 'text-muted hover:text-ink'
                }`}
              >
                My deals
              </button>
              <button
                type="button"
                onClick={() => setScope('teams')}
                className={`rounded-md px-3 py-1.5 font-medium transition-colors duration-150 ${
                  effectiveScope === 'teams' ? 'bg-raised text-ink' : 'text-muted hover:text-ink'
                }`}
              >
                My teams
              </button>
            </div>
          )}
          <div className="inline-flex rounded-lg border bg-surface p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setPeriod('month')}
              className={`rounded-md px-3 py-1.5 font-medium transition-colors duration-150 ${
                period === 'month' ? 'bg-raised text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setPeriod('quarter')}
              className={`rounded-md px-3 py-1.5 font-medium transition-colors duration-150 ${
                period === 'quarter' ? 'bg-raised text-ink' : 'text-muted hover:text-ink'
              }`}
            >
              Quarterly
            </button>
          </div>
        </div>
      </div>

      {/* Stat Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border bg-surface p-5">
          <div className="text-xs font-medium text-muted">Active Leads</div>
          <div className="mt-2 text-2xl leading-none font-medium tabular-nums text-ink">
            {data?.counts?.visibleLeads ?? 0}
          </div>
          <div className="mt-2 text-xs text-muted">Ready for outreach</div>
        </div>
        <div className="rounded-xl border bg-surface p-5">
          <div className="text-xs font-medium text-muted">Open Deals</div>
          <div className="mt-2 text-2xl leading-none font-medium tabular-nums text-ink">
            {data?.counts?.visibleOpportunities ?? 0}
          </div>
          <div className="mt-2 text-xs text-muted">In your visible pipeline</div>
        </div>
        <div className="rounded-xl border bg-surface p-5">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Weighted Forecast</span>
            <FormulaInfo
              title="Weighted Forecast"
              formula="Each deal amount multiplied by its stage probability, excluding lost or archived deals."
            />
          </div>
          <div className="mt-2 text-2xl leading-none font-medium tabular-nums text-ink">
            {formatMoney(data?.forecast?.total_weighted)}
          </div>
          <div className="mt-2 text-xs text-muted tabular-nums">
            Best case {formatMoney(data?.forecast?.total_best_case)}
          </div>
        </div>
        <div className="rounded-xl border bg-surface p-5">
          <div className="flex items-center justify-between text-xs font-medium text-muted">
            <span>Monthly Sales Pace</span>
            <FormulaInfo
              title="Monthly Sales Pace"
              formula="Estimates monthly closed revenue from open deal count, win rate, average won deal size, and sales cycle length."
            />
          </div>
          <div className="mt-2 text-2xl leading-none font-medium tabular-nums text-ink">
            {velocityInsufficient ? 'Needs won deal' : formatMoney(data?.velocity?.monthly_sales_velocity)}
          </div>
          <div className="mt-2 text-xs text-muted tabular-nums">
            Win rate {data?.velocity?.win_rate_pct ?? '0.00'}% across closed deals
          </div>
        </div>
      </div>

      {/* Primary Chart (2/3 width AreaChart) + Stage Funnel Progress List (1/3 width) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-8 rounded-xl border bg-surface p-5">
          <div className="flex items-start justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-medium text-ink">
                Revenue Forecast by {period === 'quarter' ? 'Quarter' : 'Month'}
              </h2>
              <p className="text-xs text-muted mt-0.5">
                Solid blue line shows weighted pipeline; dashed gray shows best-case ceiling
              </p>
            </div>
            <button
              type="button"
              onClick={() => setForecastAsTable((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium text-secondary hover:bg-raised hover:text-ink transition-colors duration-150 shrink-0"
            >
              {forecastAsTable ? <AreaIcon className="h-3.5 w-3.5" strokeWidth={1.5} /> : <Table2 className="h-3.5 w-3.5" strokeWidth={1.5} />}
              <span>{forecastAsTable ? 'Chart view' : 'Table view'}</span>
            </button>
          </div>
          {forecastSeries.length === 0 ? (
            <EmptyState message="No deals closing in the selected window." />
          ) : forecastAsTable ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="h-9 border-b text-left text-xs font-medium text-muted">
                    <th className="px-2">Period</th>
                    <th className="px-2 text-right">Deals</th>
                    <th className="px-2 text-right">Weighted</th>
                    <th className="px-2 text-right">Best Case</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {forecastSeries.map((m: any) => (
                    <tr key={m.month} className="h-9">
                      <td className="px-2 font-medium text-ink">{m.label}</td>
                      <td className="px-2 text-right tabular-nums text-secondary">{m.count}</td>
                      <td className="px-2 text-right tabular-nums text-ink">{formatMoney(m.weighted_amount)}</td>
                      <td className="px-2 text-right tabular-nums text-secondary">{formatMoney(m.best_case)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={forecastSeries} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                  <defs>
                    <linearGradient id="weightedFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2457c5" stopOpacity={0.14} />
                      <stop offset="95%" stopColor="#2457c5" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="rgba(23, 23, 23, 0.08)" />
                  <XAxis
                    dataKey="label"
                    axisLine={false}
                    tickLine={false}
                    tick={{ fontSize: 12, fill: '#737373' }}
                  />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => formatCompactMoney(Number(v))}
                    tick={{ fontSize: 12, fill: '#737373' }}
                    width={60}
                  />
                  <Tooltip content={<ForecastTooltip />} />
                  <Area
                    type="monotone"
                    dataKey="bestNum"
                    name="Best Case"
                    stroke="#a3a3a3"
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    fill="transparent"
                  />
                  <Area
                    type="monotone"
                    dataKey="weightedNum"
                    name="Weighted"
                    stroke="#2457c5"
                    strokeWidth={2}
                    fill="url(#weightedFill)"
                    activeDot={{ r: 4, fill: '#2457c5' }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="lg:col-span-4 rounded-xl border bg-surface p-5 flex flex-col">
          <div className="flex items-start justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-medium text-ink">Pipeline Conversion</h2>
              <p className="text-xs text-muted mt-0.5">Deals reaching each stage</p>
            </div>
            <button
              type="button"
              onClick={() => setFunnelAsTable((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium text-secondary hover:bg-raised hover:text-ink transition-colors duration-150 shrink-0"
            >
              {funnelAsTable ? 'Bars' : 'Table'}
            </button>
          </div>
          {funnel.length === 0 ? (
            <EmptyState message="No pipeline opportunities visible." />
          ) : funnelAsTable ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="h-9 border-b text-left text-xs font-medium text-muted">
                    <th className="px-2">Stage</th>
                    <th className="px-2 text-right">Deals</th>
                    <th className="px-2 text-right">Step %</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {funnel.map((f: any) => (
                    <tr key={f.stage_id} className="h-9">
                      <td className="px-2 font-medium text-ink">{f.stage_name}</td>
                      <td className="px-2 text-right tabular-nums text-secondary">{f.count}</td>
                      <td className="px-2 text-right tabular-nums text-muted">{f.conversion_from_prev_pct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="space-y-3.5 my-auto">
              {funnel.map((f: any) => {
                const count = Number(f.count || 0);
                const pct = count > 0 ? Math.max(6, Math.round((count / maxStageCount) * 100)) : 0;
                return (
                  <div key={f.stage_id} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-ink">{f.stage_name}</span>
                      <span className="font-mono tabular-nums text-muted">
                        {f.count} deals · {f.conversion_from_prev_pct}%
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-raised overflow-hidden">
                      <div
                        className="h-full rounded-full bg-accent transition-[width] duration-150"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Follow-ups (7 cols) + Lead Priority (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-7 rounded-xl border bg-surface p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-ink flex items-center gap-2">
              <Clock className="h-4 w-4 text-warn" strokeWidth={1.5} />
              Today&apos;s Follow-ups
            </h2>
            <Link href="/activities" className="text-xs font-medium text-accent hover:underline">
              All activities
            </Link>
          </div>
          {followUps.length === 0 ? (
            <EmptyState message="You have no overdue or due-today follow-ups." />
          ) : (
            <div className="divide-y">
              {followUps.map((f: any) => {
                const overdue = f.due_at && new Date(f.due_at).getTime() < Date.now();
                return (
                  <div key={f.id} className="flex h-12 items-center justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium text-ink truncate">{f.subject}</div>
                      <div className="text-xs text-muted flex items-center gap-2">
                        <span className="capitalize">{f.type}</span>
                        {overdue && <StatusChip status="overdue" />}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => completeTask.mutate(f)}
                      disabled={completeTask.isPending}
                      className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium text-ink hover:border-won hover:text-won transition-colors duration-150 shrink-0"
                    >
                      <Check className="h-3.5 w-3.5" strokeWidth={1.5} />
                      Done
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="lg:col-span-5 rounded-xl border bg-surface p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-ink">Top Leads to Call</h2>
            <Link href="/leads" className="text-xs font-medium text-accent hover:underline">
              All leads
            </Link>
          </div>
          {priorityLeads.length === 0 ? (
            <EmptyState message="No open leads in your queue." />
          ) : (
            <div className="divide-y">
              {priorityLeads.map((l: any) => (
                <div key={l.id} className="flex h-12 items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <Link href={`/leads/${l.id}`} className="font-medium text-ink hover:text-accent truncate block">
                      {l.name || l.id}
                    </Link>
                    <div className="text-xs text-muted truncate">{l.companyName || 'Individual'}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono rounded-md border bg-raised px-2 py-0.5 text-xs font-medium tabular-nums text-ink">
                      {l.priority_score}
                    </span>
                    <Popover.Root>
                      <Popover.Trigger asChild>
                        <button
                          type="button"
                          aria-label={`Score factors for ${l.name}`}
                          className="rounded-md border px-2 py-0.5 text-xs text-muted hover:text-ink transition-colors duration-150"
                        >
                          Why
                        </button>
                      </Popover.Trigger>
                      <Popover.Portal>
                        <Popover.Content
                          sideOffset={6}
                          className="z-50 w-72 rounded-xl border bg-surface p-3 shadow-md text-xs"
                        >
                          <div className="font-medium text-ink mb-2">How this score was calculated</div>
                          <ul className="space-y-1.5">
                            {(l.factors || []).map((fac: any, idx: number) => (
                              <li key={idx} className="flex items-start justify-between gap-2">
                                <span className="text-secondary">{fac.detail}</span>
                                <span className="font-mono font-medium tabular-nums text-ink shrink-0">
                                  {fac.points >= 0 ? `+${fac.points}` : fac.points}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </Popover.Content>
                      </Popover.Portal>
                    </Popover.Root>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
