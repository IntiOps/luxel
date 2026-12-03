import { Action, Field, Row, Stack, Text, View } from '@luxel-framework/ui';
import { Notice } from '../components/Notice';

export default function Login() {
  return (
    <View title="Iniciar sesión" dataClass="internal" as="div" className="login">
      <Stack as="section" className="card login__card">
        <Row as="span" className="brand">
          <Row as="span" className="brand__mark" />
          <Text id="brand" as="span">Banca Demo</Text>
        </Row>
        <Text id="title" as="h1" className="login__title">Inicia sesión</Text>
        <Text id="subtitle" as="p" className="login__subtitle">Accede a tus cuentas y autoriza pagos.</Text>
        <Stack as="form" className="form">
          <Field name="username" label="Usuario" maxLength={64} required autoComplete="username" />
          <Field name="password" label="Contraseña" type="password" maxLength={128} required autoComplete="current-password" />
          <Action id="submit" event="session.login" status="error" busyLabel="Verificando…" className="button" busyClassName="spinner">
            Entrar
          </Action>
        </Stack>
        <Notice id="error" />
        <Text id="hint" as="p" className="login__hint">
          Demo: demo / luxel-demo. La sesión vive en una cookie HttpOnly: ningún script de la página puede leerla.
        </Text>
      </Stack>
    </View>
  );
}
