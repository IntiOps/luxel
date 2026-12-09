import { allow, collection, defineContract, text } from '@luxel-framework/compiler/config';

export default defineContract({
  'surface-base': {
    subject: { kind: 'pick' },
    lockScope: 'user',
    load: allow(['user']),
    state: { rows: collection({ key: 'id', fields: { label: text() } }) },
    events: { 'surface.mark': allow(['user'], { target: 'subject', refs: { param: 'pick' } }) },
  },
  pollfill: {
    subject: { kind: 'pick' },
    lockScope: 'user',
    load: allow(['user']),
    state: { rows: collection({ key: 'id', fields: { label: text() } }) },
    events: {
      'poll.look': allow(['user'], { effect: 'read' }),
      'poll.mark': allow(['user'], { target: 'subject', refs: { param: 'pick' } }),
    },
  },
});
