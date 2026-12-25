import { useEffect, useRef } from "react";
import { navParams, setNavParams, hrefWithParams, inPlace, paramName, liveHref } from "./nav";

// Shared top menu bar — see navbar.css. items: [{ key, label, icon?, badge? }]
// Each tab is a real link (…?<menu>=<key> on the current hash), so Ctrl/⌘-click or middle-click opens
// that tab in a new browser tab, and the open tab is kept in the address bar (survives a refresh).
export default function NavBar({ items, active, onChange, variant, ariaLabel, urlKey }) {
  const key = urlKey || paramName(ariaLabel);
  const keys = items.map(i => i.key).join("|");

  // Opened from a link: switch to the tab named in the address bar, once.
  const applied = useRef(false);
  useEffect(() => {
    if (applied.current) return;
    applied.current = true;
    const want = navParams().get(key);
    if (want && want !== active && items.some(i => i.key === want)) onChange(want);
  }, [keys]);

  // Keep the address bar on the open tab; drop it when this menu goes away.
  useEffect(() => { if (active) setNavParams({ [key]: active }); }, [active, key]);
  useEffect(() => () => setNavParams({ [key]: null }), [key]);

  return (
    <nav className={`nav-bar${variant === "inline" ? " nav-bar--inline" : ""}`} aria-label={ariaLabel}>
      {items.map(({ key: k, label, icon: Icon, badge }) => (
        <a key={k} {...liveHref(() => hrefWithParams({ [key]: k }))} className={`nav-btn${active === k ? " active" : ""}`}
          aria-current={active === k ? "page" : undefined} onClick={inPlace(() => onChange(k))}>
          {Icon && <Icon size={19} strokeWidth={2.1} />}
          {label}
          {badge ? <span className="nav-badge">{badge > 99 ? "99+" : badge}</span> : null}
        </a>
      ))}
    </nav>
  );
}
