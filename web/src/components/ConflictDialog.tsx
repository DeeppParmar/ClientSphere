'use client';

import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle } from 'lucide-react';

export function ConflictDialog({
  open,
  currentVersion,
  mine,
  theirs,
  onKeepMine,
  onTakeTheirs,
  onClose,
}: {
  open: boolean;
  currentVersion: number;
  mine?: Record<string, unknown>;
  theirs?: Record<string, unknown>;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
  onClose: () => void;
}) {
  const diffKeys = React.useMemo(() => {
    if (!mine || !theirs) return [];
    const keys = Object.keys(mine).filter((k) => {
      const a = mine[k] ?? '';
      const b = theirs[k] ?? '';
      return String(a) !== String(b);
    });
    return keys;
  }, [mine, theirs]);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2 rounded border bg-surface p-5 shadow-xl">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-warn shrink-0 mt-0.5" />
            <div>
              <Dialog.Title className="text-base font-semibold text-ink">
                Edit Conflict (409)
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted">
                This record was updated elsewhere to version {currentVersion}. Review changed fields before overwriting or reloading server values.
              </Dialog.Description>
            </div>
          </div>

          {diffKeys.length > 0 && (
            <div className="mt-4 max-h-48 overflow-y-auto rounded border">
              <table className="w-full text-xs">
                <thead className="bg-bg border-b">
                  <tr className="text-left text-muted">
                    <th className="px-2.5 py-1.5">Field</th>
                    <th className="px-2.5 py-1.5">Your value</th>
                    <th className="px-2.5 py-1.5">Current (v{currentVersion})</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {diffKeys.map((k) => (
                    <tr key={k}>
                      <td className="px-2.5 py-1.5 font-medium text-ink">{k}</td>
                      <td className="px-2.5 py-1.5 text-ink">{String(mine?.[k] ?? '—')}</td>
                      <td className="px-2.5 py-1.5 text-muted">{String(theirs?.[k] ?? '—')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={onTakeTheirs}
              className="rounded border bg-surface px-3 py-1.5 text-sm font-medium text-ink hover:bg-bg"
            >
              Take theirs (reload)
            </button>
            <button
              type="button"
              onClick={onKeepMine}
              className="rounded border border-accent bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
            >
              Keep mine (save v{currentVersion})
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
