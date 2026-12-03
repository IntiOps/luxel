import type { IncomingMessage, ServerResponse } from 'node:http';

export declare function isSameOrigin(req: IncomingMessage): boolean;
export declare function handleAppRequest(req: IncomingMessage, res: ServerResponse): boolean;
