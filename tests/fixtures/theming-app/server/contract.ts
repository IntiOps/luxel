import { defineContract, publicLoad } from '@luxel-framework/compiler/config';

export default defineContract({ preview: { load: publicLoad(), state: {}, events: {} } });
