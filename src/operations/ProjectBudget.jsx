import { useState, useEffect, useMemo } from "react";
import * as XLSX from "xlsx";
import { Plus, Save, Download, Trash2, Wallet } from "lucide-react";
import { getProjectBudget, saveProjectBudget } from "./operationsApi";

// Who can open a project's Budget tab (CEO, VP, OH, Planning, Admin/Accounts — per "Budget sheet format.xlsx").
// The backend enforces the same list: keep in sync with AppUser.BUDGET_ROLES.
export const BUDGET_ROLES = ["CEO", "VP", "OH", "ADMIN", "COSTING_PLANNING_ENGINEER"];

// The three cost heads of the sheet, each with a Planned and an Actual rate. Amount = Qty × Rate.
const HEADS = [
  { key: "Material", label: "For Material" },
  { key: "Labour",   label: "For Labour" },
  { key: "Subcon",   label: "For Sub-contract" },
];
const PHASES = [
  { key: "planned", label: "Planned", bg: "#eff6ff", fg: "#1d4ed8", border: "#bfdbfe" },
  { key: "actual",  label: "Actual",  bg: "#f0fdf4", fg: "#15803d", border: "#bbf7d0" },
];
const NUM_FIELDS = ["qty", ...PHASES.flatMap(p => HEADS.map(h => `${p.key}${h.key}Rate`))];

let keySeq = 0;
const newKey = () => `b${++keySeq}`;
const toStr = (v) => (v === null || v === undefined ? "" : String(v));
const num = (v) => { if (v === "" || v === null || v === undefined) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const round2 = (n) => Math.round(n * 100) / 100;
const amount = (row, phase, head) => { const q = num(row.qty), r = num(row[`${phase}${head}Rate`]); return q == null || r == null ? null : round2(q * r); };
const inr = (n) => (n == null ? "" : n.toLocaleString("en-IN", { maximumFractionDigits: 2 }));
const inrFull = (n) => `₹${(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

function fromServer(line) {
  const r = { _key: newKey(), id: line.id, boqNo: line.boqNo || "", description: line.description || "", unit: line.unit || "" };
  NUM_FIELDS.forEach(f => { r[f] = toStr(line[f]); });
  return r;
}
function toServer(row) {
  const out = { id: row.id ?? null, boqNo: row.boqNo, description: row.description, unit: row.unit };
  NUM_FIELDS.forEach(f => { out[f] = num(row[f]); });
  return out;
}
// The budget follows the project's BOQ: every BOQ item with a quantity is a row (in BOQ order), its BOQ No /
// description / unit / qty always taken from the BOQ; saved rates are matched back to it by BOQ No. Rows not
// in the BOQ (added by hand, or whose item left the BOQ) follow underneath and stay fully editable.
const normNo = (s) => String(s || "").trim().toLowerCase();
function syncWithBoq(rows, boqItems) {
  const items = (boqItems || []).filter(g => g.label && g.qty != null);
  if (!items.length) return rows.map(r => (r.fromBoq ? { ...r, fromBoq: false, boqRate: null, boqAmount: null } : r));
  const pool = [...rows];
  const fromBoq = items.map(g => {
    const i = pool.findIndex(r => normNo(r.boqNo) === normNo(g.label));
    const base = i >= 0 ? pool.splice(i, 1)[0] : blankRow();
    return { ...base, fromBoq: true, boqNo: String(g.label), description: g.description || "", unit: g.unit || "", qty: toStr(g.qty), ...boqRateAmount(g) };
  });
  return [...fromBoq, ...pool.map(r => ({ ...r, fromBoq: false, boqRate: null, boqAmount: null }))];
}

// The BOQ's own Rate / Amount (the quoted value), read from the BOQ sheet — never edited or saved here.
// Amount falls back to Qty × Rate when the sheet has a rate but no amount; zeros (unfilled formulas) count as blank.
function boqRateAmount(g) {
  const rate = Number.isFinite(g.rate) && g.rate !== 0 ? g.rate : null;
  let amt = Number.isFinite(g.amount) && g.amount !== 0 ? g.amount : null;
  if (amt == null && rate != null && Number.isFinite(g.qty)) amt = round2(g.qty * rate);
  return { boqRate: rate, boqAmount: amt };
}

const blankRow = (extra = {}) => ({ _key: newKey(), id: null, boqNo: "", description: "", unit: "", ...Object.fromEntries(NUM_FIELDS.map(f => [f, ""])), ...extra });

export default function ProjectBudget({ project, boqItems = [], boqLoading, hasBoq, onGoToBoq, onDirtyChange }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState(""); // "", "saving", "saved", "error"
  const [saveError, setSaveError] = useState("");
  const [info, setInfo] = useState("");

  useEffect(() => {
    setLoading(true); setLoadError("");
    getProjectBudget(project.id)
      .then(lines => { setRows(syncWithBoq(lines.map(fromServer), boqItems)); setDirty(false); })
      .catch(e => setLoadError(e?.response?.data?.message || "Couldn't load the budget."))
      .finally(() => setLoading(false));
  }, [project.id]);

  // The BOQ loads (or is replaced) separately — fold it in whenever it changes. Not an edit, so not "unsaved".
  useEffect(() => { if (!boqLoading) setRows(rs => syncWithBoq(rs, boqItems)); }, [boqItems, boqLoading]);

  useEffect(() => { onDirtyChange?.(dirty); }, [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const touch = () => { setDirty(true); setInfo(""); if (saveState === "saved") setSaveState(""); };
  const update = (key, field, value) => { setRows(rs => rs.map(r => (r._key === key ? { ...r, [field]: value } : r))); touch(); };
  const remove = (key) => { setRows(rs => rs.filter(r => r._key !== key)); touch(); };
  const addRow = () => { setRows(rs => [...rs, blankRow()]); touch(); };

  const save = async () => {
    const bad = rows.find(r => NUM_FIELDS.some(f => r[f] !== "" && num(r[f]) == null));
    if (bad) { setSaveState("error"); setSaveError(`BOQ ${bad.boqNo || "(blank)"}: quantities and rates must be numbers.`); return; }
    setSaveState("saving"); setSaveError("");
    try {
      const saved = await saveProjectBudget(project.id, rows.map(toServer));
      setRows(syncWithBoq(saved.map(fromServer), boqItems));
      setDirty(false);
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      setSaveError(e?.response?.data?.message || "Couldn't save the budget. Your changes are still here — try again.");
    }
  };

  // Totals per phase × head, plus each phase's grand total.
  const totals = useMemo(() => {
    const t = {};
    PHASES.forEach(p => {
      t[p.key] = { total: 0 };
      HEADS.forEach(h => {
        const s = rows.reduce((acc, r) => acc + (amount(r, p.key, h.key) || 0), 0);
        t[p.key][h.key] = round2(s);
        t[p.key].total = round2(t[p.key].total + s);
      });
    });
    t.boq = round2(rows.reduce((acc, r) => acc + (r.boqAmount || 0), 0));
    return t;
  }, [rows]);

  const exportExcel = () => {
    const title = [`Budget — ${project.name}`];
    // Columns: BOQ No, Description, Unit, Qty, BOQ Rate, BOQ Amount, then Planned ×6 and Actual ×6.
    const r2 = ["", "", "", "", "BOQ", "", "Planned", "", "", "", "", "", "Actual"];
    const r3 = ["BOQ No", "Description of work", "Unit", "Qty", "Rate", "Amount", ...PHASES.flatMap(() => HEADS.flatMap(h => [h.label, ""]))];
    const r4 = ["", "", "", "", "", "", ...PHASES.flatMap(() => HEADS.flatMap(() => ["Rate", "Amount"]))];
    const body = rows.map(r => [r.boqNo, r.description, r.unit, num(r.qty) ?? "", r.boqRate ?? "", r.boqAmount ?? "",
      ...PHASES.flatMap(p => HEADS.flatMap(h => [num(r[`${p.key}${h.key}Rate`]) ?? "", amount(r, p.key, h.key) ?? ""]))]);
    const foot = ["", "Total", "", "", "", totals.boq || "", ...PHASES.flatMap(p => HEADS.flatMap(h => ["", totals[p.key][h.key]]))];
    const ws = XLSX.utils.aoa_to_sheet([title, r2, r3, r4, ...body, foot]);
    const m = (r1, c1, r2_, c2) => ({ s: { r: r1, c: c1 }, e: { r: r2_, c: c2 } });
    ws["!merges"] = [m(0, 0, 0, 17), m(1, 4, 1, 5), m(1, 6, 1, 11), m(1, 12, 1, 17),
      m(2, 0, 3, 0), m(2, 1, 3, 1), m(2, 2, 3, 2), m(2, 3, 3, 3), m(2, 4, 3, 4), m(2, 5, 3, 5),
      ...[6, 8, 10, 12, 14, 16].map(c => m(2, c, 2, c + 1))];
    ws["!cols"] = [{ wch: 9 }, { wch: 50 }, { wch: 8 }, { wch: 9 }, { wch: 11 }, { wch: 13 }, ...Array(12).fill({ wch: 12 })];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Budget");
    XLSX.writeFile(wb, `Budget - ${project.name}.xlsx`.replace(/[\\/:*?"<>|]/g, "-"));
  };

  if (loading) return <div style={{ padding: 30, color: "var(--hz-muted)", fontSize: "var(--hz-text-sm)" }}>Loading budget…</div>;
  if (loadError) return <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, padding: "12px 14px", color: "#b91c1c", fontSize: "var(--hz-text-sm)" }}>{loadError}</div>;

  const variance = round2(totals.actual.total - totals.planned.total);

  return (
    <div>
      {/* ── Summary ── */}
      <div className="pp-stats" style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 14, marginBottom: 16 }}>
        <div style={card}>
          <div style={cardLabel}>BOQ value</div>
          <div style={{ ...cardValue, color: "var(--hz-ink)" }}>{totals.boq ? inrFull(totals.boq) : "—"}</div>
          <div style={cardSub}>{totals.boq
            ? (totals.planned.total ? `Planned cost is ${fmtPct(totals.planned.total / totals.boq * 100)}% of the BOQ value` : "From the BOQ's Rate / Amount columns")
            : "The BOQ has no rates or amounts"}</div>
        </div>
        {PHASES.map(p => (
          <div key={p.key} style={card}>
            <div style={cardLabel}>{p.label} budget</div>
            <div style={{ ...cardValue, color: p.fg }}>{inrFull(totals[p.key].total)}</div>
            <div style={cardSub}>{HEADS.map(h => `${h.key === "Subcon" ? "Sub-con" : h.key} ${inrFull(totals[p.key][h.key])}`).join(" · ")}</div>
          </div>
        ))}
        <div style={card}>
          <div style={cardLabel}>Variance (Actual − Planned)</div>
          <div style={{ ...cardValue, color: variance > 0 ? "var(--hz-danger, #b91c1c)" : "#15803d" }}>{variance > 0 ? "+" : variance < 0 ? "−" : ""}{inrFull(Math.abs(variance))}</div>
          <div style={cardSub}>{variance > 0 ? "Over budget" : variance < 0 ? "Under budget" : "On budget"}</div>
        </div>
      </div>

      {/* ── Toolbar ── */}
      <div className="pp-toolbar" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <button onClick={addRow} title="Add an item that isn't in the BOQ" style={btn("secondary")}><Plus size={15} /> Add row</button>
        <button onClick={exportExcel} disabled={!rows.length} style={btn(rows.length ? "secondary" : "disabled")}><Download size={15} /> Export Excel</button>
        {info && <span style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)" }}>{info}</span>}
        <div className="pp-spacer" style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ fontSize: "var(--hz-text-xs)", color: saveState === "error" ? "#b91c1c" : dirty ? "#b45309" : "var(--hz-muted)" }}>
            {saveState === "saving" ? "Saving…" : saveState === "error" ? saveError : dirty ? "Unsaved changes" : saveState === "saved" ? "✓ Saved" : ""}
          </span>
          <button onClick={save} disabled={!dirty || saveState === "saving"} style={btn(!dirty || saveState === "saving" ? "disabled" : "primary")}>
            <Save size={15} /> Save budget
          </button>
        </div>
      </div>

      {!hasBoq && !boqLoading && (
        <div style={{ background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 10, padding: "10px 14px", fontSize: "var(--hz-text-sm)", color: "#92400e", marginBottom: 12 }}>
          This project has no BOQ yet, so the budget has no BOQ items — add rows by hand. BOQ items appear here automatically once Sales uploads the BOQ (Sales → BOQ).
        </div>
      )}

      {rows.length === 0 ? (
        <div style={{ background: "#fff", border: "1px dashed #cbd5e1", borderRadius: 12, padding: "40px 20px", textAlign: "center", color: "var(--hz-muted)", fontSize: "var(--hz-text-sm)" }}>
          <Wallet size={28} style={{ color: "#94a3b8", marginBottom: 8 }} />
          <div style={{ fontWeight: 700, color: "var(--hz-ink)", marginBottom: 4 }}>No budget yet</div>
          {boqLoading ? "Loading the BOQ…" : "BOQ items appear here automatically. Add rows for anything outside the BOQ, then enter planned and actual rates."}
        </div>
      ) : (
        <div className="pp-scroll" style={{ background: "#fff", border: GRID, borderRadius: 10, overflowX: "auto" }}>
          <style>{CELL_CSS}</style>
          <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 1700, fontSize: "var(--hz-text-sm)" }}>
            <thead>
              <tr>
                <th rowSpan={3} style={{ ...th, width: 70 }}>BOQ No</th>
                <th rowSpan={3} style={{ ...th, minWidth: 260, textAlign: "left" }}>Description of work</th>
                <th rowSpan={3} style={{ ...th, width: 70 }}>Unit</th>
                <th rowSpan={3} style={{ ...th, width: 80 }}>Qty</th>
                <th colSpan={2} rowSpan={2} style={{ ...th, background: "#f1f5f9", color: "var(--hz-ink)" }} title="Rate and amount as quoted in the BOQ sheet">BOQ</th>
                {PHASES.map(p => <th key={p.key} colSpan={6} style={{ ...th, background: p.bg, color: p.fg, borderColor: p.border }}>{p.label}</th>)}
                <th rowSpan={3} style={{ ...th, width: 40 }} aria-label="Remove" />
              </tr>
              <tr>
                {PHASES.flatMap(p => HEADS.map(h => <th key={p.key + h.key} colSpan={2} style={{ ...th, background: p.bg, color: p.fg, borderColor: p.border }}>{h.label}</th>))}
              </tr>
              <tr>
                <th style={{ ...th, background: "#f1f5f9", fontWeight: 600, width: 90 }}>Rate</th>
                <th style={{ ...th, background: "#f1f5f9", fontWeight: 600, width: 110 }}>Amount</th>
                {PHASES.flatMap(p => HEADS.flatMap(h => [
                  <th key={p.key + h.key + "r"} style={{ ...th, background: p.bg, borderColor: p.border, fontWeight: 600 }}>Rate</th>,
                  <th key={p.key + h.key + "a"} style={{ ...th, background: p.bg, borderColor: p.border, fontWeight: 600 }}>Amount</th>,
                ]))}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r._key} className="bud-row">
                  {r.fromBoq ? (<>
                    <td style={{ ...td, ...fixed, textAlign: "center", fontWeight: 600 }}>{r.boqNo}</td>
                    <td style={{ ...td, ...fixed, minWidth: 260 }} title={r.description}>
                      <div style={{ display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden", whiteSpace: "pre-line", lineHeight: 1.4 }}>{r.description || "—"}</div>
                    </td>
                    <td style={{ ...td, ...fixed, textAlign: "center" }}>{r.unit}</td>
                    <td style={{ ...td, ...fixed, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{r.qty}</td>
                  </>) : (<>
                  <td style={td}><input className="bud-cell" value={r.boqNo} onChange={e => update(r._key, "boqNo", e.target.value)} style={{ ...inp, textAlign: "center" }} aria-label="BOQ No" /></td>
                  <td style={td}><textarea className="bud-cell" value={r.description} onChange={e => update(r._key, "description", e.target.value)}
                    rows={Math.min(4, Math.max(1, Math.ceil((r.description || "").length / 60), (r.description || "").split("\n").length))}
                    style={{ ...inp, minWidth: 260, resize: "none", textAlign: "left", lineHeight: 1.4 }} aria-label="Description of work" /></td>
                  <td style={td}><input className="bud-cell" value={r.unit} onChange={e => update(r._key, "unit", e.target.value)} style={{ ...inp, textAlign: "center" }} aria-label="Unit" /></td>
                  <td style={td}><input className={`bud-cell${r.qty !== "" && num(r.qty) == null ? " bad" : ""}`} inputMode="decimal" value={r.qty} onChange={e => update(r._key, "qty", e.target.value)} style={inp} aria-label="Qty" /></td>
                  </>)}
                  <td style={{ ...td, ...fixed, ...numCell }}>{r.boqRate != null ? inr(r.boqRate) : ""}</td>
                  <td style={{ ...td, ...fixed, ...numCell, fontWeight: 600 }}>{r.boqAmount != null ? inr(r.boqAmount) : ""}</td>
                  {PHASES.flatMap(p => HEADS.flatMap(h => {
                    const f = `${p.key}${h.key}Rate`;
                    const a = amount(r, p.key, h.key);
                    const over = p.key === "actual" && a != null && a > (amount(r, "planned", h.key) ?? 0);
                    return [
                      <td key={f} style={{ ...td, width: 90 }}><input className={`bud-cell${r[f] !== "" && num(r[f]) == null ? " bad" : ""}`} inputMode="decimal" value={r[f]} onChange={e => update(r._key, f, e.target.value)} style={inp} aria-label={`${p.label} ${h.label} rate`} /></td>,
                      <td key={f + "a"} style={{ ...td, padding: "7px 8px", background: p.key === "planned" ? "#f8fbff" : "#f7fdf9", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", color: over ? "#b91c1c" : "var(--hz-ink)", fontWeight: over ? 700 : 500 }}
                        title={over ? "Actual is above the planned amount" : undefined}>{inr(a)}</td>,
                    ];
                  }))}
                  <td style={{ ...td, textAlign: "center", verticalAlign: "middle" }}>
                    {!r.fromBoq && <button onClick={() => remove(r._key)} aria-label="Remove row" title="Remove row" style={{ border: "none", background: "none", color: "#94a3b8", cursor: "pointer", padding: 4 }}><Trash2 size={15} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4} style={{ ...td, padding: "8px", fontWeight: 700, background: "#f8fafc", textAlign: "right" }}>Total</td>
                <td style={{ ...td, background: "#f8fafc" }} />
                <td style={{ ...td, padding: "8px", background: "#f8fafc", ...numCell, fontWeight: 700 }}>{totals.boq ? inr(totals.boq) : ""}</td>
                {PHASES.flatMap(p => HEADS.flatMap(h => [
                  <td key={p.key + h.key + "r"} style={{ ...td, background: "#f8fafc" }} />,
                  <td key={p.key + h.key + "a"} style={{ ...td, padding: "8px", background: "#f8fafc", textAlign: "right", fontWeight: 700, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{inr(totals[p.key][h.key])}</td>,
                ]))}
                <td style={{ ...td, background: "#f8fafc" }} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

// BOQ-sourced cells: read-only text, lightly tinted so they read as "from the BOQ".
const fixed = { padding: "7px 8px", color: "var(--hz-ink)", background: "#fafafa" };
const numCell = { textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
const fmtPct = (n) => String(Math.round(n * 10) / 10);
export const card = { background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: "14px 16px" };
export const cardLabel = { fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.3 };
export const cardValue = { fontSize: 24, fontWeight: 800, margin: "4px 0 2px", fontVariantNumeric: "tabular-nums" };
export const cardSub = { fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)" };
export const GRID = "1px solid #cbd5e1";
export const th = { padding: "7px 8px", border: GRID, background: "#f8fafc", fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "var(--hz-ink-2)", textAlign: "center", whiteSpace: "nowrap" };
export const td = { padding: 0, border: GRID, verticalAlign: "top" };
// Spreadsheet-style cell: no box of its own — the grid line is the border; a teal outline shows the cell being edited.
export const inp = { display: "block", width: "100%", border: "none", borderRadius: 0, padding: "7px 8px", fontSize: "var(--hz-text-sm)", fontFamily: "inherit", color: "var(--hz-ink)", textAlign: "right", boxSizing: "border-box", background: "transparent", outline: "none" };
export const CELL_CSS = `.bud-cell:focus { box-shadow: inset 0 0 0 2px #0d9488; background: #f0fdfa; }
.bud-cell.bad { background: #fef2f2; box-shadow: inset 0 0 0 1px #fca5a5; }
.bud-row:hover td { background: #f8fafc; }`;

export function btn(kind) {
  const base = { display: "inline-flex", alignItems: "center", gap: 6, borderRadius: 8, padding: "8px 14px", fontSize: "var(--hz-text-sm)", fontWeight: 600, fontFamily: "inherit", cursor: "pointer", border: "1.5px solid transparent", whiteSpace: "nowrap" };
  if (kind === "primary") return { ...base, background: "#0d9488", color: "var(--hz-on-dark)" };
  if (kind === "secondary") return { ...base, background: "#fff", color: "var(--hz-ink)", borderColor: "#e2e8f0" };
  if (kind === "link") return { ...base, padding: 0, border: "none", background: "none", color: "#0d9488" };
  return { ...base, background: "#f1f5f9", color: "var(--hz-faint)", borderColor: "#e2e8f0", cursor: "not-allowed" };
}
