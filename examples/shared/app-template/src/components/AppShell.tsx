import type { MouseEvent, ReactNode } from 'react';
import { NAV_ITEMS, PAGE_TITLES, type RouteId } from '../routes';

export interface AppShellProps {
  active: RouteId;
  /** The session bar: server-rendered HTML in Astro, a React component in the SPA. */
  session?: ReactNode;
  /**
   * Client-side navigation (SPA). Without it the links are plain anchors and
   * every click is a full page load (Astro's default multi-page model).
   */
  onNavigate?: (href: string) => void;
  children: ReactNode;
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
  );
}

export default function AppShell({ active, session, onNavigate, children }: AppShellProps) {
  return (
    <div className="shell">
      <aside className="shell__sidebar">
        <a className="brand" href="/">
          <span className="brand__mark" aria-hidden="true" />
          Banca Demo
        </a>
        <nav aria-label="Principal">
          <ul className="nav">
            {NAV_ITEMS.map((item) => (
              <li key={item.id}>
                <a
                  className="nav__link"
                  href={item.href}
                  aria-current={item.id === active ? 'page' : undefined}
                  onClick={
                    onNavigate
                      ? (event) => {
                          if (!isPlainLeftClick(event)) return;
                          event.preventDefault();
                          onNavigate(item.href);
                        }
                      : undefined
                  }
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <p className="shell__note">Datos simulados por el servidor de ejemplo.</p>
      </aside>
      <div className="shell__main">
        <header className="topbar">
          <h1 className="topbar__title">{PAGE_TITLES[active]}</h1>
          <div className="topbar__session">{session}</div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
