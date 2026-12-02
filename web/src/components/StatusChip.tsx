import React from 'react';
import {
  CheckCircle2,
  Clock,
  AlertTriangle,
  XCircle,
  CircleDot,
} from 'lucide-react';

export function formatMoney(val: string | number | null | undefined): string {
  if (val === null || val === undefined || val === '') return '$0.00';
  if (val === '***') return '***';
  const num = Number(val);
  if (!Number.isFinite(num)) return String(val);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatCompactMoney(val: number): string {
  if (!Number.isFinite(val)) return '$0';
  if (Math.abs(val) >= 1_000_000) return `$${(val / 1_000_000).toFixed(1)}M`;
  if (Math.abs(val) >= 1_000) return `$${Math.round(val / 1_000)}k`;
  return `$${Math.round(val)}`;
}

const FRIENDLY_LABELS: Record<string, string> = {
  new: 'New',
  contacted: 'Contacted',
  qualified: 'Qualified',
  converted: 'Converted',
  disqualified: 'Disqualified',
  open: 'Open',
  completed: 'Completed',
  cancelled: 'Cancelled',
  active: 'Active',
  connected: 'Connected',
  disabled: 'Paused',
  error: 'Attention needed',
  degraded: 'Degraded',
  dead_letter: 'Needs retry',
  halted_loop: 'Stopped (loop)',
  skipped_no_consent: 'Skipped (no consent)',
  skipped_rate_fuse: 'Paused (rate limit)',
  retrying: 'Retrying',
  overdue: 'Overdue',
  granted: 'Granted',
  revoked: 'Revoked',
  masked: 'Masked',
  hidden: 'Hidden',
  read_only: 'View only',
};

export function StatusChip({ status }: { status: string }) {
  const s = (status || '').toLowerCase();
  const label = FRIENDLY_LABELS[s] || status;
  let Icon = CircleDot;
  let cls = 'border-line text-secondary bg-raised';

  if (['won', 'closed won', 'completed', 'connected', 'active', 'granted', 'qualified', 'converted', 'created', 'updated'].includes(s)) {
    Icon = CheckCircle2;
    cls = 'border-won/25 text-won bg-won/5';
  } else if (['lost', 'closed lost', 'failed', 'dead_letter', 'error', 'revoked', 'disqualified', 'halted_loop', 'disabled', 'hidden'].includes(s)) {
    Icon = XCircle;
    cls = 'border-lost/25 text-lost bg-lost/5';
  } else if (['retrying', 'degraded', 'overdue', 'duplicate', 'skipped_no_consent', 'skipped_rate_fuse', 'masked', 'read_only'].includes(s)) {
    Icon = AlertTriangle;
    cls = 'border-warn/25 text-warn bg-warn/5';
  } else if (['open', 'new', 'contacted', 'committing', 'running', 'pending', 'skipped'].includes(s)) {
    Icon = Clock;
    cls = 'border-accent/25 text-accent bg-accent/5';
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap ${cls}`}
    >
      <Icon className="h-3 w-3 shrink-0" strokeWidth={1.5} />
      <span>{label}</span>
    </span>
  );
}

export function EmptyState({
  message,
  actionLabel,
  onAction,
}: {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border bg-surface px-6 py-10 text-center">
      <p className="text-sm text-secondary">{message}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-4 rounded-lg bg-accent px-3.5 py-2 text-sm font-medium text-white transition-opacity duration-150 hover:opacity-90"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function TableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="rounded-xl border bg-surface overflow-hidden" aria-busy="true">
      <div className="h-9 border-b bg-raised" />
      <div className="divide-y">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex items-center gap-4 px-4 h-10">
            <div className="h-3 w-36 rounded bg-raised" />
            <div className="h-3 w-24 rounded bg-raised" />
            <div className="h-3 w-20 rounded bg-raised ml-auto" />
          </div>
        ))}
      </div>
    </div>
  );
}
