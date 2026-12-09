import { defineEvent, defineLoad, events, views } from '../.luxel/server.js';
import { actionItems, mark, resolveSelection, version } from './p02.mjs';

export const pollSubject = { kind: 'subject', view: 'pollfill', resource: 'pick', resolve: resolveSelection };
export const pollLoad = defineLoad(views.pollfill, (ctx) => ctx.snapshot(version(ctx.session.userId), { rows: actionItems(ctx.session.userId) }));
export const pollLook = defineEvent(events.pollLook, (_input, ctx) => ctx.set('rows', actionItems(ctx.session.userId)));
export const pollMark = defineEvent(events.pollMark, (_input, ctx) => {
  const user = ctx.session.userId;
  const record = mark(user, ctx.target ?? ctx.param);
  return record ? ctx.set('rows', actionItems(user)).version(version(user)) : ctx.reject('NOT_FOUND', 'No selection.');
});

export const surfaceSubject = { kind: 'subject', view: 'surface-base', resource: 'pick', resolve: resolveSelection };
export const surfaceLoad = defineLoad(views.surfaceBase, (ctx) => ctx.snapshot(version(ctx.session.userId), { rows: actionItems(ctx.session.userId) }));
// This event's inline result is statically known to be free of sign-in and cookies.
export const surfaceMark = defineEvent(events.surfaceMark, async (_input, ctx) => ctx.version(ctx.seen + 1));
