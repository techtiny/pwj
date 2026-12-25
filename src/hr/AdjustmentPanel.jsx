import { useCallback, useEffect, useState } from "react";
import { salaryApi } from "./hrApi";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const card = { background: "#fff", border: "1px solid #e2e8f0", borderRadius: 16, boxShadow: "0 1px 3px rgba(15,23,42,0.05)" };
const inputS = { padding: "9px 11px", border: "1.5px solid #e2e8f0", borderRadius: 8, fontSize: "var(--hz-text-md)", fontFamily: "inherit", outline: "none", background: "#fff", boxSizing: "border-box" };
const fmtAmt = (v) => "₹" + Math.abs(Number(v || 0)).toLocaleString("en-IN", { maximumFractionDigits: 2 });
const signed = (v) => { const n = Number(v || 0); return (n > 0 ? "+" : n < 0 ? "−" : "") + fmtAmt(n); };
const fmtDay = (d) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });

/** The payroll cycle running today: the 26th of last month to the 25th of this one (from the 26th it's next month's). */
function currentCycle() {
  const t = new Date();
  let y = t.getFullYear(), m = t.getMonth() + 1;
  if (t.getDate() >= 26) { m += 1; if (m > 12) { m = 1; y += 1; } }
  return { y, m };
}
const cycleLabel = (y, m) => `${fmtDay(new Date(y, m - 2, 26))} – ${fmtDay(new Date(y, m - 1, 25))}`;

/** Employee Master profile: this person's salary deductions / additions for a payroll cycle.
 *  Saved against their login's salary month, so they show on the Salary sheet's Deduction / Addition column. */
export default function AdjustmentPanel({ linkedUsername, user }) {
  const [{ y, m }, setCycle] = useState(currentCycle);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ type: "DEDUCTION", amount: "", comment: "" });
  const cur = currentCycle();
  const isCurrent = cur.y === y && cur.m === m;

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await salaryApi.itemsFor(linkedUsername, y, m, user?.username);
      setData(r.data?.data || null);
    } catch (e) { setData(null); setError(e.response?.data?.message || "Could not load entries"); }
  }, [linkedUsername, y, m, user?.username]);
  useEffect(() => { load(); }, [load]);

  const shift = (d) => setCycle(({ y, m }) => { let mm = m + d, yy = y; if (mm < 1) { mm = 12; yy--; } if (mm > 12) { mm = 1; yy++; } return { y: yy, m: mm }; });
  const amt = Number(form.amount);
  const valid = amt > 0 && form.comment.trim().length > 0;
  const by = user?.fullName || user?.username;

  async function add() {
    if (!valid || busy || !data) return;
    setBusy(true);
    try {
      const r = await salaryApi.addItem(data.userId, y, m, { type: form.type, amount: amt, comment: form.comment.trim(), username: user?.username, actionBy: by });
      setData(r.data?.data || null);
      setForm((f) => ({ ...f, amount: "", comment: "" }));
    } catch (e) { alert(e.response?.data?.message || "Could not add the entry"); }
    setBusy(false);
  }
  async function remove(it) {
    if (!window.confirm(`Remove this ${it.type === "ADDITION" ? "addition" : "deduction"} of ${fmtAmt(it.amount)} — "${it.comment}"?`)) return;
    setBusy(true);
    try {
      const r = await salaryApi.removeItem(data.userId, y, m, it.id, user?.username, by);
      setData(r.data?.data || null);
    } catch (e) { alert(e.response?.data?.message || "Could not remove the entry"); }
    setBusy(false);
  }

  const items = data?.items || [];
  const net = Number(data?.netAdjustment || 0);
  const typeBtn = (t, label, bg, fg) => (
    <button type="button" onClick={() => setForm((f) => ({ ...f, type: t }))}
      style={{ padding: "9px 14px", borderRadius: 8, fontWeight: 700, cursor: "pointer", fontSize: "var(--hz-text-sm)", fontFamily: "inherit",
        border: `1.5px solid ${form.type === t ? fg : "#e2e8f0"}`, background: form.type === t ? bg : "#fff", color: form.type === t ? fg : "var(--hz-muted)" }}>{label}</button>
  );

  return (
    <div style={{ ...card, padding: "18px 22px", marginBottom: 20 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: "var(--hz-text-lg)", fontWeight: 700, color: "var(--hz-ink)" }}>💰 Salary Deduction / Addition</div>
          <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-muted)", marginTop: 2 }}>Added here, shown automatically on the Salary sheet's Deduction / Addition column</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button onClick={() => shift(-1)} aria-label="Previous cycle" style={{ ...inputS, padding: "6px 10px", cursor: "pointer" }}>◀</button>
          <div style={{ textAlign: "center", minWidth: 150 }}>
            <div style={{ fontWeight: 700, fontSize: "var(--hz-text-md)", color: "var(--hz-ink)" }}>{MONTHS[m - 1]} {y}{isCurrent && <span style={{ marginLeft: 6, fontSize: "var(--hz-text-2xs)", background: "#dcfce7", color: "#15803d", borderRadius: 10, padding: "2px 7px" }}>Current</span>}</div>
            <div style={{ fontSize: "var(--hz-text-2xs)", color: "var(--hz-muted)" }}>{cycleLabel(y, m)}</div>
          </div>
          <button onClick={() => shift(1)} aria-label="Next cycle" style={{ ...inputS, padding: "6px 10px", cursor: "pointer" }}>▶</button>
          {!isCurrent && <button onClick={() => setCycle(currentCycle())} style={{ ...inputS, padding: "6px 10px", cursor: "pointer", fontSize: "var(--hz-text-xs)" }}>Current</button>}
        </div>
      </div>

      {error ? <div style={{ fontSize: "var(--hz-text-sm)", color: "#b91c1c" }}>{error}</div> : !data ? <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-faint)" }}>Loading…</div> : (
        <>
          {items.length === 0 ? (
            <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-faint)", padding: "4px 0 12px" }}>No deductions or additions for this cycle.</div>
          ) : (
            <div style={{ border: "1px solid #e2e8f0", borderRadius: 10, marginBottom: 14, overflow: "hidden" }}>
              {items.map((it, i) => {
                const isAdd = it.type === "ADDITION";
                return (
                  <div key={it.id || i} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "10px 14px", borderTop: i ? "1px solid #f1f5f9" : "none", background: isAdd ? "#f0fdf4" : "#fef2f2" }}>
                    <div style={{ fontWeight: 800, color: isAdd ? "#15803d" : "#b91c1c", minWidth: 110 }}>{isAdd ? "+" : "−"}{fmtAmt(it.amount)}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "var(--hz-text-md)", color: "var(--hz-ink)", wordBreak: "break-word" }}>{it.comment}</div>
                      <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)", marginTop: 2 }}>
                        {isAdd ? "Addition" : "Deduction"}{it.by ? ` · ${it.by}` : ""}{it.at ? ` · ${new Date(it.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}
                      </div>
                    </div>
                    {data.editable && <button onClick={() => remove(it)} disabled={busy} title="Remove" aria-label="Remove entry" style={{ background: "none", border: "none", cursor: "pointer", color: "#94a3b8", fontSize: 16 }}>✕</button>}
                  </div>
                );
              })}
              <div style={{ display: "flex", justifyContent: "space-between", padding: "10px 14px", borderTop: "1px solid #e2e8f0", background: "#f8fafc", fontWeight: 800 }}>
                <span>Net for {MONTHS[m - 1]}</span>
                <span style={{ color: net < 0 ? "#b91c1c" : net > 0 ? "#15803d" : "var(--hz-ink)" }}>{signed(net)}</span>
              </div>
            </div>
          )}
          {data.editable ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {typeBtn("DEDUCTION", "− Deduction", "#fef2f2", "#b91c1c")}
              {typeBtn("ADDITION", "+ Addition", "#f0fdf4", "#15803d")}
              <input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} placeholder="Amount ₹" style={{ ...inputS, width: 130 }} />
              <input value={form.comment} maxLength={300} onChange={(e) => setForm((f) => ({ ...f, comment: e.target.value }))} onKeyDown={(e) => { if (e.key === "Enter") add(); }}
                placeholder={form.type === "ADDITION" ? "Comment — e.g. Site allowance, incentive" : "Comment — e.g. Tool damage recovery, fine"} style={{ ...inputS, flex: 1, minWidth: 220 }} />
              <button onClick={add} disabled={!valid || busy}
                style={{ padding: "9px 16px", borderRadius: 8, border: "none", fontWeight: 700, fontFamily: "inherit", fontSize: "var(--hz-text-sm)",
                  background: form.type === "ADDITION" ? "#15803d" : "#b91c1c", color: "#fff", opacity: !valid || busy ? 0.5 : 1, cursor: !valid || busy ? "not-allowed" : "pointer" }}>
                {busy ? "Saving…" : "Add"}
              </button>
            </div>
          ) : data.lockedWhy && <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)" }}>{data.lockedWhy}</div>}
        </>
      )}
    </div>
  );
}
