// Portal links: the hash holds the module plus where you are inside it, e.g.
//   #operations?project=14&project-menu=budget      #sales?sales-menu=boq
// so any tab / project can be opened in a new browser tab (Ctrl/⌘-click, middle-click,
// right-click → Open in new tab) or survive a refresh. App.jsx owns the module part;
// screens own their own params via setNavParams (replaceState — no extra Back steps).

const split = () => {
  const h = (typeof window !== "undefined" ? window.location.hash : "").replace(/^#\/?/, "");
  const i = h.indexOf("?");
  return { mod: i < 0 ? h : h.slice(0, i), query: i < 0 ? "" : h.slice(i + 1) };
};

/** The module part of the hash, decoded and lower-cased ("happizo info", "sales", …). */
export const hashModule = () => decodeURIComponent(split().mod).toLowerCase();

/** The params part of the hash. */
export const navParams = () => new URLSearchParams(split().query);

const build = (mod, params) => {
  const q = params.toString();
  return mod || q ? `#${mod}${q ? "?" + q : ""}` : "";
};

/** Set (value) or remove (null / "") params on the current hash, keeping the module. */
export function setNavParams(changes) {
  const { mod } = split();
  const p = navParams();
  Object.entries(changes).forEach(([k, v]) => (v == null || v === "" ? p.delete(k) : p.set(k, String(v))));
  const next = build(mod, p) || window.location.pathname + window.location.search;
  if (next !== (window.location.hash || "")) window.history.replaceState(window.history.state, "", next);
}

/** Link to the current module with these params changed (for an <a href>). */
export function hrefWithParams(changes) {
  const { mod } = split();
  const p = navParams();
  Object.entries(changes).forEach(([k, v]) => (v == null || v === "" ? p.delete(k) : p.set(k, String(v))));
  return build(mod, p) || "#";
}

/** Link to another module (its own params start empty). */
export const moduleHref = (key) => (key === "home" ? "#" : `#${key === "happizo-info" ? "Happizo Info" : key}`);

/** A click the browser should handle itself: open in a new tab / window. */
export const isNewTabClick = (e) => e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1;

/** onClick for an <a> that normally navigates in place: lets new-tab clicks through. */
export const inPlace = (fn) => (e) => { if (isNewTabClick(e)) return; e.preventDefault(); fn(e); };

/** Turns a menu label ("Sales menu") into its URL param name ("sales-menu"). */
export const paramName = (label) => String(label || "tab").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Props that keep an <a>'s href current at the moment it's used (hover, focus, press, right-click),
 *  because the address bar can change after the link was drawn. */
export const liveHref = (make) => {
  const set = (e) => { e.currentTarget.setAttribute("href", make()); };
  return { href: make(), onMouseEnter: set, onFocus: set, onMouseDown: set, onContextMenu: set };
};
