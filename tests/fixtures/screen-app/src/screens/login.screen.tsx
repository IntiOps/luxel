// The sign-in screen: its messages, who may send its event, the handler and the view, in one file.
// The build reads the declarations and the view; the handler's server imports never run at build time.
import { anyone, input, screen } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import { checkCredentials } from '../../server/users.mjs';

const s = screen({
  state: {},
  messages: {
    missing: 'Enter your username and password.',
    // One message for an unknown user and a wrong password: it does not reveal who exists.
    invalid: 'Wrong username or password.',
  },
});

export default s.define({
  // A static public screen: one page for everyone, no session until the sign-in succeeds.
  // `identity` names the input the sign-in rate limit counts per account.
  route: { identity: 'username' },
  load: s.staticLoad(),
  events: {
    // Anyone may try to sign in; it reads the user store and changes no business data.
    signIn: s.event(
      {
        policy: anyone({ effect: 'read' }),
        inputs: { username: input({ maxLength: 64, required: true }), password: input({ type: 'password', maxLength: 128, required: true }) },
      },
      async ({ username, password }, ctx) => {
        if (username.trim() === '' || password === '') return ctx.reject('VALIDATION', ctx.message.missing());
        const user = await checkCredentials(username, password);
        if (!user) return ctx.reject('VALIDATION', ctx.message.invalid());
        // The framework opens a new session (new id and CSRF token) and sets the HttpOnly cookie.
        return ctx.signIn({ userId: user.id, roles: ['user'], displayName: user.name }).navigate('contacts');
      },
    ),
  },
  view: ({ events }) => (
    <View title="Sign in" dataClass="public" className="page page--narrow">
      <Stack as="form" className="card form">
        <Text id="title" as="h1">Sign in</Text>
        <Field for={events.signIn.inputs.username} label="Username" autoComplete="username" />
        <Field for={events.signIn.inputs.password} label="Password" autoComplete="current-password" />
        <Action id="submit" event={events.signIn} status="result" busyLabel="Signing in…" className="button">
          Sign in
        </Action>
        <Status id="result" errorClassName="notice notice--error" successClassName="notice notice--success" />
      </Stack>
    </View>
  ),
});
