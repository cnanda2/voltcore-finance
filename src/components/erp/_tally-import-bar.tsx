'use client';

import { useRef, useState } from 'react';
import { Upload, FileSpreadsheet, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { uploadTallyFile, type TallyImportType, type TallyImport } from '@/lib/tally-report-client';

/** Source line + "Import Tally Excel" button shared by the Tally report screens. */
export default function TallyImportBar({ type, label, current, onImported, onRefresh }: {
  type: TallyImportType;
  label: string;
  current: TallyImport<unknown> | null;
  onImported: () => void;
  onRefresh: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const rows = await uploadTallyFile(type, file);
      toast.success(`${label}: ${rows} rows imported from ${file.name}`);
      onImported();
    } catch (err: any) { toast.error(err?.message || 'Import failed'); }
    finally { setBusy(false); }
  };

  const day = (s: string | null) => s ? new Date(s).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0f1318] border border-[#252e3a] rounded-lg px-3 py-2 mb-4">
      <div className="flex items-center gap-2 text-[11px] text-[#8899aa] min-w-0">
        <FileSpreadsheet size={13} className="text-[#00e676] shrink-0" />
        {current ? (
          <span className="truncate">
            Source: <span className="text-[#e2e8f0]">{current.fileName}</span>
            {current.periodFrom && current.periodTo && <> · {day(current.periodFrom)} to {day(current.periodTo)}</>}
            {' '}· imported {day(current.createdAt)}
          </span>
        ) : <span>No {label} imported from Tally yet.</span>}
      </div>
      <div className="flex items-center gap-2">
        <button onClick={onRefresh} className="p-1.5 text-[#5a6878] hover:text-[#e2e8f0]" title="Refresh"><RefreshCw size={13} /></button>
        <button onClick={() => inputRef.current?.click()} disabled={busy} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#252e3a] hover:bg-[#2e3a48] text-[#e2e8f0] text-[11px] font-semibold rounded-lg disabled:opacity-50">
          <Upload size={12} /> {busy ? 'Importing…' : 'Import Tally Excel'}
        </button>
        <input ref={inputRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={onFile} />
      </div>
    </div>
  );
}
