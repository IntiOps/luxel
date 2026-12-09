import { collection, defineContract, publicEvent, publicLoad, text } from '@luxel-framework/compiler/config';

export default defineContract({
  report: { subject: 'none',
    // One report shared by every visitor: the lock scope of the view's writes (P4, ADR-068).
    lockScope: 'view',
    load: publicLoad(),
    state: {
      report: {
        // A short, fixed list, shown whole: exempt from policies.pageSize (10), bounded by maxItems.
        months: collection({ key: 'id', fields: { month: text(), total: text() }, page: false, maxItems: 12 }),
        // A table paginated on the server: the page size applies.
        agencies: collection({ key: 'id', fields: { name: text(), total: text() } }),
      },
    },
    events: {
      // A read that sets both lists whole.
      'report.refresh': publicEvent({ effect: 'read' }),
      // A read that brings the months to a new list (ctx.sync: removals, inserts, moves).
      'report.sync': publicEvent({ effect: 'read' }),
      // Writes: one inserts months one by one, the other sets the lists after its write.
      'report.add': publicEvent({ target: 'own' }),
      'report.save': publicEvent({ target: 'own' }),
    },
  },
});
