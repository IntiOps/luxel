import { defineContract, publicEvent, publicLoad } from '@luxel-framework/compiler/config';

export default defineContract({
  index: { state: {}, load: publicLoad(), events: { 'form.submit': publicEvent() }, lockScope: 'view' },
  detail: { state: {}, load: publicLoad(), events: {} },
});
