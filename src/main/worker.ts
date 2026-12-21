/*
 * The backend runs off the main thread, so a long solver search never freezes the window.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { BackendConfig, createBackend } from '../lib/backend';

const request = createBackend(workerData as BackendConfig);

parentPort!.on('message', ({ id, method, route, body }) => {
    parentPort!.postMessage({ id, response: request(method, route, body) });
});
