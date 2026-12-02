'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  type DragEndEvent,
} from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronDown, Download, Plus, AlertTriangle } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { formatMoney, EmptyState } from '@/components/StatusChip';

function initials(name?: string): string {
  if (!name) return 'CS';
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
}

function KanbanCard({
  card,
  stages,
  onMove,
}: {
  card: any;
  stages: any[];
  onMove: (card: any, toStage: any) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: card.id,
    data: { card },
  });
  const style = transform ? { transform: CSS.Translate.toString(transform) } : undefined;
  const overdue = card.next_activity_at && new Date(card.next_activity_at).getTime() < Date.now();

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`rounded border bg-surface p-3 text-sm space-y-2 transition-shadow duration-150 ${
        isDragging ? 'opacity-70 shadow-lg' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div {...listeners} {...attributes} className="cursor-grab flex-1 min-w-0">
          <Link href={`/opportunities/${card.id}`} className="font-medium text-ink hover:text-accent block truncate">
            {card.title}
          </Link>
          <div className="text-xs text-muted truncate">{card.company_name}</div>
        </div>

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label={`Move ${card.title} to stage`}
              className="rounded border p-1 text-muted hover:text-ink hover:bg-bg shrink-0"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              className="z-50 min-w-44 rounded border bg-surface p-1 shadow-lg text-xs"
            >
              <div className="px-2 py-1 font-semibold text-muted">Move to stage</div>
              {stages
                .filter((s) => s.id !== card.stage_id)
                .map((st) => (
                  <DropdownMenu.Item
                    key={st.id}
                    onSelect={() => onMove(card, st)}
                    className="cursor-pointer rounded px-2 py-1.5 text-ink outline-none hover:bg-bg focus:bg-bg"
                  >
                    {st.name} ({st.probability}%)
                  </DropdownMenu.Item>
                ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      <div className="flex items-center justify-between pt-1">
        <span className="font-semibold tabular-nums text-ink">{formatMoney(card.amount)}</span>
        <div className="flex items-center gap-1.5">
          {overdue && (
            <span title="Overdue follow-up" className="text-warn flex items-center">
              <AlertTriangle className="h-3.5 w-3.5" />
            </span>
          )}
          <span
            title={card.owner_name || 'Owner'}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full border bg-bg text-[11px] font-semibold text-ink"
          >
            {initials(card.owner_name)}
          </span>
        </div>
      </div>
    </div>
  );
}

function KanbanColumn({
  col,
  stages,
  onMove,
}: {
  col: any;
  stages: any[];
  onMove: (card: any, toStage: any) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: col.id });
  return (
    <div
      ref={setNodeRef}
      className={`w-72 shrink-0 rounded border bg-bg flex flex-col max-h-[75vh] ${
        isOver ? 'border-accent' : ''
      }`}
    >
      <div className="border-b bg-surface px-3 py-2.5 rounded-t">
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold text-ink">{col.name}</span>
          <span className="rounded border bg-bg px-1.5 py-0.5 text-xs tabular-nums text-muted">
            {col.count}
          </span>
        </div>
        <div className="mt-1 text-xs text-muted tabular-nums">
          Weighted: {formatMoney(col.weightedAmount)}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {(col.cards || []).map((card: any) => (
          <KanbanCard key={card.id} card={card} stages={stages} onMove={onMove} />
        ))}
      </div>
    </div>
  );
}

export default function PipelinePage() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>('');
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor)
  );

  const canViewPipeline = !!user && (user.role === 'sales_rep' || user.role === 'sales_manager');

  const { data: pipelinesData } = useQuery({
    queryKey: ['pipelines', user?.id],
    queryFn: () => apiFetch('/pipelines'),
    enabled: canViewPipeline,
  });

  const { data, isLoading } = useQuery({
    queryKey: ['kanban', user?.id, selectedPipelineId],
    queryFn: () =>
      apiFetch(`/opportunities/kanban${selectedPipelineId ? `?pipelineId=${selectedPipelineId}` : ''}`),
    enabled: canViewPipeline,
  });

  const { data: companiesData } = useQuery({
    queryKey: ['companies-picker', user?.id],
    queryFn: () => apiFetch('/companies?limit=50'),
    enabled: canViewPipeline,
  });

  const [pendingClose, setPendingClose] = useState<{ card: any; stage: any } | null>(null);
  const [closeDate, setCloseDate] = useState(new Date().toISOString().slice(0, 10));
  const [closeAmount, setCloseAmount] = useState('');
  const [lostReason, setLostReason] = useState('');

  const [openCreate, setOpenCreate] = useState(false);
  const [newOpp, setNewOpp] = useState({
    title: '',
    companyId: '',
    amount: '25000.00',
    closeDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
  });

  const moveMut = useMutation({
    mutationFn: async (vars: { card: any; toStage: any; amount?: string; closeDate?: string; lostReason?: string }) =>
      apiFetch(`/opportunities/${vars.card.id}/stage`, {
        method: 'POST',
        headers: { 'If-Match': String(vars.card.version) },
        body: JSON.stringify({
          toStageId: vars.toStage.id,
          version: vars.card.version,
          amount: vars.amount,
          closeDate: vars.closeDate,
          lostReason: vars.lostReason,
        }),
      }),
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey: ['kanban', user?.id, selectedPipelineId] });
      const prev = qc.getQueryData(['kanban', user?.id, selectedPipelineId]);
      qc.setQueryData(['kanban', user?.id, selectedPipelineId], (old: any) => {
        if (!old?.columns) return old;
        return {
          ...old,
          columns: old.columns.map((col: any) => {
            if (col.id === vars.card.stage_id) {
              const filtered = col.cards.filter((c: any) => c.id !== vars.card.id);
              return { ...col, count: filtered.length, cards: filtered };
            }
            if (col.id === vars.toStage.id) {
              const moved = { ...vars.card, stage_id: vars.toStage.id };
              const nextCards = [moved, ...col.cards];
              return { ...col, count: nextCards.length, cards: nextCards };
            }
            return col;
          }),
        };
      });
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['kanban', user?.id, selectedPipelineId], ctx.prev);
      notifyError(err);
    },
    onSuccess: (_res, vars) => {
      setLiveAnnouncement(`Moved ${vars.card.title} to ${vars.toStage.name}`);
      notifySuccess(`Moved to ${vars.toStage.name}`);
      setPendingClose(null);
      qc.invalidateQueries({ queryKey: ['kanban'] });
    },
  });

  const createMut = useMutation({
    mutationFn: () =>
      apiFetch('/opportunities', {
        method: 'POST',
        body: JSON.stringify({
          ...newOpp,
          ...(selectedPipelineId ? { pipelineId: selectedPipelineId } : {}),
        }),
      }),
    onSuccess: () => {
      notifySuccess('Opportunity created');
      setOpenCreate(false);
      qc.invalidateQueries({ queryKey: ['kanban'] });
    },
    onError: (e) => notifyError(e),
  });

  const initiateMove = (card: any, toStage: any) => {
    if (toStage.id === card.stage_id) return;
    if (toStage.is_won || toStage.is_lost) {
      setCloseAmount(String(card.amount || '25000.00'));
      setCloseDate(card.close_date ? String(card.close_date).slice(0, 10) : new Date().toISOString().slice(0, 10));
      setLostReason('');
      setPendingClose({ card, stage: toStage });
      return;
    }
    moveMut.mutate({ card, toStage });
  };

  const handleDragEnd = (ev: DragEndEvent) => {
    const { active, over } = ev;
    if (!over) return;
    const card = active.data.current?.card;
    const toStage = (data?.columns || []).find((c: any) => c.id === over.id);
    if (card && toStage) initiateMove(card, toStage);
  };

  const handleExport = async () => {
    try {
      const csv = await apiFetch<string>('/opportunities/export');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'opportunities.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      notifyError(e);
    }
  };

  if (isLoading) return <div className="h-96 rounded border bg-surface animate-pulse" />;

  const columns = data?.columns || [];
  const stages = columns.map((c: any) => ({
    id: c.id,
    name: c.name,
    probability: c.probability,
    is_won: c.is_won,
    is_lost: c.is_lost,
  }));
  const pipelines = pipelinesData?.items || [];

  return (
    <div className="space-y-4">
      <div className="sr-only" aria-live="polite">{liveAnnouncement}</div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">
              {data?.pipeline?.name || 'Deals Pipeline'}
            </h1>
            <p className="text-xs text-muted mt-0.5">
              Drag deals between stages or use the stage menu to update progress.
            </p>
          </div>
          {pipelines.length > 1 && (
            <select
              aria-label="Select pipeline"
              value={selectedPipelineId || data?.pipeline?.id || ''}
              onChange={(e) => setSelectedPipelineId(e.target.value)}
              className="rounded border bg-surface px-2.5 py-1.5 text-sm font-medium text-ink"
            >
              {pipelines.map((p: any) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded border bg-surface px-3 py-1.5 text-sm font-medium text-ink hover:bg-bg"
          >
            <Download className="h-4 w-4" /> Export CSV
          </button>
          <button
            type="button"
            onClick={() => setOpenCreate(true)}
            className="inline-flex items-center gap-1.5 rounded bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
          >
            <Plus className="h-4 w-4" /> New Opportunity
          </button>
        </div>
      </div>

      {columns.length === 0 ? (
        <EmptyState message="Pipeline is not available for your role." />
      ) : (
        <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
          <div className="flex gap-3 overflow-x-auto pb-2">
            {columns.map((col: any) => (
              <KanbanColumn key={col.id} col={col} stages={stages} onMove={initiateMove} />
            ))}
          </div>
        </DndContext>
      )}

      {/* Closed Won / Lost prompt modal */}
      <Dialog.Root open={!!pendingClose} onOpenChange={(o) => !o && setPendingClose(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded border bg-surface p-5 shadow-xl">
            <Dialog.Title className="text-base font-semibold text-ink">
              Move to {pendingClose?.stage?.name}
            </Dialog.Title>
            <div className="mt-4 space-y-3">
              {pendingClose?.stage?.is_won && (
                <>
                  <div>
                    <label className="block text-xs text-muted mb-1">Final Amount (must be &gt; 0)</label>
                    <input
                      value={closeAmount}
                      onChange={(e) => setCloseAmount(e.target.value)}
                      className="w-full rounded border bg-surface px-2.5 py-1.5 text-base tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-muted mb-1">Close Date</label>
                    <input
                      type="date"
                      value={closeDate}
                      onChange={(e) => setCloseDate(e.target.value)}
                      className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                    />
                  </div>
                </>
              )}
              {pendingClose?.stage?.is_lost && (
                <div>
                  <label className="block text-xs text-muted mb-1">Loss Reason (required)</label>
                  <input
                    value={lostReason}
                    onChange={(e) => setLostReason(e.target.value)}
                    placeholder="e.g. Budget deferred to next fiscal year"
                    className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                  />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setPendingClose(null)} className="rounded border px-3 py-1.5 text-sm">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() =>
                    pendingClose &&
                    moveMut.mutate({
                      card: pendingClose.card,
                      toStage: pendingClose.stage,
                      amount: pendingClose.stage.is_won ? closeAmount : undefined,
                      closeDate: pendingClose.stage.is_won ? closeDate : undefined,
                      lostReason: pendingClose.stage.is_lost ? lostReason : undefined,
                    })
                  }
                  className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-white"
                >
                  Confirm Stage Move
                </button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* New Opportunity modal */}
      <Dialog.Root open={openCreate} onOpenChange={setOpenCreate}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded border bg-surface p-5 shadow-xl">
            <Dialog.Title className="text-base font-semibold text-ink">New Opportunity</Dialog.Title>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Deal Title</label>
                <input
                  value={newOpp.title}
                  onChange={(e) => setNewOpp({ ...newOpp, title: e.target.value })}
                  className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Company</label>
                <select
                  value={newOpp.companyId}
                  onChange={(e) => setNewOpp({ ...newOpp, companyId: e.target.value })}
                  className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                >
                  <option value="">Select company...</option>
                  {(companiesData?.items || []).map((c: any) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Amount (USD)</label>
                  <input
                    value={newOpp.amount}
                    onChange={(e) => setNewOpp({ ...newOpp, amount: e.target.value })}
                    className="w-full rounded border bg-surface px-2.5 py-1.5 text-base tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Close Date</label>
                  <input
                    type="date"
                    value={newOpp.closeDate}
                    onChange={(e) => setNewOpp({ ...newOpp, closeDate: e.target.value })}
                    className="w-full rounded border bg-surface px-2.5 py-1.5 text-base"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setOpenCreate(false)} className="rounded border px-3 py-1.5 text-sm">
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!newOpp.title || !newOpp.companyId || createMut.isPending}
                  onClick={() => createMut.mutate()}
                  className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                >
                  Create Opportunity
                </button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
