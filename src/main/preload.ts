/*
 * The only thing the page can reach: one request function to the backend.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('clk', {
    request: (method: string, route: string, body?: unknown) =>
        ipcRenderer.invoke('clk:request', method, route, body),

    // for the last autosave while the window is closing
    requestSync: (method: string, route: string, body?: unknown) =>
        ipcRenderer.sendSync('clk:request-sync', method, route, body),
});
