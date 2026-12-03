import { collection, defineContract, publicEvent, publicLoad, text, value } from '@luxel-framework/compiler/config';

export default defineContract({
  sheet: {
    load: publicLoad(),
    state: {
      sheet: {
        // Form rows: the person's draft, held by the browser. The load gives only the first, empty line.
        lines: collection({ key: 'id', fields: { qty: value(), note: text() } }),
      },
    },
    events: {
      // Carries the rows (the view's action declares fields={['lines']}): the server has the list.
      'sheet.add': publicEvent({ effect: 'read' }),
      // Does NOT carry the rows: the server has neither the list nor a load that returns it.
      'sheet.push': publicEvent({ effect: 'read' }),
    },
  },
});
