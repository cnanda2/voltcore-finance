'use client';
import { useCallback, useEffect, useState } from 'react';
import { Paperclip, Trash2, Loader2, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { getCurrentUserEmail } from '@/lib/current-user';
import { FieldError } from '@/components/ui/field-error';
import { ATTACHMENT_ACCEPT, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_ENTRY, attachmentMimeFor } from '@/lib/cash-attachments';

/**
 * "Supporting documents" for a petty cash entry form (HO and Site). For a saved
 * entry, files upload as soon as they are picked and the saved ones are listed.
 * For a new entry, files are held until the entry is saved (see uploadCashAttachments).
 */

export interface CashAttachment { id: number; fileName: string; mimeType: string; size: number; createdAt: string }

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

async function send(method: string, query: string, body?: FormData) {
  const res = await fetch(`/api/fin/cash-attachments${query}`, {
    method,
    headers: { 'x-actor-email': getCurrentUserEmail() },
    body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

/** Uploads files to an entry that was just saved. Returns how many could not be uploaded. */
export async function uploadCashAttachments(entryId: number, files: File[]): Promise<number> {
  let failed = 0;
  for (const file of files) {
    try {
      const form = new FormData();
      form.append('entryId', String(entryId));
      form.append('file', file);
      await send('POST', '', form);
    } catch (e: any) {
      failed++;
      toast.error(`${file.name}: ${e.message}`);
    }
  }
  return failed;
}

export function CashAttachmentsField({ entryId, pending, onPendingChange }: {
  entryId?: number;
  pending: File[];
  onPendingChange: (files: File[]) => void;
}) {
  const [saved, setSaved] = useState<CashAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadSaved = useCallback(async () => {
    if (!entryId) { setSaved([]); return; }
    try {
      const json = await send('GET', `?entryId=${entryId}`);
      setSaved(json.data || []);
    } catch (e: any) {
      toast.error(e.message || 'Could not load documents');
    }
  }, [entryId]);
  useEffect(() => { loadSaved(); }, [loadSaved]);

  const total = saved.length + pending.length;

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    const ok: File[] = [];
    const problems: string[] = [];
    for (const f of picked) {
      if (!attachmentMimeFor(f.name)) problems.push(`${f.name} is not a PDF, image, Word or Excel file`);
      else if (f.size > MAX_ATTACHMENT_BYTES) problems.push(`${f.name} is larger than 10 MB`);
      else ok.push(f);
    }
    if (ok.length && total + ok.length > MAX_ATTACHMENTS_PER_ENTRY) {
      problems.push(`An entry can have at most ${MAX_ATTACHMENTS_PER_ENTRY} documents`);
      ok.length = 0;
    }
    setError(problems.join('. '));
    if (!ok.length) return;
    if (!entryId) { onPendingChange([...pending, ...ok]); return; }
    setBusy(true);
    const failed = await uploadCashAttachments(entryId, ok);
    if (failed < ok.length) toast.success(`${ok.length - failed} document${ok.length - failed === 1 ? '' : 's'} uploaded`);
    await loadSaved();
    setBusy(false);
  };

  const removeSaved = async (id: number) => {
    try {
      await send('DELETE', `?id=${id}`);
      toast.success('Document removed');
      await loadSaved();
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const lbl = 'block text-[10px] font-semibold text-[#8899aa] uppercase mb-1';
  const row = 'flex items-center gap-2 rounded-lg border border-[#252e3a] bg-[#0f1318] px-2.5 py-1.5 text-[11px]';

  return (
    <div>
      <label className={lbl}>Supporting documents <span className="normal-case text-[#5a6878]">· bill, receipt or photo (PDF, image, Word, Excel · max 10 MB each)</span></label>
      <div className="space-y-1.5">
        {saved.map(a => (
          <div key={a.id} className={row}>
            <FileText size={13} className="shrink-0 text-[#f5a623]" />
            <a href={`/api/fin/cash-attachments?id=${a.id}`} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-[#00d4ff] hover:underline" title={a.fileName}>{a.fileName}</a>
            <span className="shrink-0 font-mono text-[#5a6878]">{kb(a.size)}</span>
            <button type="button" title="Remove document" onClick={() => removeSaved(a.id)} className="rounded p-1 text-[#5a6878] hover:bg-[#ff3d3d]/10 hover:text-[#ff3d3d]"><Trash2 size={12} /></button>
          </div>
        ))}
        {pending.map((f, i) => (
          <div key={`${f.name}-${i}`} className={row}>
            <FileText size={13} className="shrink-0 text-[#f5a623]" />
            <span className="min-w-0 flex-1 truncate text-[#e2e8f0]" title={f.name}>{f.name}</span>
            <span className="shrink-0 font-mono text-[#5a6878]">{kb(f.size)} · saved with entry</span>
            <button type="button" title="Remove document" onClick={() => onPendingChange(pending.filter((_, j) => j !== i))} className="rounded p-1 text-[#5a6878] hover:bg-[#ff3d3d]/10 hover:text-[#ff3d3d]"><Trash2 size={12} /></button>
          </div>
        ))}
        <FieldError message={error} />
        {total < MAX_ATTACHMENTS_PER_ENTRY && (
          <label className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#252e3a] px-3 py-2 text-[11px] text-[#8899aa] hover:border-[#f5a623] hover:text-[#f5a623] ${busy ? 'pointer-events-none opacity-50' : ''}`}>
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Paperclip size={13} />}
            {busy ? 'Uploading…' : 'Attach document'}
            <input type="file" multiple accept={ATTACHMENT_ACCEPT} onChange={onPick} className="sr-only" />
          </label>
        )}
      </div>
    </div>
  );
}
