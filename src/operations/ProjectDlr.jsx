import { useState, useEffect, useMemo } from "react";
import * as XLSX from "xlsx";
import { Plus, Save, Download, Trash2, Copy, HardHat } from "lucide-react";
import { getProjectDlr, saveProjectDlr, getProjectSchedule } from "./operationsApi";
import { card, cardLabel, cardValue, cardSub, GRID, th, td, inp, CELL_CSS, btn } from "./ProjectBudget";

// Operations → DLR (Daily Labour Report), laid out like "IPL_DLR_260929.xlsx": a project header,
// then one row per date + activity with the headcount of each labour category.

const GROUPS = [
  { label: "Gypsum",      subs: [["gypsumFitter", "Fitter"], ["gypsumHelper", "Helper"]] },
  { label: "Carpenter",   subs: [["carpenter", "Carpenter"], ["carpenterHelper", "Helper"]] },
  { label: "Electrician", subs: [["electricianSkilled", "Skilled"], ["electricianUnskilled", "Unskilled"]] },
  { label: "Painter",     subs: [["painter", null]] },
  { label: "Others",      subs: [["others", null]] },
  { label: "Helper",      subs: [["helperMc", "MC"], ["helperFc", "FC"]] },
];
const COUNT_FIELDS = GROUPS.flatMap(g => g.subs.map(s => s[0]));

const pad = (n) => String(n).padStart(2, "0");
const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const parse = (s) => { if (!s) return null; const [y, m, d] = String(s).slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };
const fmt = (s) => { const d = parse(s); return d ? d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : ""; };
const monthLabel = (ym) => { const d = parse(`${ym}-01`); return d ? d.toLocaleDateString("en-IN", { month: "long", year: "numeric" }) : ""; };
const toStr = (v) => (v === null || v === undefined ? "" : String(v));
const cnt = (v) => { if (v === "" || v == null) return null; const n = Number(v); return Number.isInteger(n) && n >= 0 ? n : NaN; };
const rowTotal = (r) => COUNT_FIELDS.reduce((t, f) => t + (cnt(r[f]) || 0), 0);

let seq = 0;
const newKey = () => `d${++seq}`;
const fromServer = (e) => ({ _key: newKey(), id: e.id, workDate: String(e.workDate || "").slice(0, 10), activity: e.activity || "", ...Object.fromEntries(COUNT_FIELDS.map(f => [f, toStr(e[f])])), _dirty: false });
const blank = (extra = {}) => ({ _key: newKey(), id: null, workDate: isoToday(), activity: "", ...Object.fromEntries(COUNT_FIELDS.map(f => [f, ""])), _dirty: true, ...extra });

// Defined outside the component so the inputs inside keep focus while typing.
function Field({ label, children, hint }) {
  return (
  <div style={{ display: "grid", gridTemplateColumns: "190px 1fr", alignItems: "center", gap: 8, padding: "5px 0", borderBottom: "1px dashed #e2e8f0" }}>
    <span style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", fontWeight: 600 }}>{label}</span>
    <span style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-ink)" }} title={hint}>{children || <span style={{ color: "var(--hz-faint)" }}>—</span>}</span>
  </div>
);
}

// Rows shown for today when nothing has been reported yet: one per Project Planning activity running today
// (planned start ≤ today ≤ planned finish, not finished), otherwise a few blank rows. They are drafts — not
// "unsaved changes" and never saved untouched; typing into one makes it a real row.
const BLANK_DRAFTS = 3;
function todayDrafts(rows, schedule) {
  const today = isoToday();
  if (rows.some(r => r.workDate === today)) return [];
  const running = (schedule?.activities || []).filter(a => {
    const s = a.plannedStart && String(a.plannedStart).slice(0, 10);
    const f = (a.plannedFinish && String(a.plannedFinish).slice(0, 10)) || s;
    return s && s <= today && today <= f && !a.actualFinish;
  });
  const names = [...new Set(running.map(a => a.description || a.boqDescription?.split("\n")[0] || "").filter(Boolean))];
  return (names.length ? names : Array(BLANK_DRAFTS).fill("")).map(activity => blank({ activity, _dirty: false, _draft: true }));
}

export default function ProjectDlr({ project, user, active, onDirtyChange }) {
  const [rows, setRows] = useState([]);
  const [deleted, setDeleted] = useState([]);
  const [header, setHeader] = useState({ architectContact: "", projectEngineer: "" });
  const [headerDirty, setHeaderDirty] = useState(false);
  const [schedule, setSchedule] = useState(null);
  const [month, setMonth] = useState(isoToday().slice(0, 7)); // "YYYY-MM", or "" for every date
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saveState, setSaveState] = useState("");
  const [saveError, setSaveError] = useState("");

  const applyServer = (d, sch) => {
    const saved = (d.entries || []).map(fromServer);
    setRows([...saved, ...todayDrafts(saved, sch)]);
    setHeader({ architectContact: d.header?.architectContact || "", projectEngineer: d.header?.projectEngineer || "" });
    setDeleted([]); setHeaderDirty(false);
  };

  useEffect(() => {
    setLoading(true); setLoadError("");
    Promise.all([getProjectDlr(project.id), getProjectSchedule(project.id).catch(() => null)])
      .then(([d, sch]) => { applyServer(d, sch); setSchedule(sch); })
      .catch(e => setLoadError(e?.response?.data?.message || "Couldn't load the DLR."))
      .finally(() => setLoading(false));
  }, [project.id]);

  // Floor / dates / activities come from Project Planning — refresh them whenever the tab is shown again.
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!active) return;
    if (seen) getProjectSchedule(project.id).then(setSchedule).catch(() => {});
    setSeen(true);
  }, [active]);

  const dirty = headerDirty || deleted.length > 0 || rows.some(r => r._dirty);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const touched = () => { if (saveState === "saved") setSaveState(""); };
  const update = (key, field, value) => { setRows(rs => rs.map(r => (r._key === key ? { ...r, [field]: value, _dirty: true } : r))); touched(); };
  const remove = (r) => { setRows(rs => rs.filter(x => x._key !== r._key)); if (r.id != null) setDeleted(d => [...d, r.id]); touched(); };
  const setHead = (field, value) => { setHeader(h => ({ ...h, [field]: value })); setHeaderDirty(true); touched(); };
  const showToday = () => { const m = isoToday().slice(0, 7); if (month && month !== m) setMonth(m); };
  const addRow = () => { setRows(rs => [...rs, blank()]); showToday(); touched(); };

  // Same crew as the last reported day: copy its rows to today.
  const lastDay = useMemo(() => rows.map(r => r.workDate).filter(d => d && d < isoToday()).sort().pop() || null, [rows]);
  const copyLastDay = () => {
    if (!lastDay) return;
    const src = rows.filter(r => r.workDate === lastDay);
    // Untouched default rows for today give way to the copied ones.
    setRows(rs => [...rs.filter(r => !(r._draft && !r._dirty && r.workDate === isoToday())), ...src.map(r => blank({ activity: r.activity, ...Object.fromEntries(COUNT_FIELDS.map(f => [f, r[f]])) }))]);
    showToday(); touched();
  };

  const save = async () => {
    // A new row with nothing in it (e.g. a default row typed into and cleared again) isn't saved.
    const changed = rows.filter(r => r._dirty && !(r.id == null && !r.activity.trim() && COUNT_FIELDS.every(f => r[f] === "")));
    const bad = changed.find(r => !r.workDate || COUNT_FIELDS.some(f => Number.isNaN(cnt(r[f]))));
    if (bad) { setSaveState("error"); setSaveError(!bad.workDate ? "Every row needs a date." : "Labour counts must be whole numbers (0 or more)."); return; }
    setSaveState("saving"); setSaveError("");
    try {
      const d = await saveProjectDlr(project.id, {
        header: headerDirty ? header : null,
        deletes: deleted,
        upserts: changed.map(r => ({ id: r.id, workDate: r.workDate, activity: r.activity, ...Object.fromEntries(COUNT_FIELDS.map(f => [f, cnt(r[f])])) })),
      });
      applyServer(d, schedule);
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      setSaveError(e?.response?.data?.message || "Couldn't save the DLR. Your changes are still here — try again.");
    }
  };

  // Rows on screen: the chosen month, by date (new rows stay where they were added within their date).
  const visible = useMemo(() => {
    const order = new Map(rows.map((r, i) => [r._key, i]));
    return rows.filter(r => !month || (r.workDate || "").startsWith(month))
      .sort((a, b) => (a.workDate || "9999").localeCompare(b.workDate || "9999") || order.get(a._key) - order.get(b._key));
  }, [rows, month]);

  const totals = useMemo(() => Object.fromEntries(COUNT_FIELDS.map(f => [f, visible.reduce((t, r) => t + (cnt(r[f]) || 0), 0)])), [visible]);
  const grand = COUNT_FIELDS.reduce((t, f) => t + totals[f], 0);
  const today = isoToday();
  const todayCount = rows.filter(r => r.workDate === today).reduce((t, r) => t + rowTotal(r), 0);
  const daysReported = new Set(visible.map(r => r.workDate)).size;
  const months = useMemo(() => [...new Set([today.slice(0, 7), ...rows.map(r => (r.workDate || "").slice(0, 7)).filter(Boolean)])].sort().reverse(), [rows]);

  const activityOptions = useMemo(() => [...new Set((schedule?.activities || []).map(a => a.description || a.boqDescription?.split("\n")[0]).filter(Boolean))], [schedule]);

  const startDate = schedule?.startDate, endDate = schedule?.completionDate;
  const durationDays = startDate && endDate ? Math.round((parse(endDate) - parse(startDate)) / 864e5) + 1 : null;
  const engineer = header.projectEngineer || schedule?.happizoRepresentative || "";

  const exportExcel = () => {
    const L = (label, value) => `${label.padEnd(22)}: - ${value || ""}`;
    const blankRow = () => Array(12).fill("");
    const line = (left, right) => { const r = blankRow(); r[0] = left; r[8] = right; return r; };
    const aoa = [
      line(L("Project Name", `M/s ${project.name}`), L("Project start date", fmt(startDate))),
      line(L("Project Location", project.location), L("Project duration", durationDays ? `${durationDays} days` : "")),
      line(L("Project Type", project.projectType), L("Project handover date", fmt(endDate))),
      line(L("Project Floor", schedule?.floorName), L("Project Engineer", engineer)),
      line(L("Architect Contact Number", header.architectContact), ""),
      (() => { const r = blankRow(); r[10] = "Page No:"; r[11] = 1; return r; })(),
      blankRow(),
      (() => { const r = blankRow(); r[0] = `Project - DLR${month ? ` (${monthLabel(month)})` : ""}`; return r; })(),
      ["Date", "Activity", "Gypsum", "", "Carpenter", "", "Electrician", "", "Painter", "Others", "Helper", ""],
      ["", "", "Fitter", "Helper", "Carpenter", "Helper", "Skilled", "Unskilled", "", "", "MC", "FC"],
      ...visible.map(r => [fmt(r.workDate), r.activity, ...COUNT_FIELDS.map(f => cnt(r[f]) ?? "")]),
      ["Total", "", ...COUNT_FIELDS.map(f => totals[f])],
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const m = (r1, c1, r2, c2) => ({ s: { r: r1, c: c1 }, e: { r: r2, c: c2 } });
    ws["!merges"] = [m(7, 0, 7, 11), m(8, 0, 9, 0), m(8, 1, 9, 1), m(8, 2, 8, 3), m(8, 4, 8, 5), m(8, 6, 8, 7), m(8, 8, 9, 8), m(8, 9, 9, 9), m(8, 10, 8, 11)];
    ws["!cols"] = [{ wch: 13 }, { wch: 40 }, ...Array(10).fill({ wch: 10 })];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "DLR");
    XLSX.writeFile(wb, `${project.name}_DLR${month ? "_" + month : ""}.xlsx`.replace(/[\\/:*?"<>|]/g, "-"));
  };

  if (loading) return <div style={{ padding: 30, color: "var(--hz-muted)", fontSize: "var(--hz-text-sm)" }}>Loading DLR…</div>;
  if (loadError) return <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, padding: "12px 14px", color: "#b91c1c", fontSize: "var(--hz-text-sm)" }}>{loadError}</div>;

  const headInp = { border: "1px solid #e2e8f0", borderRadius: 6, padding: "5px 8px", fontSize: "var(--hz-text-sm)", fontFamily: "inherit", width: "100%", maxWidth: 260, boxSizing: "border-box" };
  const fromPlan = "From Project Planning";
  const green = "#dcfce7";

  return (
    <div>
      {/* ── Project header (as on the DLR sheet) ── */}
      <div className="pp-header-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 32px", background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: "12px 18px", marginBottom: 14 }}>
        <div>
          <Field label="Project Name">M/s {project.name}</Field>
          <Field label="Project Location">{project.location}</Field>
          <Field label="Project Type">{project.projectType}</Field>
          <Field label="Project Floor" hint={fromPlan}>{schedule?.floorName}</Field>
          <Field label="Architect Contact Number">
            <input value={header.architectContact} onChange={e => setHead("architectContact", e.target.value)} placeholder="Phone number" inputMode="tel" style={headInp} />
          </Field>
        </div>
        <div>
          <Field label="Project start date" hint={fromPlan}>{fmt(startDate)}</Field>
          <Field label="Project duration" hint={fromPlan}>{durationDays ? `${durationDays} days` : ""}</Field>
          <Field label="Project handover date" hint={fromPlan}>{fmt(endDate)}</Field>
          <Field label="Project Engineer">
            <input value={header.projectEngineer} onChange={e => setHead("projectEngineer", e.target.value)} placeholder={schedule?.happizoRepresentative || "Name"} style={headInp} />
          </Field>
          <div style={{ fontSize: "var(--hz-text-2xs)", color: "var(--hz-faint)", paddingTop: 6 }}>Floor and dates come from Project Planning.</div>
        </div>
      </div>

      {/* ── Summary ── */}
      <div className="pp-stats" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 14, marginBottom: 14 }}>
        <div style={card}><div style={cardLabel}>Manpower today</div><div style={{ ...cardValue, color: "#0d9488" }}>{todayCount}</div><div style={cardSub}>{fmt(today)}</div></div>
        <div style={card}><div style={cardLabel}>Man-days {month ? `· ${monthLabel(month)}` : "· all dates"}</div><div style={{ ...cardValue, color: "#1d4ed8" }}>{grand}</div><div style={cardSub}>Sum of every headcount below</div></div>
        <div style={card}><div style={cardLabel}>Days reported</div><div style={{ ...cardValue, color: "var(--hz-ink)" }}>{daysReported}</div><div style={cardSub}>{visible.length} row{visible.length === 1 ? "" : "s"}</div></div>
      </div>

      {/* ── Toolbar ── */}
      <div className="pp-toolbar" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <button onClick={addRow} style={btn("secondary")}><Plus size={15} /> Add row</button>
        <button onClick={copyLastDay} disabled={!lastDay} title={lastDay ? `Copy the ${fmt(lastDay)} rows to today` : "No earlier day to copy"} style={btn(lastDay ? "secondary" : "disabled")}>
          <Copy size={15} /> Copy last day{lastDay ? ` (${fmt(lastDay)})` : ""}
        </button>
        <select value={month} onChange={e => setMonth(e.target.value)} aria-label="Month"
          style={{ border: "1.5px solid #e2e8f0", borderRadius: 8, padding: "7px 10px", fontSize: "var(--hz-text-sm)", fontFamily: "inherit", background: "#fff" }}>
          {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
          <option value="">All dates</option>
        </select>
        <button onClick={exportExcel} disabled={!visible.length} style={btn(visible.length ? "secondary" : "disabled")}><Download size={15} /> Export Excel</button>
        <div className="pp-spacer" style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ fontSize: "var(--hz-text-xs)", color: saveState === "error" ? "#b91c1c" : dirty ? "#b45309" : "var(--hz-muted)" }}>
            {saveState === "saving" ? "Saving…" : saveState === "error" ? saveError : dirty ? "Unsaved changes" : saveState === "saved" ? "✓ Saved" : ""}
          </span>
          <button onClick={save} disabled={!dirty || saveState === "saving"} style={btn(!dirty || saveState === "saving" ? "disabled" : "primary")}><Save size={15} /> Save DLR</button>
        </div>
      </div>

      {rows.some(r => r._draft && !r._dirty && r.workDate === today && (!month || today.startsWith(month))) && (
        <div style={{ background: "#f0fdfa", border: "1px solid #99f6e4", borderRadius: 10, padding: "9px 14px", fontSize: "var(--hz-text-sm)", color: "#115e59", marginBottom: 10 }}>
          {rows.some(r => r._draft && r.activity) ? "Today's rows are pre-filled with the activities running today in Project Planning" : "Today's rows are ready"} — enter the headcounts and save. Rows left empty aren't saved.
        </div>
      )}

      {/* ── DLR table ── */}
      {visible.length === 0 ? (
        <div style={{ background: "#fff", border: "1px dashed #cbd5e1", borderRadius: 12, padding: "40px 20px", textAlign: "center", color: "var(--hz-muted)", fontSize: "var(--hz-text-sm)" }}>
          <HardHat size={28} style={{ color: "#94a3b8", marginBottom: 8 }} />
          <div style={{ fontWeight: 700, color: "var(--hz-ink)", marginBottom: 4 }}>No labour reported {month ? `in ${monthLabel(month)}` : "yet"}</div>
          Use <b>Add row</b> to record today's activity and headcount.
        </div>
      ) : (
        <div className="pp-scroll" style={{ background: "#fff", border: GRID, borderRadius: 10, overflowX: "auto" }}>
          <style>{CELL_CSS}</style>
          <datalist id={`dlr-acts-${project.id}`}>{activityOptions.map(a => <option key={a} value={a} />)}</datalist>
          <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 1100, fontSize: "var(--hz-text-sm)" }}>
            <thead>
              <tr><th colSpan={14} style={{ ...th, background: "#f1f5f9", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink)" }}>Project - DLR</th></tr>
              <tr>
                <th rowSpan={2} style={{ ...th, background: green, width: 130 }}>Date</th>
                <th rowSpan={2} style={{ ...th, background: green, minWidth: 260, textAlign: "left" }}>Activity</th>
                {GROUPS.map(g => g.subs.length > 1
                  ? <th key={g.label} colSpan={2} style={{ ...th, background: green }}>{g.label}</th>
                  : <th key={g.label} rowSpan={2} style={{ ...th, background: green, width: 72 }}>{g.label}</th>)}
                <th rowSpan={2} style={{ ...th, width: 64 }}>Total</th>
                <th rowSpan={2} style={{ ...th, width: 40 }} aria-label="Remove" />
              </tr>
              <tr>{GROUPS.filter(g => g.subs.length > 1).flatMap(g => g.subs.map(([f, l]) => <th key={f} style={{ ...th, background: green, width: 72, fontWeight: 600 }}>{l}</th>))}</tr>
            </thead>
            <tbody>
              {visible.map((r, i) => {
                const firstOfDay = i === 0 || visible[i - 1].workDate !== r.workDate;
                return (
                  <tr key={r._key} className="bud-row" style={firstOfDay && i > 0 ? { borderTop: "2px solid #94a3b8" } : undefined}>
                    <td style={{ ...td, background: r.workDate === today ? "#f0fdfa" : undefined }}>
                      <input type="date" className={`bud-cell${!r.workDate ? " bad" : ""}`} value={r.workDate} onChange={e => update(r._key, "workDate", e.target.value)} style={{ ...inp, textAlign: "left" }} aria-label="Date" />
                    </td>
                    <td style={td}>
                      <input className="bud-cell" list={`dlr-acts-${project.id}`} value={r.activity} onChange={e => update(r._key, "activity", e.target.value)} placeholder="Activity" style={{ ...inp, textAlign: "left" }} aria-label="Activity" />
                    </td>
                    {COUNT_FIELDS.map(f => (
                      <td key={f} style={td}>
                        <input className={`bud-cell${Number.isNaN(cnt(r[f])) ? " bad" : ""}`} inputMode="numeric" value={r[f]} onChange={e => update(r._key, f, e.target.value)} style={{ ...inp, textAlign: "center" }} aria-label={f} />
                      </td>
                    ))}
                    <td style={{ ...td, padding: "7px 8px", textAlign: "center", fontWeight: 700, background: "#f8fafc" }}>{rowTotal(r) || ""}</td>
                    <td style={{ ...td, textAlign: "center", verticalAlign: "middle" }}>
                      <button onClick={() => remove(r)} aria-label="Remove row" title="Remove row" style={{ border: "none", background: "none", color: "#94a3b8", cursor: "pointer", padding: 4 }}><Trash2 size={15} /></button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2} style={{ ...td, padding: 8, fontWeight: 800, textAlign: "right", background: "#f1f5f9" }}>Total {month ? `(${monthLabel(month)})` : ""}</td>
                {COUNT_FIELDS.map(f => <td key={f} style={{ ...td, padding: 8, textAlign: "center", fontWeight: 800, background: "#f1f5f9" }}>{totals[f] || ""}</td>)}
                <td style={{ ...td, padding: 8, textAlign: "center", fontWeight: 800, background: "#f1f5f9" }}>{grand || ""}</td>
                <td style={{ ...td, background: "#f1f5f9" }} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
