// The sign-in screen of the route-table fixture, served at "/sign-in".
import { anyone, input, screen } from '@luxel-framework/server/screen';
import { Action, Field, Stack, Status, Text, View } from '@luxel-framework/ui';
import { checkCredentials } from '../../server/users.mjs';

const s = screen({
  state: {},
  messages: { invalid: 'Wrong username or password.' },
});

export default s.define({
  route: { path: '/sign-in', identity: 'username' },
  load: s.staticLoad(),
  events: {
    signIn: s.event(
      { policy: anyone({ effect: 'read' }), inputs: { username: input({ maxLength: 64, required: true }), password: input({ type: 'password', maxLength: 128, required: true }) } },
      async ({ username, password }, ctx) => {
        const user = checkCredentials(username, password);
        if (!user) return ctx.reject('VALIDATION', ctx.message.invalid());
        // A view id: the runtime goes to the view's id address, which redirects to its path.
        return ctx.signIn({ userId: user.id, roles: user.roles, displayName: user.name }).navigate('account');
      },
    ),
  },
  view: ({ events }) => (
    <View title="Sign in" dataClass="public" className="page">
      <Stack as="form" className="form">
        <Text id="title" as="h1">Sign in</Text>
        <Field for={events.signIn.inputs.username} label="Username" autoComplete="username" />
        <Field for={events.signIn.inputs.password} label="Password" autoComplete="current-password" />
        <Action id="submit" event={events.signIn} status="result" className="button">Sign in</Action>
        <Status id="result" errorClassName="notice" />
      </Stack>
    </View>
  ),
});
