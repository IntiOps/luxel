import { createMemorySessionStore } from '@luxel-framework/gateway';

export const sessionStore = createMemorySessionStore();

export const views = ['index', 'detail'].map((viewId) => ({
  viewId,
  public: true,
  load: async () => ({ stateVersion: 0, zones: {} }),
  // The fixture's form submits without changing any state.
  handleEvent: async () => ({ ok: true, stateVersion: 0, ops: [] }),
}));
