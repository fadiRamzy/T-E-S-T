import { useEffect, useMemo, useState } from 'react';
import { monthTotal } from '../domain/calc';
import { CAP, MONTH_NAMES, SCORE_SHORT, SCORE_HEADERS } from '../domain/constants';
import { isoToSerial, serialToISO } from '../domain/dates';
import { addMonthRecord, blankRecord, copyRosterFromPrevious, deleteMonthRecord, gridOf, updateMonthRecord } from '../domain/model';
import { buildRoster, codeKey } from '../domain/roster';
import type { AppModel, MonthRecord, Raw } from '../domain/types';
import { isIntInRange, validateMonthRecord } from '../domain/validate';
import { Icon } from './icons';
import { CellInput, Empty, Field, Modal, Pagination, TextCell, parseCell, slicePage } from './kit';
import { commit, confirmDialog, toast, useStore } from './store';

export function MonthlyPage({ model }: { model: AppModel }) {
  const [month, setMonth] = useState(1);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<MonthRecord | null>(null);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const recs = useMemo(() => model.months.filter((r) => r.month === month).sort((a, b) => a.row - b.row), [model, month]);
  const free = CAP.monthRows - recs.length;
  const paged = slicePage(recs, page, size);
  const base = gridOf(model).firstRow - 1;

  // After «إضافة»: انتقل إلى صفحة الصف الجديد، مرّر إليه، وركّز أول حقل قابل للتعديل فيه.
  useEffect(() => {
    if (justAdded === null) return;
    const idx = recs.findIndex((r) => codeKey(r.code) === justAdded);
    if (idx < 0) return;
    const target = Math.floor(idx / size) + 1;
    if (target !== page) { setPage(target); return; }
    const row = recs[idx].row;
    const raf = requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-rec-row="${row}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      el.querySelector<HTMLInputElement>('input.cellin')?.focus({ preventScroll: true });
      setJustAdded(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [justAdded, recs, page, size]);

  const upd = (r: MonthRecord, patch: Partial<MonthRecord>) =>
    commit('تعديل تقييم شهري', (m) => updateMonthRecord(m, r.month, r.row, { ...r, ...patch }));

  const del = async (r: MonthRecord) => {
    if (await confirmDialog(`حذف «${r.name || r.code}» من شهر ${MONTH_NAMES[month - 1]}؟`, { detail: 'لن يُحذف الموظف من الشهور الأخرى. تبقى تنسيقات الصف في Excel.', danger: true, okLabel: 'حذف' }))
      if (commit('حذف صف شهري', (m) => deleteMonthRecord(m, r.month, r.row))) toast('تم حذف الصف', 'ok', true);
  };

  const copyPrev = async () => {
    if (month === 1) return;
    if (!(await confirmDialog(`نسخ بيانات الموظفين (الهوية فقط) من ${MONTH_NAMES[month - 2]} إلى ${MONTH_NAMES[month - 1]}؟`, { detail: 'الدرجات والزيارات تبقى فارغة، ولا يُكرَّر أي كود موجود.' }))) return;
    let added = 0;
    if (commit('نسخ الموظفين من الشهر السابق', (m) => { const r = copyRosterFromPrevious(m, month); added = r.added; return r.model; })) toast(`تمت إضافة ${added} موظف`, 'ok', true);
  };

  return (
    <>
      <div className="pagehead"><div><h1>التقييم الشهري</h1></div></div>
      <div className="tabs" role="tablist">
        {MONTH_NAMES.map((n, i) => {
          const c = model.months.filter((r) => r.month === i + 1).length;
          return <button key={n} role="tab" aria-selected={month === i + 1} className={`tab ${month === i + 1 ? 'active' : ''}`} onClick={() => { setMonth(i + 1); setPage(1); }}>{n}<small>{c}</small></button>;
        })}
      </div>
      <div className="filters">
        <button className="btn primary" onClick={() => setAdding(true)} disabled={free <= 0}><Icon name="plus" /> إضافة موظف لشهر {MONTH_NAMES[month - 1]}</button>
        <button className="btn" onClick={copyPrev} disabled={month === 1 || free <= 0}>نسخ الموظفين من الشهر السابق</button>
      </div>
      <div className="tablewrap fit">
        {recs.length === 0 ? <Empty>لا توجد بيانات في هذا الشهر</Empty> : (
          <table className="grid mgrid">
            <colgroup>
              <col className="c-row" /><col className="c-emp" /><col className="c-org" /><col className="c-job" /><col className="c-num" />
              {SCORE_SHORT.map((_, i) => <col key={i} className="c-num" />)}<col className="c-tot" /><col className="c-act" />
            </colgroup>
            <thead>
              <tr>
                <th>صف</th><th className="th-s">الموظف / الكود</th><th className="th-s">القطاع / المحافظة</th><th className="th-s">الوظيفة / الالتحاق</th>
                <th title={`${MONTH_NAMES[month - 1]} (زيارات)`}>زيارات<small>{MONTH_NAMES[month - 1]}</small></th>
                {SCORE_SHORT.map((s, i) => <th key={i} title={SCORE_HEADERS[i]}>{s}</th>)}
                <th>الإجمالي</th><th />
              </tr>
            </thead>
            {paged.map((r) => {
              const issues = validateMonthRecord(model, r, r);
              const joined = typeof r.join === 'number' ? serialToISO(r.join, model.date1904).split('-').reverse().join('/') : r.join;
              return (
                <tbody key={r.row} className="rec" data-rec-row={r.row}>
                  <tr className="main">
                    <td className="c rownum" data-label="صف">{r.row - base}</td>
                    <td className="emp"><b>{r.name || <i className="note">بدون اسم</i>}</b><span className="sub num">{String(r.code ?? '')}</span></td>
                    <td className="org"><span>{r.sector}</span><span className="sub">{r.gov.replace('محافظه - ', '')}</span></td>
                    <td className="job"><span>{r.job}</span><span className="sub num">{joined}</span></td>
                    <td className="in visit" data-label="الزيارات"><CellInput value={r.visits} bad={r.visits !== null && !isIntInRange(r.visits, 0)} title={typeof r.visits === 'string' ? 'نص — يُحسب 0 وتُحفظ القيمة كما هي' : 'عدد الزيارات'} onCommit={(v) => upd(r, { visits: v })} /></td>
                    {r.scores.map((s, i) => (
                      <td key={i} className="in" data-label={SCORE_SHORT[i]}><CellInput value={s} bad={s !== null && !isIntInRange(s, 1, 5)} title={`${SCORE_HEADERS[i]} (1–5)`} onCommit={(v) => {
                        if (typeof v === 'number' && !isIntInRange(v, 1, 5)) toast('التقييم يجب أن يكون رقماً صحيحاً من 1 إلى 5 (تم الحفظ مع تنبيه)', 'info');
                        upd(r, { scores: r.scores.map((x, j) => (j === i ? v : x)) });
                      }} /></td>
                    ))}
                    <td className="tot" data-label="الإجمالي"><b>{monthTotal(r)}</b></td>
                    <td className="acts">
                      {issues.some((i) => i.field === 'code') && <span className="warnchip" title={issues.find((i) => i.field === 'code')!.message}>كود</span>}
                      <button className="rowbtn" onClick={() => setEditing(r)} aria-label="تعديل" title="تعديل"><Icon name="edit" /></button>
                      <button className="rowbtn danger" onClick={() => del(r)} aria-label="حذف" title="حذف"><Icon name="trash" /></button>
                    </td>
                  </tr>
                  <tr className="notes">
                    <td colSpan={15}><label><span>ملاحظات</span><TextCell value={r.notes} onCommit={(v) => upd(r, { notes: v })} /></label></td>
                  </tr>
                </tbody>
              );
            })}
          </table>
        )}
      </div>
      <Pagination total={recs.length} page={page} size={size} onPage={setPage} onSize={(n) => { setSize(n); setPage(1); }} />
      {adding && <AddModal model={model} month={month} onAdded={(code) => setJustAdded(codeKey(code))} onClose={() => setAdding(false)} />}
      {editing && <RecordModal model={model} initial={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function RecordForm({ model, rec, setRec, original, hideIdentity }: { model: AppModel; rec: MonthRecord; setRec: (r: MonthRecord) => void; original?: MonthRecord; hideIdentity?: boolean }) {
  const issues = validateMonthRecord(model, rec, original);
  const of = (f: string) => issues.filter((i) => i.field === f);
  const text = (k: 'name' | 'job' | 'notes') => <input type="text" value={rec[k]} onChange={(e) => setRec({ ...rec, [k]: e.target.value })} />;
  return (
    <>
      <div className="form">
        {!hideIdentity && (<>
        <Field label="الكود" issues={of('code')}>
          <input type="text" inputMode="numeric" value={rec.code === null ? '' : String(rec.code)} onChange={(e) => setRec({ ...rec, code: e.target.value.trim() === '' ? null : /^\d+$/.test(e.target.value.trim()) ? Number(e.target.value.trim()) : e.target.value })} />
        </Field>
        <Field label="اسم الموظف" issues={of('name')}>{text('name')}</Field>
        <Field label="القطاع" issues={of('sector')}><input list="dl-sectors" value={rec.sector} onChange={(e) => setRec({ ...rec, sector: e.target.value })} /></Field>
        <Field label="المحافظة" issues={of('gov')}><input list="dl-govs" value={rec.gov} onChange={(e) => setRec({ ...rec, gov: e.target.value })} /></Field>
        <Field label="الوظيفة">{text('job')}</Field>
        <Field label="تاريخ الالتحاق" issues={of('join')}>
          <input type="date" value={typeof rec.join === 'number' ? serialToISO(rec.join, model.date1904) : ''} onChange={(e) => setRec({ ...rec, join: e.target.value ? isoToSerial(e.target.value, model.date1904) : null })} />
        </Field>
        </>)}
        <Field label={`عدد الزيارات في ${MONTH_NAMES[rec.month - 1]}`} issues={of('visits')}>
          <input type="text" inputMode="numeric" value={rec.visits === null ? '' : String(rec.visits)} onChange={(e) => setRec({ ...rec, visits: parseCell(e.target.value) })} />
        </Field>
      </div>
      <h3 style={{ margin: '14px 0 8px', fontSize: 14 }}>معايير التقييم (1 – 5)</h3>
      <div className="scores">
        {rec.scores.map((s, i) => (
          <Field key={i} label={`${i + 1}. ${SCORE_SHORT[i]}`} issues={of(`s${i + 1}`)}>
            <input type="number" min={1} max={5} step={1} value={typeof s === 'number' ? s : ''} placeholder={typeof s === 'string' ? s : ''}
              onChange={(e) => setRec({ ...rec, scores: rec.scores.map((x, j) => (j === i ? (e.target.value === '' ? null : Number(e.target.value)) : x)) })} />
          </Field>
        ))}
      </div>
      <div className="form" style={{ marginTop: 12 }}>
        <Field label="ملاحظات" full><textarea rows={3} value={rec.notes} onChange={(e) => setRec({ ...rec, notes: e.target.value })} /></Field>
      </div>
      <div className="rowtotal">الإجمالي: <b>{monthTotal(rec)}</b></div>
    </>
  );
}

function AddModal({ model, month, onClose, onAdded }: { model: AppModel; month: number; onClose: () => void; onAdded: (code: Raw) => void }) {
  const roster = buildRoster(model).rows;
  const inMonth = new Set(model.months.filter((r) => r.month === month).map((r) => codeKey(r.code)));
  const candidates = roster.filter((e) => !inMonth.has(String(e.code)));
  const [mode, setMode] = useState<'existing' | 'new'>(candidates.length ? 'existing' : 'new');
  const [pick, setPick] = useState(candidates[0] ? String(candidates[0].code) : '');
  const [rec, setRec] = useState<MonthRecord>({ ...blankRecord(month, 0), row: 0 });

  const base = (): MonthRecord => {
    if (mode === 'new') return rec;
    const e = roster.find((x) => String(x.code) === pick);
    return e ? { ...rec, code: e.code, sector: e.sector, gov: e.gov, name: e.name, join: e.join, job: e.job } : rec;
  };
  const cur = base();
  const issues = validateMonthRecord(model, cur);
  const blocked = issues.some((i) => i.level === 'error') || (mode === 'existing' && !pick);
  const save = () => {
    const { row: _r, ...rest } = cur;
    void _r;
    if (commit('إضافة موظف لشهر', (m) => addMonthRecord(m, rest))) { toast('تمت الإضافة', 'ok', true); onAdded(cur.code); onClose(); }
  };
  return (
    <Modal title={`إضافة موظف — ${MONTH_NAMES[month - 1]}`} onClose={onClose} wide>
      <div className="tabs">
        <button className={`tab ${mode === 'existing' ? 'active' : ''}`} onClick={() => setMode('existing')} disabled={!candidates.length}>موظف موجود في القائمة</button>
        <button className={`tab ${mode === 'new' ? 'active' : ''}`} onClick={() => setMode('new')}>موظف جديد</button>
      </div>
      {mode === 'existing' ? (
        <>
          <Field label="اختر الموظف">
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              {candidates.map((e) => <option key={String(e.code)} value={String(e.code)}>{e.name} — {e.code}</option>)}
            </select>
          </Field>
          <RecordForm model={model} rec={cur} hideIdentity setRec={(r) => setRec({ ...rec, visits: r.visits, scores: r.scores, notes: r.notes })} />
        </>
      ) : <RecordForm model={model} rec={rec} setRec={setRec} />}
      <div className="actions"><button className="btn primary" disabled={blocked} onClick={save}>إضافة</button><button className="btn" onClick={onClose}>إلغاء</button></div>
    </Modal>
  );
}

function RecordModal({ model, initial, onClose }: { model: AppModel; initial: MonthRecord; onClose: () => void }) {
  const [rec, setRec] = useState<MonthRecord>(structuredClone(initial));
  const blocked = validateMonthRecord(model, rec, initial).some((i) => i.level === 'error');
  const save = () => { if (commit('تعديل صف شهري', (m) => updateMonthRecord(m, initial.month, initial.row, rec))) { toast('تم الحفظ', 'ok', true); onClose(); } };
  return (
    <Modal title={`تعديل — ${MONTH_NAMES[initial.month - 1]} (صف ${initial.row})`} onClose={onClose} wide>
      <RecordForm model={model} rec={rec} setRec={setRec} original={initial} />
      <div className="actions"><button className="btn primary" disabled={blocked} onClick={save}>حفظ</button><button className="btn" onClick={onClose}>إلغاء</button></div>
    </Modal>
  );
}
void useStore;
export type { Raw };
