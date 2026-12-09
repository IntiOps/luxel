import { allow, defineContract, publicLoad, text } from '@luxel-framework/compiler/config';

export default defineContract({
  hello: { subject: 'none', lockScope: 'user', load: publicLoad(), state: { greeting: { text: text() } }, events: { 'hello.wave': allow(['user'], { target: 'own' }) } },
});
