// Runtime module "forms" (decision 15, Sprint 7): the options of select inputs. Loaded only by a
// view with a select. When the server sends a select's options (for example the result of a search
// it ran), they replace the select's options: created with createElement, value and textContent
// only. Which option is chosen stays the person's, and the server re-validates it on every event.
import type { ItemState } from '@luxel-framework/protocol';

export function options(select: HTMLElement, list: readonly ItemState[]): void {
  const chosen = (select as HTMLSelectElement).value;
  select.replaceChildren(
    ...list.map((item) => {
      const option = document.createElement('option');
      option.value = item.key;
      option.textContent = typeof item.text === 'string' ? item.text : '';
      return option;
    }),
  );
  (select as HTMLSelectElement).value = chosen;
}
