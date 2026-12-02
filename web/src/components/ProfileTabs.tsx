'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import * as Tabs from '@radix-ui/react-tabs';
import { StatusChip, EmptyState, formatMoney } from './StatusChip';

export function ProfileTabs({
  activities,
  relationships,
  opportunities,
  auditLog,
  onAddNote,
  relationshipActions,
}: {
  activities: any[];
  relationships: Array<{ id: string; title: string; subtitle?: string; badge?: string; isPrimary?: boolean; href?: string; action?: React.ReactNode }>;
  opportunities: any[];
  auditLog: any[];
  onAddNote?: (subject: string) => Promise<void>;
  relationshipActions?: React.ReactNode;
}) {
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const handleNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteText.trim() || !onAddNote) return;
    setSavingNote(true);
    try {
      await onAddNote(noteText.trim());
      setNoteText('');
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <Tabs.Root defaultValue="timeline" className="rounded border bg-surface">
      <Tabs.List className="flex border-b px-3 overflow-x-auto">
        {[
          ['timeline', `Timeline (${activities.length})`],
          ['relationships', `Relationships (${relationships.length})`],
          ['opportunities', `Opportunities (${opportunities.length})`],
          ['audit', `Audit (${auditLog.length})`],
        ].map(([val, label]) => (
          <Tabs.Trigger
            key={val}
            value={val}
            className="px-3 py-2.5 text-sm font-medium text-muted border-b-2 border-transparent data-[state=active]:border-accent data-[state=active]:text-accent whitespace-nowrap"
          >
            {label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>

      <Tabs.Content value="timeline" className="p-4 space-y-4">
        {onAddNote && (
          <form onSubmit={handleNote} className="flex gap-2">
            <input
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="Add a quick note..."
              className="flex-1 rounded border bg-bg px-3 py-1.5 text-base text-ink"
            />
            <button
              type="submit"
              disabled={savingNote || !noteText.trim()}
              className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              Add Note
            </button>
          </form>
        )}
        {activities.length === 0 ? (
          <EmptyState message="No activity history recorded yet." />
        ) : (
          <div className="divide-y">
            {activities.map((a) => (
              <div key={a.id} className="py-2.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-ink">{a.subject}</span>
                  <div className="flex items-center gap-2">
                    <StatusChip status={a.type} />
                    <StatusChip status={a.status} />
                  </div>
                </div>
                {a.body && <p className="mt-1 text-xs text-muted">{a.body}</p>}
              </div>
            ))}
          </div>
        )}
      </Tabs.Content>

      <Tabs.Content value="relationships" className="p-4 space-y-3">
        {relationshipActions && <div className="flex justify-end">{relationshipActions}</div>}
        {relationships.length === 0 ? (
          <EmptyState message="No linked relationships." />
        ) : (
          <div className="divide-y rounded border">
            {relationships.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0">
                  {r.href ? (
                    <Link href={r.href} className="font-medium text-ink hover:text-accent">
                      {r.title}
                    </Link>
                  ) : (
                    <div className="font-medium text-ink">{r.title}</div>
                  )}
                  {r.subtitle && <div className="text-xs text-muted">{r.subtitle}</div>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {r.isPrimary && (
                    <span className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent">
                      Primary
                    </span>
                  )}
                  {r.badge && (
                    <span className="rounded border bg-bg px-2 py-0.5 text-xs text-muted">
                      {r.badge}
                    </span>
                  )}
                  {r.action}
                </div>
              </div>
            ))}
          </div>
        )}
      </Tabs.Content>

      <Tabs.Content value="opportunities" className="p-4">
        {opportunities.length === 0 ? (
          <EmptyState message="No linked opportunities visible." />
        ) : (
          <div className="divide-y rounded border">
            {opportunities.map((o) => (
              <div key={o.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div>
                  <Link href={`/opportunities/${o.id}`} className="font-medium text-ink hover:text-accent">
                    {o.title}
                  </Link>
                  <div className="text-xs text-muted">{o.stage_name || o.role}</div>
                </div>
                <div className="text-sm font-semibold tabular-nums text-ink">
                  {formatMoney(o.amount)}
                </div>
              </div>
            ))}
          </div>
        )}
      </Tabs.Content>

      <Tabs.Content value="audit" className="p-4">
        {auditLog.length === 0 ? (
          <EmptyState message="No audit entries recorded." />
        ) : (
          <div className="divide-y text-xs">
            {auditLog.map((au) => (
              <div key={au.id} className="py-2 flex items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-ink">{au.action}</span>
                  <span className="text-muted"> by {au.actor_name || 'System'}</span>
                </div>
                <span className="text-muted tabular-nums">
                  {new Date(au.created_at).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </Tabs.Content>
    </Tabs.Root>
  );
}
