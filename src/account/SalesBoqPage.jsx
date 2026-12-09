import { useState, useEffect, useMemo } from "react";
import * as XLSX from "xlsx";
import { Upload, FileSpreadsheet, Search, RefreshCw, Download } from "lucide-react";
import { getEligibleForAccountsProjects, uploadDocument, saveProjectBoq } from "../operations/operationsApi";
import { DeleteBtn } from "../ActionButtons";

const API_BASE = import.meta.env.VITE_API_BASE_URL || "";

// Sales → BOQ: where each project's BOQ is uploaded, replaced or deleted. Operations (BOQ, Project Planning,
// Budget) reads the file saved here, so a replaced BOQ shows up there the next time a project is opened.
export default function SalesBoqPage() {
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("ALL"); // ALL | MISSING | UPLOADED
  const [busy, setBusy] = useState({});     // projectId -> true while uploading
  const [status, setStatus] = useState({}); // projectId -> { ok, msg }

  useEffect(() => {
    getEligibleForAccountsProjects()
      .then(setProjects)
      .catch(() => setLoadError("Couldn't load the projects."))
      .finally(() => setLoading(false));
  }, []);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects
      .filter(p => filter === "ALL" || (filter === "MISSING" ? !p.boqDocUrl : !!p.boqDocUrl))
      .filter(p => !q || `${p.name} ${p.location || ""} ${p.clientName || ""}`.toLowerCase().includes(q))
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  }, [projects, search, filter]);
  const missing = projects.filter(p => !p.boqDocUrl).length;

  const upload = (project, file) => {
    if (!file) return;
    if (project.boqDocUrl && !window.confirm(`Replace the BOQ for "${project.name}"?\n\nOperations (BOQ, Project Planning, Budget) will use the new file. Budget rates stay matched by BOQ No.`)) return;
    setStatus(s => ({ ...s, [project.id]: null }));
    const reader = new FileReader();
    reader.onload = async (ev) => {
      // Check it is a readable workbook before it replaces the project's BOQ.
      try {
        const wb = XLSX.read(new Uint8Array(ev.target.result), { type: "array" });
        if (!wb.SheetNames.length) throw new Error("empty");
      } catch {
        setStatus(s => ({ ...s, [project.id]: { ok: false, msg: "Not a readable Excel file (.xlsx / .xls)." } }));
        return;
      }
      setBusy(b => ({ ...b, [project.id]: true }));
      try {
        const url = await uploadDocument(file);
        await saveProjectBoq(project.id, url, file.name);
        setProjects(ps => ps.map(p => (p.id === project.id ? { ...p, boqDocUrl: url, boqFileName: file.name } : p)));
        setStatus(s => ({ ...s, [project.id]: { ok: true, msg: project.boqDocUrl ? "✓ BOQ replaced" : "✓ BOQ uploaded" } }));
      } catch {
        setStatus(s => ({ ...s, [project.id]: { ok: false, msg: "Upload failed — try again." } }));
      } finally {
        setBusy(b => ({ ...b, [project.id]: false }));
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // Removes the project's BOQ (the project no longer points at a file). Operations then shows "No BOQ";
  // Budget rows and planning activities already linked to its items are kept.
  const removeBoq = async (project) => {
    if (!window.confirm(`Delete the BOQ for "${project.name}"?\n\n"${project.boqFileName || "BOQ.xlsx"}" will be removed from this project. Operations (BOQ, Project Planning, Budget) will show no BOQ until a new one is uploaded. Saved budget rates and planned activities are kept.`)) return;
    setStatus(s => ({ ...s, [project.id]: null }));
    setBusy(b => ({ ...b, [project.id]: true }));
    try {
      await saveProjectBoq(project.id, "", "");
      setProjects(ps => ps.map(p => (p.id === project.id ? { ...p, boqDocUrl: null, boqFileName: null } : p)));
      setStatus(s => ({ ...s, [project.id]: { ok: true, msg: "✓ BOQ deleted" } }));
    } catch {
      setStatus(s => ({ ...s, [project.id]: { ok: false, msg: "Couldn't delete the BOQ — try again." } }));
    } finally {
      setBusy(b => ({ ...b, [project.id]: false }));
    }
  };

  const cell = { padding: "10px 12px", borderBottom: "1px solid #f1f5f9", fontSize: "var(--hz-text-sm)", color: "var(--hz-ink)", textAlign: "left", verticalAlign: "middle" };
  const head = { ...cell, fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "var(--hz-ink-2)", textTransform: "uppercase", letterSpacing: 0.3, background: "#f8fafc", borderBottom: "1px solid #e2e8f0" };
  const btnSt = (primary) => ({ display: "inline-flex", alignItems: "center", gap: 6, borderRadius: 8, padding: "7px 12px", fontSize: "var(--hz-text-sm)", fontWeight: 600, fontFamily: "inherit", cursor: "pointer", whiteSpace: "nowrap",
    border: `1.5px solid ${primary ? "#0d9488" : "#e2e8f0"}`, background: primary ? "#0d9488" : "#fff", color: primary ? "var(--hz-on-dark, #fff)" : "var(--hz-ink)" });

  return (
    <div className="ops-shell" style={{ padding: "20px 16px", maxWidth: 1200, margin: "0 auto" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", marginBottom: 4 }}>
        <div style={{ fontSize: "var(--hz-text-xl)", fontWeight: 700, color: "var(--hz-ink)" }}>Project BOQ</div>
        {!loading && <div style={{ fontSize: "var(--hz-text-sm)", color: missing ? "#b45309" : "#15803d" }}>{missing ? `${missing} of ${projects.length} projects have no BOQ yet` : `All ${projects.length} projects have a BOQ`}</div>}
      </div>
      <div style={{ fontSize: "var(--hz-text-sm)", color: "var(--hz-muted)", marginBottom: 14 }}>
        Upload, replace or delete each project's BOQ here. Operations uses it for BOQ items, Project Planning and the Budget.
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <div style={{ position: "relative", flex: "1 1 260px", maxWidth: 380 }}>
          <Search size={15} style={{ position: "absolute", left: 11, top: 11, color: "var(--hz-faint)" }} />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search project, location or client…" aria-label="Search projects"
            style={{ width: "100%", boxSizing: "border-box", padding: "9px 12px 9px 34px", border: "1.5px solid #e2e8f0", borderRadius: 9, fontSize: "var(--hz-text-sm)", fontFamily: "inherit", background: "#fff" }} />
        </div>
        <select value={filter} onChange={e => setFilter(e.target.value)} aria-label="Filter"
          style={{ border: "1.5px solid #e2e8f0", borderRadius: 9, padding: "8px 10px", fontSize: "var(--hz-text-sm)", fontFamily: "inherit", background: "#fff" }}>
          <option value="ALL">All projects</option>
          <option value="MISSING">No BOQ yet</option>
          <option value="UPLOADED">BOQ uploaded</option>
        </select>
      </div>

      {loading ? (
        <div style={{ color: "var(--hz-muted)", fontSize: "var(--hz-text-sm)", padding: 20 }}>Loading projects…</div>
      ) : loadError ? (
        <div style={{ color: "#b91c1c", fontSize: "var(--hz-text-sm)", padding: 20 }}>{loadError}</div>
      ) : (
        <div className="ops-scroll" style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
            <thead>
              <tr>
                <th style={head}>Project</th>
                <th style={head}>Type</th>
                <th style={head}>BOQ</th>
                <th style={{ ...head, textAlign: "right" }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr><td colSpan={4} style={{ ...cell, textAlign: "center", color: "var(--hz-muted)", padding: 30 }}>No projects match.</td></tr>
              )}
              {shown.map(p => {
                const st = status[p.id];
                return (
                  <tr key={p.id}>
                    <td style={cell}>
                      <div style={{ fontWeight: 700 }}>{p.name}</div>
                      <div style={{ fontSize: "var(--hz-text-xs)", color: "var(--hz-muted)" }}>{[p.location, p.clientName].filter(Boolean).join(" · ") || "—"}</div>
                    </td>
                    <td style={{ ...cell, color: "var(--hz-ink-2)" }}>{p.projectType || "—"}</td>
                    <td style={cell}>
                      {p.boqDocUrl ? (
                        <a href={`${API_BASE}${p.boqDocUrl}`} download={p.boqFileName || "BOQ.xlsx"} title="Download this BOQ"
                          style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#0f766e", fontWeight: 600, textDecoration: "none" }}>
                          <FileSpreadsheet size={15} /> {p.boqFileName || "BOQ.xlsx"} <Download size={13} />
                        </a>
                      ) : (
                        <span style={{ fontSize: "var(--hz-text-xs)", fontWeight: 700, color: "#b45309", background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 99, padding: "2px 10px" }}>No BOQ yet</span>
                      )}
                      {st && <div style={{ fontSize: "var(--hz-text-xs)", marginTop: 4, color: st.ok ? "#15803d" : "#b91c1c", fontWeight: 600 }}>{st.msg}</div>}
                    </td>
                    <td style={{ ...cell, textAlign: "right", whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <label style={{ ...btnSt(!p.boqDocUrl), opacity: busy[p.id] ? 0.6 : 1, pointerEvents: busy[p.id] ? "none" : "auto" }}>
                        {busy[p.id] ? "Uploading…" : p.boqDocUrl ? <><RefreshCw size={14} /> Replace BOQ</> : <><Upload size={14} /> Upload BOQ</>}
                        <input type="file" accept=".xlsx,.xls" style={{ display: "none" }}
                          onChange={e => { upload(p, e.target.files?.[0]); e.target.value = ""; }} />
                      </label>
                      {p.boqDocUrl && <DeleteBtn title="Delete BOQ" aria-label={`Delete BOQ for ${p.name}`} disabled={!!busy[p.id]} onClick={() => removeBoq(p)} />}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
