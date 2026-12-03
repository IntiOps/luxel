import type { SessionUser } from '../app-template/src/types';

export interface Session {
  id: string;
  csrfToken: string;
  user: SessionUser | null;
  createdAt: number;
  expiresAt: number;
  /** One-shot message for the next render of /login (form flow). */
  flash: { error: string; username: string } | null;
}

export declare const SESSION_COOKIE: string;
export declare function getSession(cookieHeader: string | null | undefined): Session | null;
export declare function getSessionById(id: string): Session | null;
export declare function createAnonymousSession(): Session;
export declare function authenticate(
  previous: Session | null,
  username: string,
  password: string,
): Session | null;
export declare function destroySession(session: Session | null): void;
export declare function checkCredentials(username: string, password: string): SessionUser | null;
export declare const SESSION_TTL_MS: Readonly<{ anonymous: number; authenticated: number }>;
export declare function csrfMatches(session: Session, token: unknown): boolean;
export declare function sessionCookie(session: Session): string;
export declare function clearedSessionCookie(): string;
