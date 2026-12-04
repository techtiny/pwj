import { useState, useEffect, useMemo, useCallback } from "react";
import * as XLSX from "xlsx";
import { Save, Download, CalendarClock, AlertTriangle } from "lucide-react";
import { getProjectSchedule, getProjectCashFlow, saveProjectCashFlow, getProjectBudget } from "./operationsApi";
import { card, cardLabel, cardValue, cardSub, GRID, th, td, inp, CELL_CSS, btn } from "./ProjectBudget";

// Operations → Cash Flow ("Cash flow planning.xlsx"): the planned cash outflow week by week.
// Weeks and activities come from the saved Project Planning schedule: an activity is listed
// under every week (Mon–Sun) its planned Start → Finish touches, and Material / Labour /
// Sub-contract are entered per activity per week. Only those amounts are stored here.

const HEADS = [
  { key: "material", label: "Material" },
  { key: "labour",   label: "Labour" },
  { key: "subcon",   label: "Sub contract" },
];

// ── Dates as plain "YYYY-MM-DD" strings, handled in local time (no timezone drift) ──
const parse = (s) => { if (!s) return null; const [y, m, d] = String(s).slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
const fmt = (s) => { const d = typeof s === "string" ? parse(s) : s; return d ? d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" }) : ""; };
const fmtShort = (d) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });

const num = (v) => { if (v === "" || v === null || v === undefined) return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const toStr = (v) => (v === null || v === undefined ? "" : String(v));
const round2 = (n) => Math.round(n * 100) / 100;
const inr = (n) => (n ? n.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "");
const inrFull = (n) => `₹${(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const cellKey = (activityId, week) => `${activityId}|${week}`;

export default function ProjectCashFlow({ project, active, onDirtyChange, onGoToPlanning }) {
  const [schedule, setSchedule] = useState(null);
  const [amounts, setAmounts] = useState({}); // "activityId|YYYY-MM-DD" -> { material, labour, subcon } (strings)
  const [budgetTotal, setBudgetTotal] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState("");
  const [saveError, setSaveError] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);

  const toAmounts = (entries) => Object.fromEntries(entries.map(e => [cellKey(e.activityId, String(e.weekStart).slice(0, 10)),
    { material: toStr(e.material), labour: toStr(e.labour), subcon: toStr(e.subcon) }]));

  useEffect(() => {
    setLoading(true); setLoadError("");
    Promise.all([getProjectSchedule(project.id), getProjectCashFlow(project.id), getProjectBudget(project.id).catch(() => null)])
      .then(([sch, entries, budget]) => {
        setSchedule(sch || { activities: [] });
        setAmounts(toAmounts(entries));
        if (budget) setBudgetTotal(round2(budget.reduce((t, l) => t + ["Material", "Labour", "Subcon"].reduce((s, h) => s + (Number(l.qty) || 0) * (Number(l[`planned${h}Rate`]) || 0), 0), 0)));
        setDirty(false);
      })
      .catch(e => setLoadError(e?.response?.data?.message || "Couldn't load the cash flow."))
      .finally(() => setLoading(false));
  }, [project.id]);

  // Pick up schedule changes saved in Project Planning whenever this tab is shown again.
  const refreshSchedule = useCallback(() => {
    getProjectSchedule(project.id).then(sch => setSchedule(sch || { activities: [] })).catch(() => {});
  }, [project.id]);
  const [seenActive, setSeenActive] = useState(false);
  useEffect(() => {
    if (!active) return;
    if (seenActive) refreshSchedule();
    setSeenActive(true);
  }, [active]);

  useEffect(() => { onDirtyChange?.(dirty); }, [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  // ── Weeks from the schedule ──
  const model = useMemo(() => {
    const acts = (schedule?.activities || []).map((a, i) => ({ ...a, no: i + 1 }));
    const byId = new Map(acts.map(a => [a.id, a]));
    const scheduled = acts.filter(a => a.id != null && parse(a.plannedStart));
    const unscheduled = acts.filter(a => !parse(a.plannedStart));
    // Amounts saved for an activity that has since been removed from the schedule.
    const orphanCount = Object.keys(amounts).filter(k => !byId.has(Number(k.split("|")[0]))).length;

    const starts = scheduled.map(a => parse(a.plannedStart));
    const projStart = parse(schedule?.startDate);
    if (projStart) starts.push(projStart);
    if (!scheduled.length) return { weeks: [], unscheduled, orphanCount, anchor: null };
    const anchor = monday(new Date(Math.min(...starts)));

    const weekMap = new Map(); // weekStart -> [{ activity, outside }]
    const put = (wk, a, outside) => { if (!weekMap.has(wk)) weekMap.set(wk, []); weekMap.get(wk).push({ a, outside }); };
    scheduled.forEach(a => {
      const s = monday(parse(a.plannedStart));
      const fin = parse(a.plannedFinish);
      const e = monday(fin && fin >= parse(a.plannedStart) ? fin : parse(a.plannedStart));
      for (let w = s; w <= e; w = addDays(w, 7)) put(iso(w), a, false);
    });
    // Amounts entered for a week the activity no longer runs in (its dates moved) stay visible, flagged.
    Object.keys(amounts).forEach(k => {
      const [id, wk] = k.split("|");
      const a = byId.get(Number(id));
      if (!a || !parse(a.plannedStart)) return;
      if (!(weekMap.get(wk) || []).some(x => x.a.id === a.id)) put(wk, a, true);
    });
    const weeks = [...weekMap.keys()].sort().map(wk => {
      const start = parse(wk);
      const n = Math.round((start - anchor) / (7 * 864e5)) + 1;
      const rows = weekMap.get(wk).sort((x, y) => x.a.no - y.a.no);
      return { wk, n, start, end: addDays(start, 6), rows };
    });
    return { weeks, unscheduled, orphanCount, anchor };
  }, [schedule, amounts]);

  const val = (aid, wk, h) => amounts[cellKey(aid, wk)]?.[h] ?? "";
  const setVal = (aid, wk, h, v) => {
    setAmounts(m => { const k = cellKey(aid, wk); return { ...m, [k]: { material: "", labour: "", subcon: "", ...m[k], [h]: v } }; });
    setDirty(true); if (saveState === "saved") setSaveState("");
  };

  // Totals per week (and running cumulative) plus the grand total.
  const totals = useMemo(() => {
    const grand = { material: 0, labour: 0, subcon: 0, total: 0 };
    let cum = 0;
    const byWeek = {};
    model.weeks.forEach(w => {
      const t = { material: 0, labour: 0, subcon: 0, total: 0 };
      w.rows.forEach(({ a }) => HEADS.forEach(h => { const n = num(val(a.id, w.wk, h.key)) || 0; t[h.key] += n; t.total += n; }));
      HEADS.forEach(h => { t[h.key] = round2(t[h.key]); grand[h.key] = round2(grand[h.key] + t[h.key]); });
      t.total = round2(t.total); grand.total = round2(grand.total + t.total);
      cum = round2(cum + t.total); t.cum = cum;
      byWeek[w.wk] = t;
    });
    return { grand, byWeek };
  }, [model, amounts]);

  const save = async () => {
    const live = new Set((schedule?.activities || []).map(a => a.id));
    const entries = [];
    for (const [k, v] of Object.entries(amounts)) {
      const [id, wk] = k.split("|");
      if (!live.has(Number(id))) continue; // activity removed from the schedule — drop its amounts
      if (HEADS.some(h => v[h.key] !== "" && num(v[h.key]) == null)) { setSaveState("error"); setSaveError("Amounts must be numbers."); return; }
      if (HEADS.every(h => !num(v[h.key]))) continue;
      entries.push({ activityId: Number(id), weekStart: wk, material: num(v.material), labour: num(v.labour), subcon: num(v.subcon) });
    }
    setSaveState("saving"); setSaveError("");
    try {
      const saved = await saveProjectCashFlow(project.id, entries);
      setAmounts(toAmounts(saved));
      setDirty(false);
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      setSaveError(e?.response?.data?.message || "Couldn't save the cash flow. Your changes are still here — try again.");
    }
  };

  const exportExcel = () => {
    const aoa = [[`Cash Outflow — ${project.name}`], ["BOQ NO", "Activity No", "Description of work", "Material delivery date", "Start date", "Finish date", "Material", "Labor", "Sub contract", "Total"]];
    const merges = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 9 } }];
    model.weeks.forEach(w => {
      const t = totals.byWeek[w.wk];
      merges.push({ s: { r: aoa.length, c: 0 }, e: { r: aoa.length, c: 5 } });
      aoa.push([`Week ${w.n} (${fmtShort(w.start)} – ${fmtShort(w.end)})`, "", "", "", "", "", t.material, t.labour, t.subcon, t.total]);
      w.rows.forEach(({ a }) => {
        const v = HEADS.map(h => num(val(a.id, w.wk, h.key)));
        aoa.push([a.boqNo || "", a.no, a.description || a.boqDescription || "", fmt(a.materialDeliveryDate), fmt(a.plannedStart), fmt(a.plannedFinish),
          ...v.map(x => x ?? ""), round2(v.reduce((s, x) => s + (x || 0), 0)) || ""]);
      });
    });
    aoa.push(["", "", "Total", "", "", "", totals.grand.material, totals.grand.labour, totals.grand.subcon, totals.grand.total]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!merges"] = merges;
    ws["!cols"] = [{ wch: 8 }, { wch: 10 }, { wch: 44 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 13 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Cash Flow");
    XLSX.writeFile(wb, `Cash Flow - ${project.name}.xlsx`.replace(/[\\/:*?"<>|]/g, "-"));
  };

  if (loading) return <div style={{ padding: 30, color: "var(--hz-muted)", fontSize: "var(--hz-text-sm)" }}>Loading cash flow…</div>;
  if (loadError) return <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 10, padding: "12px 14px", color: "#b91c1c", fontSize: "var(--hz-text-sm)" }}>{loadError}</div>;

  const { weeks, unscheduled, orphanCount } = model;
  const shownWeeks = hideEmpty ? weeks.filter(w => totals.byWeek[w.wk].total) : weeks;
  const peak = weeks.reduce((p, w) => (totals.byWeek[w.wk].total > (p?.t || 0) ? { w, t: totals.byWeek[w.wk].total } : p), null);
  const todayWk = iso(monday(new Date()));
  const yellow = "#fefce8";

  return (
    <div>
      {/* ── Summary ── */}
      <div className="pp-stats" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 14, marginBottom: 16 }}>
        <div style={card}>
          <div style={cardLabel}>Planned cash outflow</div>
          <div style={{ ...cardValue, color: "#1d4ed8" }}>{inrFull(totals.grand.total)}</div>
          <div style={cardSub}>{HEADS.map(h => `${h.label} ${inrFull(totals.grand[h.key])}`).join(" · ")}</div>
        </div>
        <div style={card}>
          <div style={cardLabel}>Peak week</div>
          <div style={{ ...cardValue, color: "var(--hz-ink)" }}>{peak ? inrFull(peak.t) : "—"}</div>
          <div style={cardSub}>{peak ? `Week ${peak.w.n} · ${fmtShort(peak.w.start)} – ${fmtShort(peak.w.end)}` : "No amounts entered yet"}</div>
        </div>
        <div style={card}>
          <div style={cardLabel}>Against planned budget</div>
          <div style={{ ...cardValue, color: budgetTotal && totals.grand.total > budgetTotal ? "#b91c1c" : "#15803d" }}>{budgetTotal ? inrFull(budgetTotal) : "—"}</div>
          <div style={cardSub}>{budgetTotal
            ? (totals.grand.total > budgetTotal ? `Cash flow is ${inrFull(totals.grand.total - budgetTotal)} over the budget` : `${inrFull(budgetTotal - totals.grand.total)} of the budget not yet planned`)
            : "No planned budget entered in the Budget tab"}</div>
        </div>
      </div>

      {/* ── Toolbar ── */}
      <div className="pp-toolbar" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <button onClick={exportExcel} disabled={!weeks.length} style={btn(weeks.length ? "secondary" : "disabled")}><Download size={15} /> Export Excel</button>
        {weeks.length > 0 && (
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--hz-text-sm)", color: "var(--hz-ink-2)", cursor: "pointer" }}>
            <input type="checkbox" checked={hideEmpty} onChange={e => setHideEmpty(e.target.checked)} /> Only weeks with amounts
          </label>
        )}
        <span style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-faint)" }}>Weeks, activities and dates come from Project Planning (saved schedule).</span>
        <div className="pp-spacer" style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ fontSize: "var(--hz-text-xs)", color: saveState === "error" ? "#b91c1c" : dirty ? "#b45309" : "var(--hz-muted)" }}>
            {saveState === "saving" ? "Saving…" : saveState === "error" ? saveError : dirty ? "Unsaved changes" : saveState === "saved" ? "✓ Saved" : ""}
          </span>
          <button onClick={save} disabled={!dirty || saveState === "saving"} style={btn(!dirty || saveState === "saving" ? "disabled" : "primary")}>
            <Save size={15} /> Save cash flow
          </button>
        </div>
      </div>

      {(unscheduled.length > 0 || orphanCount > 0) && (
        <div style={{ display: "flex", gap: 8, alignItems: "flex-start", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 10, padding: "10px 14px", fontSize: "var(--hz-text-sm)", color: "#92400e", marginBottom: 12 }}>
          <AlertTriangle size={16} style={{ flex: "none", marginTop: 2 }} />
          <div>
            {unscheduled.length > 0 && <div>{unscheduled.length} activit{unscheduled.length === 1 ? "y has" : "ies have"} no planned start date, so {unscheduled.length === 1 ? "it isn't" : "they aren't"} in any week (Activity No {unscheduled.map(a => a.no).join(", ")}).{onGoToPlanning && <> <button onClick={onGoToPlanning} style={btn("link")}>Set dates in Project Planning</button></>}</div>}
            {orphanCount > 0 && <div>{orphanCount} saved amount{orphanCount === 1 ? " belongs" : "s belong"} to activities removed from the schedule and will be dropped when you save.</div>}
          </div>
        </div>
      )}

      {weeks.length === 0 ? (
        <div style={{ background: "#fff", border: "1px dashed #cbd5e1", borderRadius: 12, padding: "40px 20px", textAlign: "center", color: "var(--hz-muted)", fontSize: "var(--hz-text-sm)" }}>
          <CalendarClock size={28} style={{ color: "#94a3b8", marginBottom: 8 }} />
          <div style={{ fontWeight: 700, color: "var(--hz-ink)", marginBottom: 4 }}>No scheduled activities yet</div>
          The cash flow is built week by week from the Project Planning schedule. Add activities with start and finish dates there and save the schedule.
          {onGoToPlanning && <div style={{ marginTop: 10 }}><button onClick={onGoToPlanning} style={btn("secondary")}><CalendarClock size={15} /> Open Project Planning</button></div>}
        </div>
      ) : (
        <div className="pp-scroll" style={{ background: "#fff", border: GRID, borderRadius: 10, overflowX: "auto" }}>
          <style>{CELL_CSS}</style>
          <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 1150, fontSize: "var(--hz-text-sm)" }}>
            <thead>
              <tr>
                <th style={{ ...th, width: 70 }}>BOQ No</th>
                <th style={{ ...th, width: 70 }}>Activity No</th>
                <th style={{ ...th, textAlign: "left", minWidth: 240 }}>Description of work</th>
                <th style={{ ...th, width: 105 }}>Material delivery</th>
                <th style={{ ...th, width: 95, background: yellow }}>Start date</th>
                <th style={{ ...th, width: 95, background: yellow }}>Finish date</th>
                {HEADS.map(h => <th key={h.key} style={{ ...th, width: 110 }}>{h.label}</th>)}
                <th style={{ ...th, width: 110 }}>Total</th>
              </tr>
            </thead>
            {shownWeeks.map(w => {
              const t = totals.byWeek[w.wk];
              const isNow = w.wk === todayWk;
              return (
                <tbody key={w.wk}>
                  <tr>
                    <td colSpan={6} style={{ ...td, padding: "8px 10px", background: isNow ? "#ccfbf1" : "#e0f2fe", fontWeight: 700, color: "var(--hz-ink)" }}>
                      Week {w.n} <span style={{ fontWeight: 500, color: "var(--hz-ink-2)" }}>· {fmtShort(w.start)} – {fmtShort(w.end)}</span>
                      {isNow && <span style={{ marginLeft: 8, fontSize: "var(--hz-text-2xs)", fontWeight: 700, color: "#0f766e", background: "#fff", borderRadius: 99, padding: "1px 8px" }}>This week</span>}
                      <span style={{ float: "right", fontWeight: 500, fontSize: "var(--hz-text-xs)", color: "var(--hz-ink-2)" }}>Cumulative {inrFull(t.cum)}</span>
                    </td>
                    {HEADS.map(h => <td key={h.key} style={{ ...td, ...money, background: isNow ? "#ccfbf1" : "#e0f2fe", fontWeight: 700 }}>{inr(t[h.key])}</td>)}
                    <td style={{ ...td, ...money, background: isNow ? "#ccfbf1" : "#e0f2fe", fontWeight: 800 }}>{inr(t.total)}</td>
                  </tr>
                  {w.rows.map(({ a, outside }) => {
                    const rowTotal = round2(HEADS.reduce((s, h) => s + (num(val(a.id, w.wk, h.key)) || 0), 0));
                    return (
                      <tr key={a.id} className="bud-row">
                        <td style={{ ...td, ...text, textAlign: "center" }}>{a.boqNo || "—"}</td>
                        <td style={{ ...td, ...text, textAlign: "center" }}>{a.no}</td>
                        <td style={{ ...td, ...text }}>
                          {a.description || a.boqDescription?.split("\n")[0] || <span style={{ color: "var(--hz-faint)" }}>(no description)</span>}
                          {outside && <div style={{ fontSize: "var(--hz-text-2xs)", color: "#b45309", marginTop: 2 }}>Activity no longer runs this week — move or clear this amount</div>}
                        </td>
                        <td style={{ ...td, ...text, textAlign: "center", whiteSpace: "nowrap" }}>{fmt(a.materialDeliveryDate)}</td>
                        <td style={{ ...td, ...text, textAlign: "center", whiteSpace: "nowrap", background: yellow }}>{fmt(a.plannedStart)}</td>
                        <td style={{ ...td, ...text, textAlign: "center", whiteSpace: "nowrap", background: yellow }}>{fmt(a.plannedFinish)}</td>
                        {HEADS.map(h => {
                          const v = val(a.id, w.wk, h.key);
                          return (
                            <td key={h.key} style={td}>
                              <input className={`bud-cell${v !== "" && num(v) == null ? " bad" : ""}`} inputMode="decimal" value={v}
                                onChange={e => setVal(a.id, w.wk, h.key, e.target.value)} style={inp}
                                aria-label={`Week ${w.n} activity ${a.no} ${h.label}`} />
                            </td>
                          );
                        })}
                        <td style={{ ...td, ...money, background: "#f8fafc" }}>{inr(rowTotal)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
            <tfoot>
              <tr>
                <td colSpan={6} style={{ ...td, padding: 8, fontWeight: 800, textAlign: "right", background: "#f1f5f9" }}>Total cash outflow</td>
                {HEADS.map(h => <td key={h.key} style={{ ...td, ...money, fontWeight: 800, background: "#f1f5f9" }}>{inr(totals.grand[h.key])}</td>)}
                <td style={{ ...td, ...money, fontWeight: 800, background: "#f1f5f9" }}>{inr(totals.grand.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

const text = { padding: "7px 8px", color: "var(--hz-ink)" };
const money = { padding: "7px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" };
