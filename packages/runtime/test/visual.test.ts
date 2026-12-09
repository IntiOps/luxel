import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { PROTOCOL_VERSION, type StaticManifest, type ZoneDecl, type ZoneState } from '@luxel-framework/protocol';
import type { RendererActions, RenderView } from '../src/core/types.js';
import { createSemanticBridge } from '../src/renderers/visual/bridge.js';
import { createVisualRendererModule } from '../src/renderers/visual/index.js';

class Element extends EventTarget {
  readonly children: Element[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty() {} };
  parentNode: Element | null = null;
  clientWidth = 160;
  tabIndex = -1;
  textContent = '';

  constructor(readonly tag: string) { super(); }

  append(...nodes: Element[]) {
    for (const node of nodes) this.insertBefore(node, null);
  }

  insertBefore(node: Element, before: Element | null) {
    node.remove();
    const index = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(index, 0, node);
    node.parentNode = this;
  }

  replaceChildren(...nodes: Element[]) {
    for (const child of [...this.children]) child.remove();
    this.append(...nodes);
  }

  remove() {
    const parent = this.parentNode;
    if (!parent) return;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parentNode = null;
  }

  querySelectorAll(tag: string): Element[] {
    return this.children.flatMap((child) => [
      ...(child.tag === tag ? [child] : []), ...child.querySelectorAll(tag),
    ]);
  }

  get firstChild(): Element | null { return this.children[0] ?? null; }
  get nextSibling(): Element | null {
    const parent = this.parentNode;
    return parent?.children[parent.children.indexOf(this) + 1] ?? null;
  }

  setAttribute() {}
  focus() { this.dispatchEvent(new Event('focus')); }
  getBoundingClientRect() { return { left: 0, top: 0 }; }
}

class Button extends Element {
  disabled = false;
  constructor() { super('button'); }
  click() {
    if (!this.disabled) this.dispatchEvent(new Event('click'));
  }
}

const decl: ZoneDecl = {
  zoneId: 'restart', kind: 'collection', collection: { itemKind: 'action', maxItems: 1 },
};
const manifest: StaticManifest = {
  vsa: PROTOCOL_VERSION, type: 'StaticManifest', manifestVersion: '1.0.0', viewId: 'panel', title: 'Panel',
  requires: [], optional: [], trustDomain: 'self', dataClass: 'confidential', zones: [decl], events: [{ event: 'restart', fields: [] }],
  extensions: {
    'render.canvas@1': {
      template: '/panel.svg', width: 160, height: 80,
      slots: {
        restart: { box: { x: 20, y: 20, w: 100, h: 40 }, grid: { columns: 1, itemW: 100, itemH: 40, gapX: 0, gapY: 0 } },
      },
    },
  },
};

const alpha = { key: 'alpha', text: 'Restart Alpha' };
const bravo = { key: 'bravo', text: 'Restart Bravo' };

async function mount(t: TestContext, items: NonNullable<ZoneState['items']>, accessible = false) {
  let frame: (() => void) | null = null;
  let nextFrame = 0;
  const labels: string[] = [];
  const rings: number[][] = [];
  const noop = () => undefined;
  const ctx = {
    setTransform: noop, save: noop, beginPath: noop, rect: noop, clip: noop, clearRect: noop,
    restore: noop, drawImage: noop, fill: noop, stroke: noop,
    roundRect: (...args: number[]) => { if (args[4] === 10) rings.push(args); },
    measureText: (text: string) => ({ width: text.length }),
    fillText: (label: string) => labels.push(label),
  };
  class Canvas extends Element {
    constructor() { super('canvas'); }
    getContext() { return ctx; }
  }
  const globals = {
    document: { createElement: (tag: string) => tag === 'canvas' ? new Canvas() : tag === 'button' ? new Button() : new Element(tag) },
    HTMLButtonElement: Button,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    Image: class { async decode() {} },
    window: { devicePixelRatio: 1 },
    matchMedia: () => new EventTarget(),
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (callback: () => void) => { // luxel-lint: raf-on-demand (test stub)
      assert.equal(frame, null, 'only one frame is scheduled at a time');
      frame = callback;
      return ++nextFrame;
    },
    cancelAnimationFrame: () => { frame = null; },
  };
  let unmount: (() => void) | undefined;
  t.after(() => unmount?.());
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    });
  }

  const host = new Element('main');
  const submissions: (string | undefined)[] = [];
  const actions: RendererActions = { input: noop, submit: (_zoneId, key) => submissions.push(key) };
  const view: RenderView = {
    manifest, zoneIds: ['restart'], profile: accessible ? 'accessible' : 'pure',
    zone: () => ({ decl, state: { items }, value: '', busy: false, disabled: false, label: '' }),
    load: async () => ({}),
  };
  const renderer = createVisualRendererModule(accessible ? createSemanticBridge : null).create();
  unmount = () => renderer.unmount();
  await renderer.mount(host as unknown as HTMLElement, view, actions);
  const canvas = host.querySelectorAll('canvas')[1];
  assert.ok(canvas);
  return {
    canvas, labels, rings, submissions,
    draw() {
      const draw = frame;
      assert.ok(draw, 'a redraw is queued');
      frame = null;
      labels.length = 0;
      rings.length = 0;
      draw();
    },
    replace(next: NonNullable<ZoneState['items']>) {
      items = next;
      renderer.update(['restart']);
    },
    click() {
      for (const type of ['pointerdown', 'pointerup']) {
        canvas.dispatchEvent(Object.assign(new Event(type), { clientX: 25, clientY: 25 }));
      }
    },
    key(key: string) {
      canvas.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));
    },
    buttons: () => host.querySelectorAll('button') as Button[],
  };
}

test('Visual pointer hits the collection item drawn in the current frame', async (t) => {
  const panel = await mount(t, [alpha]);
  panel.draw();
  panel.replace([bravo]);
  assert.deepEqual(panel.labels, [alpha.text]);
  panel.click();
  assert.ok(panel.submissions.every((key) => key === alpha.key), 'a click before repaint cannot submit Bravo');
  panel.submissions.length = 0;
  panel.draw();
  assert.deepEqual(panel.labels, [bravo.text]);
  panel.click();
  assert.deepEqual(panel.submissions, [bravo.key]);
});

test('Visual Enter uses the collection item drawn in the current frame', async (t) => {
  const panel = await mount(t, [alpha]);
  panel.draw();
  panel.canvas.focus();
  panel.replace([bravo]);
  panel.key('Enter');
  assert.ok(panel.submissions.every((key) => key === alpha.key), 'Enter before repaint cannot submit Bravo');
  panel.submissions.length = 0;
  panel.draw();
  panel.key('ArrowDown');
  panel.key('Enter');
  assert.deepEqual(panel.submissions, [bravo.key]);
});

test('Visual keyboard focus clears when its drawn item is replaced', async (t) => {
  const panel = await mount(t, [alpha]);
  panel.draw();
  panel.canvas.focus();
  panel.draw();
  assert.equal(panel.rings.length, 1);
  panel.replace([bravo]);
  panel.draw();
  assert.equal(panel.rings.length, 0);
  panel.key('Enter');
  panel.key(' ');
  assert.deepEqual(panel.submissions, []);
  panel.key('Home');
  panel.draw();
  assert.equal(panel.rings.length, 1);
  panel.key(' ');
  assert.deepEqual(panel.submissions, [bravo.key]);
});

test('Visual Accessible creates a native restart button after the first selection', async (t) => {
  const panel = await mount(t, [], true);
  panel.draw();
  assert.deepEqual(panel.buttons(), []);
  panel.replace([alpha]);
  const [button] = panel.buttons();
  assert.ok(button instanceof Button);
  assert.equal(button.textContent, alpha.text);
  button.click();
  assert.deepEqual(panel.submissions, [], 'the native overlay cannot activate an undrawn item');
  panel.draw();
  button.click();
  assert.deepEqual(panel.submissions, [alpha.key]);
});

test('Visual Accessible replaces departed keys and relabels retained restart buttons', async (t) => {
  const panel = await mount(t, [alpha], true);
  panel.draw();
  const [departed] = panel.buttons();
  assert.ok(departed);
  panel.replace([bravo]);
  panel.draw();
  assert.deepEqual(panel.buttons().map((button) => button.dataset['key']), [bravo.key]);
  departed.click();
  assert.deepEqual(panel.submissions, []);
  const [current] = panel.buttons();
  assert.ok(current);
  current.click();
  assert.deepEqual(panel.submissions, [bravo.key]);
  panel.replace([{ ...bravo, text: 'Restart selected device', disabled: true }]);
  panel.draw();
  assert.equal(panel.buttons()[0], current);
  assert.equal(current.textContent, 'Restart selected device');
  assert.equal(current.disabled, true);
});
