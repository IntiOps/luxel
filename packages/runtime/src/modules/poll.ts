// Runtime module "poll" (decision 15, Sprint 8, Scenario B): the refresh of a view that shows data
// changing on the server. The compiler renders the view's `<Action poll>` as a hidden button with
// `data-luxel-poll="<ms>"` (views.<id>.pollMs of luxel.config); this module presses it every <ms>.
// The core sends that event like any other (its version, its token, its CSRF token) and applies
// the answer: the zones whose version is newer than the page's, or nothing. The module holds no
// state, computes nothing and reads no data: it only clicks. A press while another event of the
// context is in flight is dropped by the core, like a double click.
for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-luxel-poll]')) {
  setInterval(() => button.click(), Number(button.dataset['luxelPoll']));
}
