// ADR-073 amendment 2 (F7): the no-JavaScript refresh of a page with pending values goes to a fixed address plus
// the mark. Routes have no parameters today (the route grammar of @luxel-framework/check refuses them); this
// guard and these cases fail the day an address that carries request data is given a refresh.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROUTE_PATH } from '@luxel-framework/check';
import { refreshAddress, WHOLE_MARK } from '../src/host.js';

test('ADR-073 refresh: a fixed path of the route table plus the mark is accepted, and nothing else', () => {
  for (const path of ['/', '/dom/ledger', '/orders', '/a/b/c/d/e/f/g/h']) {
    assert.match(path, ROUTE_PATH);
    assert.equal(refreshAddress(`${path}?${WHOLE_MARK}`), `${path}?${WHOLE_MARK}`);
  }
  for (const address of ['/orders/:id?whole', '/orders/[id]?whole', '/orders/{id}?whole', '/orders/42%2F?whole', '/orders?id=42&whole', '/orders?whole&next=//evil.example', '//evil.example/?whole', '/orders', '/Orders?whole', '/orders?whole#x', 'https://evil.example/?whole', '/orders/"><script>?whole'])
    assert.throws(() => refreshAddress(address), /fixed address/, address);
});

test('ADR-073 refresh: the route grammar still refuses a parameter segment (when it stops, the refresh must be decided again)', () => {
  for (const path of ['/orders/:id', '/orders/[id]', '/orders/{id}', '/orders/*']) assert.doesNotMatch(path, ROUTE_PATH);
});
