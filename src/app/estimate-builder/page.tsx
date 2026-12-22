'use client';
export const dynamic = 'force-dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { PageHeader as CCPageHeader } from '@/components/cc/Layout';
import { cc } from '@/components/cc/tokens';

// Estimate Builder — PMs build the SmarterLaunch draft proposal from their inspection on the iPad.
// Line items come live from the SL template; the Hub sends only quantities, SmarterLaunch sets every price.

type Item = { uuid: string; name: string; plan: string; planUuid: string; kind: 'count' | 'check'; unit?: string | null; step: number; isGuarantee: boolean; defaultValue: any };
type Template = { uuid: string; name: string; plans: { uuid: string; name: string; items: Item[] }[]; source: string; sampleGroupKeys?: string[] };
type Appt = { office: string; pm?: string; appointmentID: string; frCustomerId: string; name: string; address: string; time: string; typeName: string; status: string; draft: any };

const todayCT = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const shiftDay = (d: string, n: number) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const niceDay = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

const card: React.CSSProperties = { background: cc.panel, border: `1px solid ${cc.line}`, borderRadius: cc.r };
const btn: React.CSSProperties = { minHeight: 44, borderRadius: 10, border: `1px solid ${cc.line2}`, background: cc.panel2, color: cc.ink, fontSize: 15, fontWeight: 600, padding: '0 14px', cursor: 'pointer' };
const primary: React.CSSProperties = { ...btn, background: cc.green, border: 0, color: '#06131f', fontWeight: 700 };

export default function EstimateBuilder() {
  const { data: session } = useSession();
  const isLead = ['Admin', 'Manager'].includes(String((session?.user as any)?.role));
  const [view, setView] = useState<'list' | 'build' | 'done'>('list');
  const [date, setDate] = useState(todayCT());
  const [pm, setPm] = useState('');
  const [list, setList] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [appt, setAppt] = useState<Appt | null>(null);
  const [done, setDone] = useState<any>(null);

  const loadList = () => {
    setLoading(true);
    fetch(`/api/estimate-builder/inspections?date=${date}${pm ? `&pm=${pm}` : ''}`).then(r => r.json())
      .then(d => { setList(d); setLoading(false); }).catch(() => setLoading(false));
  };
  useEffect(loadList, [date, pm]);

  if (view === 'build' && appt) return <Builder appt={appt} isLead={isLead} onBack={() => { setView('list'); loadList(); }} onDone={(r: any) => { setDone(r); setView('done'); }} />;
  if (view === 'done' && done) return <Done r={done} appt={appt!} onBack={() => { setView('list'); setDone(null); loadList(); }} onEdit={() => setView('build')} />;

  const appts: Appt[] = list?.appointments || [];
  return (
    <div style={{ maxWidth: 1100, margin: '0 auto' }}>
      <CCPageHeader icon="📋" title="Estimate Builder" subtitle="Your inspections · tap a customer to build their draft proposal in SmarterLaunch"
        actions={<div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {isLead && list?.pms?.length ? (
            <select aria-label="PM" value={pm} onChange={e => setPm(e.target.value)} style={{ ...btn, fontWeight: 500 }}>
              <option value="">Me</option>
              {list.pms.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>) : null}
          <button aria-label="Previous day" style={{ ...btn, width: 44, padding: 0 }} onClick={() => setDate(shiftDay(date, -1))}>‹</button>
          <label style={{ ...btn, display: 'flex', alignItems: 'center', gap: 8 }}>
            {date === todayCT() ? <span style={{ color: cc.green, fontSize: 12, fontWeight: 700, textTransform: 'uppercase' }}>Today</span> : null}
            <input type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)} style={{ background: 'transparent', border: 0, color: cc.ink, fontSize: 15, fontWeight: 600, colorScheme: 'dark' }} />
          </label>
          <button aria-label="Next day" style={{ ...btn, width: 44, padding: 0 }} onClick={() => setDate(shiftDay(date, 1))}>›</button>
        </div>} />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, marginBottom: 18 }}>
        <Stat label="Inspections" value={loading ? '…' : appts.length} color={cc.blue} />
        <Stat label="Drafts created" value={loading ? '…' : appts.filter(a => a.draft).length} color={cc.green} />
        <Stat label="Day" value={niceDay(date)} color={cc.amber} />
      </div>

      <div style={{ fontSize: 12, fontWeight: 600, color: cc.muted, textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>
        {list?.pm ? `PM: ${list.pm}` : ''}{appts.length ? ` · ${appts.length} inspection${appts.length > 1 ? 's' : ''}` : ''}
      </div>
      {list?.warning ? <Note tone="amber">{list.warning}</Note> : null}
      {list?.errors ? <Note tone="red">FieldRoutes: {list.errors.join(' · ')}</Note> : null}
      {loading ? <div style={{ color: cc.muted, padding: 20 }}>Loading inspections from FieldRoutes…</div> : null}
      {!loading && list && !appts.length && !list.warning ? <div style={{ ...card, padding: 24, color: cc.muted }}>No wildlife inspections on {niceDay(date)}.</div> : null}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {appts.map(a => (
          <button key={a.appointmentID} onClick={() => { setAppt(a); setView('build'); }}
            style={{ ...card, display: 'flex', alignItems: 'center', gap: 16, padding: '14px 18px', color: cc.ink, textAlign: 'left', cursor: 'pointer', flexWrap: 'wrap' }}>
            <span style={{ width: 84, fontSize: 16, fontWeight: 700 }}>{a.time}</span>
            <span style={{ flex: '1 1 220px', display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 17, fontWeight: 600 }}>{a.name}</span>
              <span style={{ fontSize: 13, color: cc.muted }}>{a.address} · FR #{a.frCustomerId} · {a.office}</span>
            </span>
            <span style={{ padding: '6px 12px', borderRadius: 999, fontSize: 13, fontWeight: 600, background: a.draft ? cc.greenbg : cc.panel2, color: a.draft ? cc.green : cc.ink2 }}>
              {a.draft ? 'Draft created' : a.status === 'completed' ? 'Inspected' : 'Not started'}
            </span>
            <span aria-hidden="true" style={{ color: cc.faint, fontSize: 20 }}>›</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Stat({ label, value, color }: { label: string; value: any; color: string }) {
  return <div style={{ ...card, padding: '12px 16px', borderTop: `3px solid ${color}` }}>
    <div style={{ fontSize: 12, color: cc.muted }}>{label}</div><div style={{ fontSize: 24, fontWeight: 700, color: cc.ink }}>{value}</div></div>;
}
function Note({ tone, children }: { tone: 'amber' | 'red' | 'blue' | 'green'; children: any }) {
  const map = { amber: [cc.amberbg, cc.amber], red: [cc.redbg, cc.red], blue: [cc.bluebg, cc.blue], green: [cc.greenbg, cc.green] } as const;
  return <div style={{ background: map[tone][0], border: `1px solid ${map[tone][1]}44`, color: cc.ink, borderRadius: 12, padding: '10px 14px', fontSize: 13.5, lineHeight: 1.45, marginBottom: 12 }}>{children}</div>;
}

function Builder({ appt, isLead, onBack, onDone }: { appt: Appt; isLead: boolean; onBack: () => void; onDone: (r: any) => void }) {
  const started = useRef(Date.now());
  const [templates, setTemplates] = useState<{ uuid: string; name: string; office?: string | null }[]>([]);
  const [fhp, setFhp] = useState<{ uuid: string; name: string } | null>(null);
  const [separated, setSeparated] = useState<string[]>([]);
  const [fhpInput, setFhpInput] = useState('');
  const [tplUuid, setTplUuid] = useState('');
  const [tpl, setTpl] = useState<Template | null>(null);
  const [tplErr, setTplErr] = useState('');
  const [values, setValues] = useState<Record<string, any>>({});
  const [options, setOptions] = useState<Set<string>>(new Set());
  const [custom, setCustom] = useState<{ name: string; price: string }[]>([]);
  const [notes, setNotes] = useState('');
  const [claude, setClaude] = useState<any>(null);
  const [reading, setReading] = useState(false);
  const [match, setMatch] = useState<any>(undefined);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [refInput, setRefInput] = useState('');
  const [custInput, setCustInput] = useState('');
  const [slUsers, setSlUsers] = useState<{ name: string; uuid: string }[]>([]);
  const [prepBy, setPrepBy] = useState('');
  const [tagInfo, setTagInfo] = useState<any>(null);
  const [tagPick, setTagPick] = useState<Record<string, string>>({});

  useEffect(() => {
    fetch('/api/estimate-builder/template?list=1').then(r => r.json()).then(d => {
      const ts: any[] = d.templates || []; setTemplates(ts);
      // This office's own templates first (OKC is non-taxable), else the company-wide ones
      const mine = ts.filter(t => t.office === appt.office), general = ts.filter(t => !t.office);
      const isFhp = (t: any) => /forever\s*home/i.test(t.name);
      setFhp(mine.length ? (mine.find(isFhp) || null) : (general.find(isFhp) || null));
      const def = mine.find(t => !isFhp(t)) || general.find(t => !isFhp(t)) || ts[0];
      if (def) setTplUuid(def.uuid);
    });
    fetch(`/api/estimate-builder/customer?fr=${appt.frCustomerId}&name=${encodeURIComponent(appt.name)}&address=${encodeURIComponent(appt.address.split(',')[0] || '')}`)
      .then(r => r.json()).then(d => setMatch(d)).catch(() => setMatch({ error: 'lookup failed' }));
    fetch('/api/estimate-builder/tags').then(r => r.json()).then(setTagInfo).catch(() => null);
    fetch('/api/estimate-builder/sl-users').then(r => r.json()).then(d => {
      const us = d.users || []; setSlUsers(us);
      const pmL = String(appt.pm || '').toLowerCase(), last = pmL.split(/\s+/).pop() || '~';
      const hit = us.find((u: any) => u.name.toLowerCase() === pmL) || us.find((u: any) => u.name.toLowerCase().endsWith(' ' + last));
      if (hit) setPrepBy(hit.uuid);
    }).catch(() => null);
  }, [appt.frCustomerId]);

  const loadTpl = (ref?: string) => {
    if (!tplUuid) return;
    setTpl(null); setTplErr('');
    fetch(`/api/estimate-builder/template?uuid=${tplUuid}${ref ? `&ref=${encodeURIComponent(ref)}` : ''}`).then(r => r.json()).then(d => {
      if (d.error) { setTplErr(d.error); return; }
      setTpl(d.template);
      setSeparated(d.separatedPlans || []);
      const v: Record<string, any> = {};
      for (const p of d.template.plans) for (const it of p.items) v[it.uuid] = it.isGuarantee ? (it.defaultValue ?? true) : (it.kind === 'check' ? !!it.defaultValue && it.defaultValue !== 0 : Number(it.defaultValue) || 0);
      setValues(v); setOptions(new Set());
    }).catch(e => setTplErr(String(e)));
  };
  useEffect(() => loadTpl(), [tplUuid]);

  const allItems = useMemo(() => (tpl?.plans || []).flatMap(p => p.items), [tpl]);
  const nameOf = (u: string) => allItems.find(i => i.uuid === u)?.name || u;
  const selected = allItems.filter(i => !i.isGuarantee && (i.kind === 'check' ? !!values[i.uuid] : Number(values[i.uuid]) > 0));
  const set = (u: string, v: any) => setValues(s => ({ ...s, [u]: v }));
  const toggleOpt = (u: string) => setOptions(s => { const n = new Set(s); n.has(u) ? n.delete(u) : n.add(u); return n; });

  const readNotes = async () => {
    if (!notes.trim() || !tpl) return;
    setReading(true); setClaude(null);
    try {
      const r = await fetch('/api/estimate-builder/notes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes, items: allItems.filter(i => !i.isGuarantee).map(i => ({ uuid: i.uuid, name: i.name, plan: i.plan, kind: i.kind })) }) });
      const d = await r.json();
      setClaude(d);
      if (!d.error) for (const m of d.matches || []) {
        const it = allItems.find(i => i.uuid === m.uuid); if (!it) continue;
        set(it.uuid, it.kind === 'check' ? true : (Number(m.qty) > 0 ? Number(m.qty) : Math.max(1, Number(values[it.uuid]) || 0)));
        if (m.option) setOptions(s => new Set(s).add(it.uuid));
      }
    } finally { setReading(false); }
  };

  const review = [
    ...((claude?.unmatched || []).map((u: any) => `"${u.phrase}"${u.reason ? ` (${u.reason})` : ''}`)),
    ...custom.filter(c => c.name && !c.price).map(c => `Custom item "${c.name}" needs a price`),
  ];

  const create = async (newDraft = false) => {
    setBusy(true); setErr('');
    try {
      const vals: Record<string, any> = {};
      for (const it of allItems) if (!it.isGuarantee) vals[it.uuid] = values[it.uuid];
      const r = await fetch('/api/estimate-builder/create', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appointmentID: appt.appointmentID, office: appt.office, pm: appt.pm, preparedByUuid: prepBy, tagUuids: Object.values(tagPick).filter(Boolean), frCustomerId: appt.frCustomerId, customerName: appt.name,
          templateUuid: tplUuid, values: vals, options: [...options], custom: custom.filter(c => c.name), notes, review,
          elapsedSec: Math.round((Date.now() - started.current) / 1000), newDraft }) });
      const d = await r.json();
      if (!r.ok || d.error) { setErr(d.error || `Error ${r.status}`); return; }
      onDone({ ...d, review, optionNames: [...options].map(nameOf) });
    } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };

  const setRef = () => { if (refInput.trim()) loadTpl(refInput.trim()); };
  const addFhp = async () => {
    const r = await fetch(`/api/estimate-builder/template?addFrom=${encodeURIComponent(fhpInput)}`); const d = await r.json();
    if (d.templates) { setTemplates(d.templates); const f = d.templates.find((t: any) => /forever\s*home/i.test(t.name)); if (f) setFhp(f); }
    if (d.error) setErr(d.error);
  };
  const setCust = async () => {
    const r = await fetch('/api/estimate-builder/customer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fr: appt.frCustomerId, customerUuid: custInput, name: appt.name }) });
    const d = await r.json(); if (d.match) setMatch({ match: d.match });
  };

  return (
    <div style={{ maxWidth: 1280, margin: '0 auto' }}>
      <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 14, padding: '14px 18px', marginBottom: 14, flexWrap: 'wrap' }}>
        <button aria-label="Back to my inspections" onClick={onBack} style={{ ...btn, width: 44, padding: 0, fontSize: 20 }}>‹</button>
        <div style={{ flex: '1 1 260px' }}>
          <div style={{ fontSize: 19, fontWeight: 700 }}>{appt.name}</div>
          <div style={{ fontSize: 13, color: cc.muted }}>{appt.address} · FR #{appt.frCustomerId} · {appt.office} ·{' '}
            {match === undefined ? 'checking SmarterLaunch…' : match?.match
              ? <span style={{ color: cc.green, fontWeight: 600 }}>✓ Matched in SmarterLaunch</span>
              : <span style={{ color: cc.amber, fontWeight: 600 }}>Not found in SmarterLaunch</span>}
          </div>
        </div>
        <label htmlFor="tpl" style={{ fontSize: 12, color: cc.muted, fontWeight: 600, textTransform: 'uppercase' }}>Template</label>
        <select id="tpl" value={tplUuid} onChange={e => setTplUuid(e.target.value)} style={{ ...btn }}>
          {templates.filter((t: any) => (templates.some((x: any) => x.office === appt.office) ? t.office === appt.office : !t.office) || t.uuid === tplUuid).map(t => <option key={t.uuid} value={t.uuid}>{t.name}</option>)}
        </select>
      </div>

      {match && !match.match ? <Note tone="amber">
        This customer isn't in SmarterLaunch yet (FR #{appt.frCustomerId}). Create or sync them in SL, then reopen this page.
        {isLead ? <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <input placeholder="Or paste their SL customer UUID" value={custInput} onChange={e => setCustInput(e.target.value)} style={{ ...btn, flex: '1 1 280px', fontWeight: 400 }} />
          <button style={btn} onClick={setCust}>Link</button></div> : null}
        {match.tried ? <div style={{ fontSize: 12, color: cc.muted, marginTop: 6 }}>Searched: {match.tried.join(' · ')}{isLead && match.sample ? ` · fields: ${match.sample.join(', ')}` : ''}</div> : null}
      </Note> : null}

      {tplErr ? <Note tone="red">
        Couldn't load the template from SmarterLaunch: {tplErr}
        {isLead ? <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <input placeholder="Paste a proposal UUID made from this template" value={refInput} onChange={e => setRefInput(e.target.value)} style={{ ...btn, flex: '1 1 280px', fontWeight: 400 }} />
          <button style={btn} onClick={setRef}>Use it</button></div> : null}
      </Note> : null}

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!tpl && !tplErr ? <div style={{ color: cc.muted, padding: 20 }}>Loading line items from SmarterLaunch…</div> : null}
          {separated.length ? <Note tone="blue">
            <b>{separated.join(', ')}</b> go on a separate <b>Forever Home Protection</b> proposal, so they're not part of this estimate.
            {fhp ? <div style={{ marginTop: 8 }}><button style={btn} onClick={() => setTplUuid(fhp.uuid)}>Build the {fhp.name} draft for this customer</button></div>
              : isLead ? <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <input placeholder="Paste any Forever Home Protection proposal link to add that template" value={fhpInput} onChange={e => setFhpInput(e.target.value)} style={{ ...btn, flex: '1 1 280px', fontWeight: 400 }} />
                <button style={btn} onClick={addFhp}>Add template</button></div>
              : <div style={{ marginTop: 6 }}>Build it in SmarterLaunch from the Forever Home Protection template.</div>}
          </Note> : null}
          {tpl && (tpl as any).missingPlans?.length ? <Note tone="amber">
            {(tpl as any).missingPlans.length} of this template's plans have no line items yet (SmarterLaunch only shows a plan's items on a proposal that includes it).
            {isLead ? <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <input placeholder="Paste a proposal link that includes the missing plan (e.g. Full Attic Restoration)" value={refInput} onChange={e => setRefInput(e.target.value)} style={{ ...btn, flex: '1 1 280px', fontWeight: 400 }} />
              <button style={btn} onClick={setRef}>Add it</button></div> : null}
          </Note> : null}
          {tpl ? <div style={{ fontSize: 13, color: cc.muted }}>Items come live from the SmarterLaunch template. Enter counts only. SmarterLaunch sets the prices. Guarantee tiers are added automatically.</div> : null}
          {tpl?.plans.map(p => {
            const items = p.items.filter(i => !i.isGuarantee);
            if (!items.length) return null;
            const n = items.filter(i => i.kind === 'check' ? !!values[i.uuid] : Number(values[i.uuid]) > 0).length;
            return (
              <section key={p.uuid} style={{ ...card, overflow: 'hidden' }}>
                <h2 style={{ margin: 0, padding: '12px 16px', fontSize: 14, fontWeight: 700, borderBottom: `1px solid ${cc.line}`, display: 'flex', justifyContent: 'space-between' }}>
                  <span>{p.name}</span><span style={{ color: cc.muted, fontWeight: 500 }}>{n} selected</span></h2>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))' }}>
                  {items.map(it => {
                    const on = it.kind === 'check' ? !!values[it.uuid] : Number(values[it.uuid]) > 0;
                    const opt = options.has(it.uuid);
                    return (
                      <div key={it.uuid} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px 8px 16px', borderBottom: `1px solid ${cc.panel2}`, borderRight: `1px solid ${cc.panel2}`, background: on ? '#1F2A25' : 'transparent' }}>
                        <span style={{ flex: 1, fontSize: 14, fontWeight: 500, color: on ? cc.ink : cc.muted }}>{it.name}{it.unit ? <span style={{ fontSize: 12, color: cc.muted }}> ({it.unit})</span> : null}</span>
                        {it.kind === 'count' ? (
                          <div style={{ display: 'flex', alignItems: 'center', border: `1px solid ${cc.line2}`, borderRadius: 10, overflow: 'hidden' }}>
                            <button aria-label={`Less ${it.name}`} onClick={() => set(it.uuid, Math.max(0, (Number(values[it.uuid]) || 0) - it.step))} style={{ width: 44, height: 44, border: 0, background: cc.panel2, color: cc.ink, fontSize: 20 }}>−</button>
                            <input aria-label={`${it.name} quantity`} inputMode="numeric" value={values[it.uuid] ?? 0}
                              onChange={e => set(it.uuid, Math.max(0, Number(e.target.value.replace(/\D/g, '')) || 0))}
                              style={{ width: 64, height: 44, border: 0, background: 'transparent', color: cc.ink, textAlign: 'center', fontSize: 16, fontWeight: 700 }} />
                            <button aria-label={`More ${it.name}`} onClick={() => set(it.uuid, (Number(values[it.uuid]) || 0) + it.step)} style={{ width: 44, height: 44, border: 0, background: cc.panel2, color: cc.ink, fontSize: 20 }}>+</button>
                          </div>
                        ) : (
                          <button aria-pressed={on} onClick={() => set(it.uuid, !values[it.uuid])} style={{ width: 128, height: 44, borderRadius: 10, border: `1px solid ${on ? '#2c6b54' : cc.line2}`, background: on ? cc.greenbg : cc.panel2, color: on ? cc.green : cc.muted, fontSize: 14, fontWeight: 700 }}>{on ? '✓ Included' : 'Not included'}</button>
                        )}
                        <button aria-pressed={opt} onClick={() => toggleOpt(it.uuid)} style={{ height: 44, padding: '0 12px', borderRadius: 10, border: `1px solid ${opt ? '#5a4d9a' : cc.line2}`, background: opt ? cc.violetbg : 'transparent', color: opt ? '#B9ABF0' : cc.muted, fontSize: 13, fontWeight: 600 }}>Option</button>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

        <aside style={{ flex: '1 1 320px', ...card, padding: 16, display: 'flex', flexDirection: 'column', gap: 14, position: 'sticky', top: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
            <div style={{ background: cc.panel2, borderRadius: 12, padding: '10px 14px' }}><div style={{ fontSize: 12, color: cc.muted }}>Line items</div><div style={{ fontSize: 24, fontWeight: 700 }}>{selected.length}</div></div>
            <div style={{ background: cc.panel2, borderRadius: 12, padding: '10px 14px' }}><div style={{ fontSize: 12, color: cc.muted }}>Options</div><div style={{ fontSize: 24, fontWeight: 700, color: cc.violet }}>{[...options].filter(u => selected.some(s => s.uuid === u)).length}</div></div>
          </div>

          {tagInfo?.groups?.map((g: any) => (
            <section key={g.key} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>{g.label}</h2>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {g.options.map((o: any) => {
                  const on = tagPick[g.key] === o.uuid && !!o.uuid;
                  const short = o.name.replace(/^Roof Difficulty - /, '');
                  return <button key={o.name} disabled={!o.uuid} aria-pressed={on} title={o.uuid ? o.name : 'Not found in SmarterLaunch yet'}
                    onClick={() => setTagPick(s => ({ ...s, [g.key]: on ? '' : o.uuid }))}
                    style={{ ...btn, flex: '1 1 0', padding: '0 8px', fontSize: 14, background: on ? cc.bluebg : cc.panel2, border: `1px solid ${on ? cc.blue : cc.line2}`, color: on ? cc.ink : o.uuid ? cc.ink2 : cc.faint, opacity: o.uuid ? 1 : 0.5 }}>{short}</button>;
                })}
              </div>
            </section>))}
          {tagInfo?.missing?.length ? <div style={{ fontSize: 12, color: cc.amber }}>Not found in SmarterLaunch yet: {tagInfo.missing.join(', ')}</div> : null}

          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>Items not in the template</h2>
            {custom.map((c, i) => (
              <div key={i} style={{ display: 'flex', gap: 6 }}>
                <input aria-label="Custom item" placeholder="What needs doing" value={c.name} onChange={e => setCustom(s => s.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} style={{ ...btn, flex: 1, minWidth: 0, fontWeight: 400 }} />
                <input aria-label="Price" placeholder="$" inputMode="decimal" value={c.price} onChange={e => setCustom(s => s.map((x, j) => j === i ? { ...x, price: e.target.value.replace(/[^\d.]/g, '') } : x))} style={{ ...btn, width: 84, fontWeight: 400 }} />
                <button aria-label="Remove" onClick={() => setCustom(s => s.filter((_, j) => j !== i))} style={{ ...btn, width: 44, padding: 0 }}>×</button>
              </div>))}
            <button onClick={() => setCustom(s => [...s, { name: '', price: '' }])} style={{ ...btn, borderStyle: 'dashed', background: 'transparent', color: cc.ink2 }}>+ Add custom item</button>
          </section>

          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label htmlFor="notes" style={{ fontSize: 14, fontWeight: 700 }}>Notes for this estimate</label>
            <textarea id="notes" rows={4} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Type or tap the keyboard mic to dictate…"
              style={{ borderRadius: 10, border: `1px solid ${cc.line2}`, background: cc.panel2, color: cc.ink, padding: '10px 12px', fontSize: 15, lineHeight: 1.45, resize: 'vertical' }} />
            <button onClick={readNotes} disabled={!notes.trim() || !tpl || reading} style={{ ...btn, opacity: !notes.trim() || !tpl ? 0.5 : 1 }}>{reading ? 'Claude is reading…' : 'Have Claude read my notes'}</button>
          </section>

          {claude ? <div style={{ background: cc.amberbg, border: '1px solid #5a4520', borderRadius: 12, padding: '12px 14px', fontSize: 13, lineHeight: 1.45, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontWeight: 700, color: cc.amber }}>Claude read your notes</span>
            {claude.error ? <span>{claude.error}</span> : null}
            {(claude.matches || []).map((m: any, i: number) => <span key={'m' + i}>✓ "{m.phrase}" → {nameOf(m.uuid)}{m.qty ? `: ${m.qty}` : ''}{m.option ? ' (Option)' : ''}</span>)}
            {(claude.unmatched || []).map((u: any, i: number) => <span key={'u' + i}>⚠ "{u.phrase}": {u.reason || 'not in the template'}. Added to your review list, no price guessed.</span>)}
          </div> : null}

          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14, fontWeight: 700 }}>Prepared by
            <select value={prepBy} onChange={e => setPrepBy(e.target.value)} style={{ ...btn, fontWeight: 500 }}>
              <option value="">{slUsers.length ? 'Pick the PM…' : 'Loading SmarterLaunch users…'}</option>
              {slUsers.map(u => <option key={u.uuid} value={u.uuid}>{u.name}</option>)}
            </select>
            <span style={{ fontSize: 12, color: cc.muted, fontWeight: 400 }}>SmarterLaunch requires this, and it's who gets credit for the proposal.</span>
          </label>
          {err ? <Note tone="red">{err}</Note> : null}
          <button onClick={() => create(false)} disabled={busy || !tpl || !match?.match || !prepBy} style={{ ...primary, minHeight: 56, fontSize: 17, opacity: busy || !tpl || !match?.match || !prepBy ? 0.5 : 1 }}>
            {busy ? 'Creating draft…' : appt.draft && appt.draft.template === tpl?.name ? 'Update draft in SmarterLaunch' : 'Create draft in SmarterLaunch'}</button>
          {appt.draft && appt.draft.template === tpl?.name ? <button onClick={() => create(true)} disabled={busy} style={{ ...btn, fontSize: 13 }}>Create a second, separate draft</button> : null}
        </aside>
      </div>
    </div>
  );
}

function Done({ r, appt, onBack, onEdit }: { r: any; appt: Appt; onBack: () => void; onEdit: () => void }) {
  const mins = r.elapsedSec ? `${Math.floor(r.elapsedSec / 60)}m ${r.elapsedSec % 60}s` : null;
  return (
    <div style={{ maxWidth: 680, margin: '40px auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <span aria-hidden="true" style={{ width: 56, height: 56, borderRadius: 28, background: cc.greenbg, color: cc.green, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26 }}>✓</span>
        <div><div style={{ fontSize: 26, fontWeight: 700 }}>Draft {r.action === 'updated' ? 'updated' : 'created'} in SmarterLaunch</div>
          <div style={{ fontSize: 14, color: cc.muted }}>{appt.name} · {r.template}{mins ? ` · built in ${mins}` : ''}</div></div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
        <Stat label="Line items" value={r.items} color={cc.blue} />
        <Stat label="Options" value={r.options} color={cc.violet} />
        <Stat label="Custom items" value={r.custom} color={cc.amber} />
      </div>
      <div style={{ ...card, padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14, lineHeight: 1.45 }}>
        <div style={{ fontWeight: 700 }}>Review before you present</div>
        {r.options ? <div><span style={{ color: cc.blue, fontWeight: 700 }}>i </span>Options (Recommended, customer can remove): {(r.optionNames || []).join(', ')}. Everything else is Required.</div> : null}
        {(r.review || []).map((x: string, i: number) => <div key={i}><span style={{ color: cc.amber, fontWeight: 700 }}>! </span>{x}</div>)}
        {r.custom ? <div><span style={{ color: cc.amber, fontWeight: 700 }}>! </span>Add your custom items in SmarterLaunch (listed in the description).</div> : null}
        <div><span style={{ color: cc.blue, fontWeight: 700 }}>i </span>Add your inspection photos.</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
        <a href={r.url} target="_blank" rel="noreferrer" style={{ ...primary, display: 'flex', alignItems: 'center', justifyContent: 'center', textDecoration: 'none', minHeight: 56 }}>Open in SmarterLaunch</a>
        <button onClick={onEdit} style={{ ...btn, minHeight: 56 }}>Edit estimate</button>
        <button onClick={onBack} style={{ ...btn, minHeight: 56 }}>Back to my inspections</button>
      </div>
    </div>
  );
}
