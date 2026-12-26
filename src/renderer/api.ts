/*
 * Calls to the backend. It lives in the Electron main process (src/lib/backend.ts) and the
 * preload script exposes it as window.clk.
 */
import type { Response } from '../shared/types';

declare global {
    interface Window {
        clk: {
            /** Of the application. */
            version: string;
            request(method: string, route: string, body?: unknown): Promise<Response>;
            /** Blocks until done; only for writes while the window is closing. */
            requestSync(method: string, route: string, body?: unknown): Response;
        };
    }
}

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

export async function api<T = unknown>(route: string, method = 'GET', body?: unknown): Promise<T> {
    // plain data only: the body crosses a process boundary
    const data = body === undefined ? undefined : JSON.parse(JSON.stringify(body));
    const response = await window.clk.request(method, route, data);
    if (response.status >= 400) {
        // e.g. which chip file is broken
        const error = (response.body as { error?: string }).error;
        throw new ApiError(error || `${route}: ${response.status}`, response.status);
    }
    return response.body as T;
}
