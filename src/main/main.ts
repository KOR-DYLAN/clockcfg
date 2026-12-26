/*
 * Electron main process: the window, and the IPC bridge between the page and the backend.
 */
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { app, BrowserWindow, dialog, ipcMain, IpcMainInvokeEvent, Menu, screen } from 'electron';
import { BackendConfig, createBackend } from '../lib/backend';
import { DEFAULT_PREBUILT_LIB_DIR } from '../lib/clk-sim';
import { ROOT } from '../lib/paths';
import { MIN_SIZE, readWindowState, writeWindowState } from '../lib/window-state';
import type { Response } from '../shared/types';

const PAGE = path.join(ROOT, 'renderer', 'index.html');

/** How the page gets to know the version; preload.ts reads it. */
const VERSION_ARGUMENT = '--clockcfg-version=';

/** Native files cannot live inside an asar archive. */
const unpacked = (p: string): string => p.replace('app.asar', 'app.asar.unpacked');

function config(): BackendConfig {
    // projects/ and layouts/: in the source tree when run from it, per user when installed
    const dataDir = process.env.CLOCKCFG_DATA || (app.isPackaged ? app.getPath('userData') : ROOT);
    return {
        chipsDir: process.env.CLOCKCFG_CHIPS || path.join(ROOT, 'chips'),
        dataDir,
        driverDir: process.env.CLOCKCFG_DRIVERS || unpacked(DEFAULT_PREBUILT_LIB_DIR),
        addonPath: unpacked(path.join(ROOT, 'native', 'build', 'Release', 'clk_sim_addon.node')),
    };
}

/* ---- backend worker ------------------------------------------------------------------------- */

type Done = (response: Response) => void;

let worker: Worker;
let sequence = 0;
const pending = new Map<number, Done>();

function startWorker(backendConfig: BackendConfig): void {
    worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: backendConfig });
    worker.on('message', ({ id, response }: { id: number; response: Response }) => {
        pending.get(id)?.(response);
        pending.delete(id);
    });
    // answer what was waiting and start over
    worker.on('error', (error: Error) => {
        for (const done of pending.values()) {
            done({ status: 500, body: { error: 'backend failed: ' + error.message } });
        }
        pending.clear();
        startWorker(backendConfig);
    });
}

/* ---- window and IPC ------------------------------------------------------------------------- */

const fromOurPage = (event: { senderFrame: IpcMainInvokeEvent['senderFrame'] }): boolean =>
    event.senderFrame?.url === pathToFileURL(PAGE).href;

const FORBIDDEN: Response = { status: 403, body: { error: 'forbidden' } };

function createWindow(): void {
    const stateFile = path.join(app.getPath('userData'), 'window.json');
    const screens = screen.getAllDisplays().map((d) => d.workArea);
    const { bounds, maximized } = readWindowState(stateFile, screens);
    const window = new BrowserWindow({
        ...bounds,
        minWidth: MIN_SIZE.width,
        minHeight: MIN_SIZE.height,
        title: 'Clock Configuration',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            additionalArguments: [VERSION_ARGUMENT + app.getVersion()],
        },
    });
    if (maximized) {
        window.maximize();
    }
    window.on('close', () => {
        writeWindowState(stateFile, {
            bounds: window.getNormalBounds(),
            maximized: window.isMaximized(),
        });
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());

    // the page refuses to unload while the layout has unsaved changes: ask
    window.webContents.on('will-prevent-unload', (event) => {
        const choice = dialog.showMessageBoxSync(window, {
            type: 'question',
            buttons: ['Cancel', 'Close without saving'],
            defaultId: 0,
            cancelId: 0,
            message: 'The layout has unsaved changes.',
        });
        if (choice === 1) {
            event.preventDefault();
        }
    });
    void window.loadFile(PAGE);
}

void app.whenReady().then(() => {
    const backendConfig = config();
    startWorker(backendConfig);
    // used only for the synchronous request while the window is closing
    const direct = createBackend(backendConfig);

    ipcMain.handle('clk:request', (event, method: string, route: string, body: unknown) => {
        if (!fromOurPage(event)) {
            return FORBIDDEN;
        }
        return new Promise<Response>((done) => {
            pending.set(++sequence, done);
            worker.postMessage({ id: sequence, method, route, body });
        });
    });
    ipcMain.on('clk:request-sync', (event, method: string, route: string, body: unknown) => {
        event.returnValue = fromOurPage(event) ? direct(method, route, body) : FORBIDDEN;
    });

    if (process.platform !== 'darwin') {
        Menu.setApplicationMenu(null);
    }
    createWindow();
    app.on('activate', () => {
        if (!BrowserWindow.getAllWindows().length) {
            createWindow();
        }
    });
});

app.on('window-all-closed', () => app.quit());
