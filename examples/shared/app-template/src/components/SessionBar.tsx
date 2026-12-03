import type { FormEvent } from 'react';
import { initials } from '../catalog';
import type { SessionUser } from '../types';

export interface SessionBarProps {
  user: SessionUser;
  csrfToken: string;
  /**
   * SPA: log out through the API and navigate in-app. Without it this is a
   * plain HTML form (POST /logout), which works with JavaScript disabled.
   * Astro renders the same markup from SessionBar.astro.
   */
  onLogout?: () => void;
}

export default function SessionBar({ user, csrfToken, onLogout }: SessionBarProps) {
  const handleSubmit = onLogout
    ? (event: FormEvent<HTMLFormElement>): void => {
        event.preventDefault();
        onLogout();
      }
    : undefined;

  return (
    <form className="session" method="post" action="/logout" onSubmit={handleSubmit}>
      <input type="hidden" name="_csrf" value={csrfToken} />
      <span className="session__avatar" aria-hidden="true">
        {initials(user.displayName)}
      </span>
      <span className="session__name" data-testid="session-user">
        {user.displayName}
      </span>
      <button className="button button--ghost" type="submit">
        Cerrar sesión
      </button>
    </form>
  );
}
