import { useState, type FormEvent } from 'react';
import { DEMO_CREDENTIALS } from '../catalog';
import { useBenchmarkReport } from '../useBenchmarkReport';

export interface LoginViewProps {
  /** SPA: label for the benchmark report. Astro reports from the page script. */
  variant?: string;
  /** The (anonymous) session's CSRF token; the form posts it as _csrf. */
  csrfToken: string;
  /** Server-side error from the previous attempt (form flow). */
  error?: string | null;
  username?: string;
  /**
   * SPA: log in through the API; resolves to an error message, or null on
   * success. Without it the form posts to /login (Astro, no JavaScript).
   */
  onLogin?: (username: string, password: string) => Promise<string | null>;
}

export default function LoginView({ variant, csrfToken, error = null, username: initialUsername = '', onLogin }: LoginViewProps) {
  useBenchmarkReport(variant);
  const [username, setUsername] = useState<string>(initialUsername);
  const [password, setPassword] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [message, setMessage] = useState<string | null>(error);

  const handleSubmit = onLogin
    ? async (event: FormEvent<HTMLFormElement>): Promise<void> => {
        event.preventDefault();
        if (loading) return;
        if (username.trim() === '' || password === '') {
          setMessage('Ingresa usuario y contraseña.');
          return;
        }
        setLoading(true);
        const result = await onLogin(username, password);
        if (result !== null) {
          setMessage(result);
          setLoading(false);
        }
      }
    : undefined;

  return (
    <div className="login">
      <section className="card login__card">
        <a className="brand" href="/">
          <span className="brand__mark" aria-hidden="true" />
          Banca Demo
        </a>
        <h1 className="login__title">Inicia sesión</h1>
        <p className="login__subtitle">Accede a tus cuentas y autoriza pagos.</p>

        <form
          className="form"
          method="post"
          action="/login"
          noValidate
          onSubmit={handleSubmit ? (event) => void handleSubmit(event) : undefined}
        >
          <input type="hidden" name="_csrf" value={csrfToken} />
          <label htmlFor="username">Usuario</label>
          <input
            id="username"
            name="username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            disabled={loading}
          />
          <label htmlFor="password">Contraseña</label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={loading}
          />
          <button className="button" type="submit" disabled={loading} aria-busy={loading}>
            {loading && <span className="spinner" aria-hidden="true" />}
            {loading ? 'Verificando…' : 'Entrar'}
          </button>
        </form>

        <div aria-live="polite">
          {message !== null && (
            <p className="notice notice--error" role="alert" data-testid="login-error">
              {message}
            </p>
          )}
        </div>

        <p className="login__hint">
          Demo: <code>{DEMO_CREDENTIALS.username}</code> / <code>{DEMO_CREDENTIALS.password}</code>
          <br />
          La sesión vive en una cookie HttpOnly: ningún script de la página puede leerla.
        </p>
      </section>
    </div>
  );
}
