'use client';

import { useEffect, useState } from 'react';
import { UserX, RefreshCw, Link2, UserPlus, Loader2, Check } from 'lucide-react';
import { toast } from 'sonner';

interface LinkInfo {
  linked: boolean;
  canLink: boolean;
  loginName?: string;
  email?: string;
  employees?: { id: number; employeeCode: string; name: string; emailMatch: boolean }[];
  departments?: { id: number; name: string }[];
  designations?: { id: number; name: string }[];
  branches?: { id: number; name: string }[];
  suggestedCode?: string;
}

const Label = ({ children }: { children: React.ReactNode }) => (
  <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">{children}</label>
);

/**
 * Shown by My Portal screens when the login has no employee profile.
 *
 * On mount it asks /api/employee-self/link, which repairs the session when the
 * login was linked after sign-in (then `onLinked` reloads the screen). If the
 * login really isn't linked, an admin can link it to an unclaimed employee or
 * create their employee profile right here; other users get instructions.
 */
export default function EmployeeLinkCard({ onLinked }: { onLinked: () => void }) {
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [checking, setChecking] = useState(true);
  const [mode, setMode] = useState<'existing' | 'create'>('create');
  const [employeeId, setEmployeeId] = useState('');
  const [form, setForm] = useState({ employeeCode: '', firstName: '', lastName: '', departmentId: '', designation: '', branchId: '', dateOfJoining: new Date().toISOString().slice(0, 10) });
  const [saving, setSaving] = useState(false);

  const check = async () => {
    setChecking(true);
    try {
      const res = await fetch('/api/employee-self/link').then(r => r.json());
      if (!res.success) { toast.error(res.error || 'Could not check your account'); return; }
      if (res.data.linked) { onLinked(); return; }
      const d: LinkInfo = res.data;
      setInfo(d);
      if (d.canLink) {
        const match = d.employees?.find(e => e.emailMatch);
        setMode(match ? 'existing' : d.employees?.length ? 'existing' : 'create');
        if (match) setEmployeeId(String(match.id));
        const [first, ...rest] = (d.loginName || '').trim().split(/\s+/);
        setForm(f => ({ ...f, employeeCode: d.suggestedCode || '', firstName: first || '', lastName: rest.join(' ') }));
      }
    } catch { toast.error('Could not reach the server'); }
    finally { setChecking(false); }
  };

  useEffect(() => { check(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    if (mode === 'existing' && !employeeId) return toast.error('Select your employee record');
    setSaving(true);
    try {
      const res = await fetch('/api/employee-self/link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'existing' ? { employeeId: Number(employeeId) } : { create: form }),
      }).then(r => r.json());
      if (!res.success) return toast.error(res.error || 'Could not link your account');
      toast.success('Your account is now linked to your employee profile');
      onLinked();
    } catch { toast.error('Could not link your account'); }
    finally { setSaving(false); }
  };

  if (checking) {
    return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin text-[#00d4ff]" size={22} /></div>;
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm(f => ({ ...f, [k]: e.target.value }));

  return (
    <div className="p-4">
      <div className="vc-panel max-w-xl mx-auto mt-8">
        <div className="p-6">
          <div className="text-center">
            <div className="w-14 h-14 rounded-2xl bg-[#00d4ff]/10 flex items-center justify-center mx-auto mb-4">
              <UserX size={26} className="text-[#00d4ff]" />
            </div>
            <h2 className="text-[16px] font-bold text-[#e2e8f0]">Account not linked yet</h2>
            <p className="text-[12px] text-[#8899aa] mt-2 leading-relaxed">
              Your login isn&apos;t connected to an employee profile, so My Portal can&apos;t show your attendance,
              leave, payslips, shifts or cash requests.
            </p>
          </div>

          {info?.canLink ? (
            <div className="mt-5 space-y-3">
              <div className="flex rounded-lg border border-[#252e3a] p-0.5 bg-[#0d1117]">
                {([['existing', 'Link existing employee', Link2], ['create', 'Create my profile', UserPlus]] as const).map(([m, label, Icon]) => (
                  <button key={m} onClick={() => setMode(m)}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 text-[11px] font-semibold rounded-md transition-colors ${mode === m ? 'bg-[#00d4ff]/15 text-[#00d4ff]' : 'text-[#5a6878] hover:text-[#e2e8f0]'}`}>
                    <Icon size={12} /> {label}
                  </button>
                ))}
              </div>

              {mode === 'existing' ? (
                info.employees?.length ? (
                  <div><Label>Your employee record</Label>
                    <select value={employeeId} onChange={e => setEmployeeId(e.target.value)} className="vc-input appearance-none">
                      <option value="">— Select —</option>
                      {info.employees.map(e => <option key={e.id} value={e.id}>{e.employeeCode} — {e.name}{e.emailMatch ? ' (matches your email)' : ''}</option>)}
                    </select>
                  </div>
                ) : (
                  <p className="text-[11px] text-[#8899aa] rounded-lg border border-[#252e3a] bg-[#0d1117] p-3">
                    Every employee record is already linked to another login. Create your profile instead.
                  </p>
                )
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-3">
                    <div><Label>Employee Code *</Label><input value={form.employeeCode} onChange={set('employeeCode')} className="vc-input font-mono" /></div>
                    <div><Label>First Name *</Label><input value={form.firstName} onChange={set('firstName')} className="vc-input" /></div>
                    <div><Label>Last Name *</Label><input value={form.lastName} onChange={set('lastName')} className="vc-input" /></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Department *</Label>
                      <select value={form.departmentId} onChange={set('departmentId')} className="vc-input appearance-none">
                        <option value="">— Select —</option>
                        {info.departments?.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                      </select></div>
                    <div><Label>Designation *</Label>
                      <input list="link-designations" value={form.designation} onChange={set('designation')} placeholder="e.g. Administrator" className="vc-input" />
                      <datalist id="link-designations">{info.designations?.map(d => <option key={d.id} value={d.name} />)}</datalist></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Branch / Site *</Label>
                      <select value={form.branchId} onChange={set('branchId')} className="vc-input appearance-none">
                        <option value="">— Select —</option>
                        {info.branches?.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </select></div>
                    <div><Label>Date of Joining</Label><input type="date" value={form.dateOfJoining} onChange={set('dateOfJoining')} className="vc-input" /></div>
                  </div>
                  <p className="text-[10px] text-[#5a6878]">Email <span className="text-[#8899aa]">{info.email}</span> is used for the profile. HR can fill in the rest later in Employees.</p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button onClick={check} className="vc-btn-ghost inline-flex items-center gap-1.5 text-[11px]"><RefreshCw size={12} /> Check again</button>
                <button onClick={submit} disabled={saving || (mode === 'existing' && !info.employees?.length)}
                  className="vc-btn-primary inline-flex items-center gap-1.5 disabled:opacity-50">
                  {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {mode === 'existing' ? 'Link my account' : 'Create & link'}
                </button>
              </div>
            </div>
          ) : (
            <div className="text-center">
              <div className="mt-4 rounded-xl border border-[#252e3a] bg-[#0d1117] p-4 text-left">
                <div className="text-[11px] font-semibold text-[#e2e8f0] mb-2">What to do</div>
                <ul className="space-y-1.5 text-[11px] text-[#8899aa]">
                  <li className="flex gap-2"><span className="text-[#f5a623]">1.</span> Ask your HR / admin to link your account to your employee record.</li>
                  <li className="flex gap-2"><span className="text-[#f5a623]">2.</span> They can do this in <span className="text-[#e2e8f0]">User Management</span> by selecting your employee profile for this login.</li>
                  <li className="flex gap-2"><span className="text-[#f5a623]">3.</span> Then press Check again — no need to log out.</li>
                </ul>
              </div>
              <button onClick={check} className="vc-btn-ghost mt-4 inline-flex items-center gap-1.5">
                <RefreshCw size={13} /> Check again
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
