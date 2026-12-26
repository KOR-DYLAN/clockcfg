/*
 * The only things the page can reach: requests to the backend, and the version of the application.
 */
import { contextBridge, ipcRenderer } from 'electron';

// a sandboxed preload script cannot load other files: the same as in main.ts
const VERSION_ARGUMENT = '--clockcfg-version=';
const version = process.argv.find((a) => a.startsWith(VERSION_ARGUMENT));

contextBridge.exposeInMainWorld('clk', {
    version: version?.slice(VERSION_ARGUMENT.length) ?? '',

    request: (method: string, route: string, body?: unknown) =>
        ipcRenderer.invoke('clk:request', method, route, body),

    // for the last autosave while the window is closing
    requestSync: (method: string, route: string, body?: unknown) =>
        ipcRenderer.sendSync('clk:request-sync', method, route, body),
});
