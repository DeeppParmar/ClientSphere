'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Upload, Download, Play, CheckCircle2 } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useApp } from '@/components/Providers';
import { EmptyState, StatusChip } from '@/components/StatusChip';

const TARGET_FIELDS = ['first_name', 'last_name', 'email', 'phone', 'company_name', 'job_title', 'source'];

export default function ImportsPage() {
  const { user, notifyError, notifySuccess } = useApp();
  const qc = useQueryClient();
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [importId, setImportId] = useState<string | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<'SKIP' | 'UPDATE_EMPTY'>('SKIP');
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [dryRunResult, setDryRunResult] = useState<any>(null);
  const [commitResult, setCommitResult] = useState<any>(null);
  const [csvInput, setCsvInput] = useState(
    'first_name,last_name,email,phone,company_name,job_title\nMarcus,Hale,marcus.hale@beacon.example.com,+14155550191,Beacon Cloud,VP Sales\nBroken,,not-an-email,123,Bad Co,Analyst\n'
  );

  const canImport = !!user && ['sales_rep', 'sales_manager', 'marketing_user'].includes(user.role);

  const { data: listData } = useQuery({
    queryKey: ['imports', user?.id],
    queryFn: () => apiFetch('/imports'),
    enabled: canImport,
    refetchInterval: (q) => {
      const items = (q.state.data as any)?.items || [];
      return items.some((x: any) => x.status === 'committing') ? 2000 : false;
    },
  });

  const uploadMut = useMutation({
    mutationFn: async (file?: File) => {
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('entityType', 'lead');
        fd.append('duplicateMode', duplicateMode);
        return apiFetch('/imports/upload', { method: 'POST', body: fd });
      }
      return apiFetch('/imports/upload', {
        method: 'POST',
        body: JSON.stringify({
          filename: `leads-${Date.now()}.csv`,
          csvText: csvInput,
          entityType: 'lead',
          duplicateMode,
        }),
      });
    },
    onSuccess: (res) => {
      setImportId(res.import.id);
      setHeaders(res.headers || []);
      const autoMap: Record<string, string> = {};
      for (const f of TARGET_FIELDS) {
        if ((res.headers || []).includes(f)) autoMap[f] = f;
      }
      setMapping(autoMap);
      setStep(2);
      qc.invalidateQueries({ queryKey: ['imports'] });
    },
    onError: (e) => notifyError(e),
  });

  const mapAndDryRunMut = useMutation({
    mutationFn: async () => {
      await apiFetch(`/imports/${importId}/map`, {
        method: 'POST',
        body: JSON.stringify({ columnMapping: mapping, duplicateMode }),
      });
      return apiFetch(`/imports/${importId}/dry-run`, { method: 'POST' });
    },
    onSuccess: (res) => {
      setDryRunResult(res);
      setStep(3);
    },
    onError: (e) => notifyError(e),
  });

  const commitMut = useMutation({
    mutationFn: () =>
      apiFetch(`/imports/${importId}/commit`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `import-commit-${importId}` },
        body: JSON.stringify({ duplicateMode }),
      }),
    onSuccess: (res) => {
      setCommitResult(res.import);
      setStep(4);
      notifySuccess('CSV import committed');
      qc.invalidateQueries({ queryKey: ['imports'] });
      qc.invalidateQueries({ queryKey: ['leads'] });
    },
    onError: (e) => notifyError(e),
  });

  const downloadErrorsCsv = async (idToFetch: string) => {
    try {
      const csv = await apiFetch<string>(`/imports/${idToFetch}/errors.csv`);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `import-${idToFetch}-errors.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      notifyError(e);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-medium tracking-[-0.02em] text-ink">Import Leads</h1>
        <p className="text-xs text-muted mt-0.5">
          Upload a CSV spreadsheet (up to 5 MB), map your columns, preview row issues, and import safely without duplicates.
        </p>
      </div>

      {/* 4-Step Stepper */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[
          [1, '1. Upload CSV'],
          [2, '2. Match Columns'],
          [3, '3. Preview Errors'],
          [4, '4. Import Summary'],
        ].map(([num, label]) => (
          <div
            key={num}
            className={`rounded-lg border px-3 py-2 text-xs font-medium ${
              step === num ? 'border-accent bg-accent/10 text-accent' : step > Number(num) ? 'border-won/40 text-won bg-surface' : 'bg-surface text-muted'
            }`}
          >
            {label}
          </div>
        ))}
      </div>

      <div className="rounded-xl border bg-surface p-5 space-y-4">
        {step === 1 && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-ink mb-1">Upload UTF-8 CSV File (&le; 5 MB)</label>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) uploadMut.mutate(file);
                  }}
                  className="block text-sm text-muted"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-ink mb-1">Duplicate Handling Mode</label>
                <select
                  value={duplicateMode}
                  onChange={(e) => setDuplicateMode(e.target.value as 'SKIP' | 'UPDATE_EMPTY')}
                  className="w-full rounded border bg-surface px-2.5 py-1.5 text-sm text-ink"
                >
                  <option value="SKIP">SKIP existing duplicates (default)</option>
                  <option value="UPDATE_EMPTY">UPDATE_EMPTY blank fields on existing match</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-muted mb-1">Or paste CSV directly for quick dry-run</label>
              <textarea
                rows={5}
                value={csvInput}
                onChange={(e) => setCsvInput(e.target.value)}
                className="w-full rounded border bg-bg p-2.5 font-mono text-xs text-ink"
              />
            </div>
            <button
              type="button"
              disabled={uploadMut.isPending}
              onClick={() => uploadMut.mutate(undefined)}
              className="inline-flex items-center gap-1.5 rounded bg-accent px-4 py-2 text-sm font-medium text-white"
            >
              <Upload className="h-4 w-4" /> {uploadMut.isPending ? 'Uploading...' : 'Upload & Continue'}
            </button>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h2 className="text-sm font-semibold text-ink">Map CSV Columns to Lead Fields</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {TARGET_FIELDS.map((field) => (
                <div key={field} className="flex items-center justify-between gap-2 rounded border p-2.5">
                  <span className="text-sm font-medium text-ink">{field}</span>
                  <select
                    value={mapping[field] || ''}
                    onChange={(e) => setMapping({ ...mapping, [field]: e.target.value })}
                    className="rounded border bg-surface px-2 py-1 text-sm"
                  >
                    <option value="">-- unmapped --</option>
                    {headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setStep(1)} className="rounded border px-3 py-1.5 text-sm">
                Back
              </button>
              <button
                type="button"
                disabled={mapAndDryRunMut.isPending}
                onClick={() => mapAndDryRunMut.mutate()}
                className="inline-flex items-center gap-1.5 rounded bg-accent px-4 py-1.5 text-sm font-medium text-white"
              >
                <Play className="h-4 w-4" /> {mapAndDryRunMut.isPending ? 'Validating...' : 'Run Python Dry-Run'}
              </button>
            </div>
          </div>
        )}

        {step === 3 && dryRunResult && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-4 text-sm">
                <span>Total: <strong className="tabular-nums">{dryRunResult.totalRows}</strong></span>
                <span className="text-won">Valid: <strong className="tabular-nums">{dryRunResult.validCount}</strong></span>
                <span className="text-lost">Errors: <strong className="tabular-nums">{dryRunResult.errorCount}</strong></span>
              </div>
              {importId && (
                <button
                  type="button"
                  onClick={() => downloadErrorsCsv(importId)}
                  className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-medium text-ink"
                >
                  <Download className="h-3.5 w-3.5" /> Download Error CSV
                </button>
              )}
            </div>

            {(dryRunResult.errors || []).length > 0 && (
              <div className="rounded border overflow-x-auto max-h-60">
                <table className="w-full text-xs">
                  <thead className="bg-bg border-b text-left text-muted">
                    <tr className="h-8">
                      <th className="px-3">Row</th>
                      <th className="px-3">Field</th>
                      <th className="px-3">Validation Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {dryRunResult.errors.map((err: any, idx: number) => (
                      <tr key={idx} className="h-8">
                        <td className="px-3 tabular-nums">{err.row_no}</td>
                        <td className="px-3 font-mono">{err.field}</td>
                        <td className="px-3 text-lost">{err.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setStep(2)} className="rounded border px-3 py-1.5 text-sm">
                Remap
              </button>
              <button
                type="button"
                disabled={commitMut.isPending}
                onClick={() => commitMut.mutate()}
                className="inline-flex items-center gap-1.5 rounded bg-accent px-4 py-1.5 text-sm font-medium text-white"
              >
                <CheckCircle2 className="h-4 w-4" /> {commitMut.isPending ? 'Committing...' : 'Commit Valid Rows'}
              </button>
            </div>
          </div>
        )}

        {step === 4 && commitResult && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Import Completed</h2>
              <StatusChip status={commitResult.status} />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm">
              {['created', 'updated', 'skipped', 'duplicate', 'failed'].map((k) => (
                <div key={k} className="rounded border bg-bg p-3">
                  <div className="text-xs text-muted capitalize">{k}</div>
                  <div className="text-xl font-semibold tabular-nums mt-0.5">
                    {commitResult.summary?.[k] ?? 0}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              {importId && (
                <button
                  type="button"
                  onClick={() => downloadErrorsCsv(importId)}
                  className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-sm"
                >
                  <Download className="h-4 w-4" /> Error CSV
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setStep(1);
                  setImportId(null);
                  setDryRunResult(null);
                  setCommitResult(null);
                }}
                className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-white"
              >
                Start Another Import
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Recent Imports */}
      <section className="rounded border bg-surface p-4 space-y-3">
        <h2 className="text-sm font-semibold text-ink">Recent Import Jobs</h2>
        {(listData?.items || []).length === 0 ? (
          <EmptyState message="No CSV imports run yet." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-bg border-b text-left text-xs text-muted">
                <tr className="h-9">
                  <th className="px-3">File</th>
                  <th className="px-3">Entity</th>
                  <th className="px-3">Status</th>
                  <th className="px-3 text-right">Rows</th>
                  <th className="px-3 text-right">Created</th>
                  <th className="px-3 text-right">Errors</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(listData?.items || []).map((imp: any) => (
                  <tr key={imp.id} className="h-9">
                    <td className="px-3 font-medium">{imp.filename}</td>
                    <td className="px-3 text-muted">{imp.entity_type}</td>
                    <td className="px-3"><StatusChip status={imp.status} /></td>
                    <td className="px-3 text-right tabular-nums">{imp.total_rows}</td>
                    <td className="px-3 text-right tabular-nums">{imp.summary?.created ?? 0}</td>
                    <td className="px-3 text-right">
                      <button
                        type="button"
                        onClick={() => downloadErrorsCsv(imp.id)}
                        className="text-xs text-accent hover:underline"
                      >
                        errors.csv
                      </button>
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
