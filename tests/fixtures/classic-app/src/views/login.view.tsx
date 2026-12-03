import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';

// A static public view (luxel.config.ts): the same page for everyone, served without a session.
// The form's values go to the server with the event; the server decides.
export default function Login() {
  return (
    <View title="Sign in" dataClass="public" className="page">
      <Stack as="section" className="card card--narrow">
        <Text id="title" as="h1">Sign in</Text>
        <Stack as="form" className="form">
          <Field name="username" label="Username" maxLength={64} required autoComplete="username" />
          <Field name="password" label="Password" type="password" maxLength={128} required autoComplete="current-password" />
          <Action id="signin" event="session.login" status="result" busyLabel="Signing in…" className="button">
            Sign in
          </Action>
        </Stack>
        <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
        <Text id="hint" as="p" className="hint">
          Development user: demo / demo-password (there is none when LUXEL_ENV=production).
        </Text>
      </Stack>
    </View>
  );
}
