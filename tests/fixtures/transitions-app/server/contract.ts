import { defineContract, publicEvent, publicLoad } from '@luxel-framework/compiler/config';

export default defineContract({
  index: { state: {}, subject: 'none', load: publicLoad(), events: { 'form.submit': publicEvent({ target: 'own' }) }, lockScope: 'view' },
  detail: { state: {}, load: publicLoad(), events: {} },
});
