/*
 * Runs the real application for a test: starts it, sends keys and clicks, looks at the page.
 * Chromium's debugging protocol does that, so nothing has to be installed for it: over a pipe, or
 * on Windows, where a program does not simply inherit one, over a port of this computer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { ROOT } from '../lib/paths';

/** Chips that are part of the repository. */
export const EXAMPLE_CHIPS = path.join(ROOT, 'src', 'test', 'fixtures');

const START_MS = 30_000;
const WAIT_MS = 10_000;
const POLL_MS = 25;
const USE_PORT = process.platform === 'win32';

const KEYS: Record<string, number> = {
    Tab: 9,
    Enter: 13,
    Escape: 27,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
};
const MODIFIERS = { alt: 1, ctrl: 2, shift: 8 };

/** The executable of a package, to test it in place of the sources. */
const PACKAGED = process.env.CLOCKCFG_APP;
/** Where the application under test keeps its chips and libraries. */
export const HOME = PACKAGED ? path.join(path.dirname(PACKAGED), 'resources', 'app') : ROOT;

export interface Options {
    /** Directory with the chip descriptions; the example chip if left out. */
    chips?: string;
    /** Directory with libraries; none if left out. */
    drivers?: string;
    /** Projects, settings of the last session, window: kept if two tests share it. */
    data?: string;
}

interface Answer {
    id?: number;
    method?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    params?: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    result?: any;
    error?: { message: string };
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export class App {
    /** Exceptions and errors in the console of the page. */
    readonly errors: string[] = [];

    private readonly process: ChildProcess;
    private readonly exited: Promise<void>;
    private readonly waiting = new Map<number, (answer: Answer) => void>();
    private running = true;
    private sequence = 0;
    private session?: string;
    private socket?: WebSocket;
    private readonly userData: string;

    constructor(options: Options, data: string) {
        this.userData = path.join(data, 'user');
        // the path of the executable, outside of Electron
        const electron = PACKAGED ?? (require('electron') as unknown as string);
        const args = [
            ...(PACKAGED ? [] : [ROOT]),
            USE_PORT ? '--remote-debugging-port=0' : '--remote-debugging-pipe',
            `--user-data-dir=${this.userData}`,
            '--force-device-scale-factor=1',
            // without a screen, and with one of a known size
            ...(process.platform === 'linux'
                ? [
                      '--no-sandbox',
                      '--disable-gpu',
                      '--ozone-platform=headless',
                      '--screen-info={1600x1000}',
                  ]
                : []),
            // e.g. what Wine needs to run the one for Windows
            ...(process.env.CLOCKCFG_APP_ARGS?.split(' ') ?? []),
        ];
        const env: NodeJS.ProcessEnv = {
            ...process.env,
            CLOCKCFG_CHIPS: options.chips ?? EXAMPLE_CHIPS,
            CLOCKCFG_DRIVERS: options.drivers ?? path.join(data, 'no-drivers'),
            CLOCKCFG_DATA: data,
        };
        delete env.ELECTRON_RUN_AS_NODE;
        // of the last run with the same data
        fs.rmSync(path.join(this.userData, 'DevToolsActivePort'), { force: true });
        this.process = spawn(electron, args, {
            env,
            stdio: [
                'ignore',
                'ignore',
                'ignore',
                ...(USE_PORT ? [] : ['pipe' as const, 'pipe' as const]),
            ],
        });
        this.exited = new Promise((done) => {
            const end = (): void => {
                this.running = false;
                this.waiting.forEach((answer) => answer({ error: { message: 'the app ended' } }));
                this.waiting.clear();
                done();
            };
            this.process.on('exit', end);
            this.process.on('error', end);
        });
        if (USE_PORT) {
            return;
        }
        // writing to an app that has just ended
        this.pipe(3).on('error', () => {});

        let rest = '';
        const messages = this.process.stdio[4] as Readable;
        messages.setEncoding('utf8');
        messages.on('data', (chunk: string) => {
            const parts = (rest + chunk).split('\0');
            rest = parts.pop()!;
            parts.forEach((part) => this.receive(JSON.parse(part) as Answer));
        });
    }

    /** The application writes the port it took to a file. */
    private async connect(limit: number): Promise<void> {
        const file = path.join(this.userData, 'DevToolsActivePort');
        let address: string[] = [];
        while (address.length < 2) {
            assert.ok(this.running && Date.now() < limit, 'the app did not start');
            await sleep(POLL_MS);
            address = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
        }
        const socket = new WebSocket(`ws://127.0.0.1:${address[0].trim()}${address[1].trim()}`);
        socket.onmessage = ({ data }) => this.receive(JSON.parse(String(data)) as Answer);
        await new Promise((done, failed) => {
            socket.onopen = done;
            socket.onerror = failed;
        });
        this.socket = socket;
    }

    private write(message: string): void {
        if (this.socket) {
            this.socket.send(message);
        } else {
            this.pipe(3).write(message + '\0');
        }
    }

    private pipe(fd: number): Writable {
        return this.process.stdio[fd] as Writable;
    }

    private receive(answer: Answer): void {
        if (answer.id !== undefined) {
            this.waiting.get(answer.id)?.(answer);
            this.waiting.delete(answer.id);
        } else if (answer.method === 'Runtime.exceptionThrown') {
            const { text, exception } = answer.params.exceptionDetails;
            this.errors.push(exception?.description ?? text);
        } else if (answer.method === 'Runtime.consoleAPICalled' && answer.params.type === 'error') {
            this.errors.push(JSON.stringify(answer.params.args));
        }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private async send(method: string, params: object = {}): Promise<any> {
        assert.ok(this.running, 'the app has ended');
        const id = ++this.sequence;
        const answer = await new Promise<Answer>((done) => {
            this.waiting.set(id, done);
            const { session: sessionId } = this;
            this.write(JSON.stringify({ id, method, params, sessionId }));
        });
        assert.ok(!answer.error, `${method}: ${answer.error?.message}`);
        return answer.result;
    }

    /** Until the first chip is on the screen. */
    async start(): Promise<void> {
        const limit = Date.now() + START_MS;
        if (USE_PORT) {
            await this.connect(limit);
        }
        let page: { targetId: string } | undefined;
        while (!page) {
            assert.ok(Date.now() < limit, 'no window');
            const { targetInfos } = await this.send('Target.getTargets');
            page = targetInfos.find(
                (t: { type: string; url: string }) =>
                    t.type === 'page' && t.url.endsWith('index.html'),
            );
            await sleep(POLL_MS);
        }
        const target = { targetId: page.targetId, flatten: true };
        this.session = (await this.send('Target.attachToTarget', target)).sessionId;
        await this.send('Runtime.enable');
        await this.until(`document.querySelector('#canvas .node')`, 'a diagram', START_MS);
        await this.evaluate(`(async () => {
            const base = document.querySelector('script[type=module]').src.replace(/[^/]*$/, '');
            const [store, diagram, control, detail, dom] = await Promise.all(
                ['store.js', 'diagram.js', 'controller.js', 'detail.js', 'dom.js'].map((name) => import(base + name)));
            window.t = { app: store.app, sheetOf: store.sheetOf, sheets: store.sheets,
                node: store.nodeById, element: diagram.nodeElement,
                boxes: diagram.nodeBoxes, showSheet: diagram.showSheet,
                commit: control.commitValue, select: detail.select, setStatus: dom.setStatus };
        })()`);
        await this.settled();
    }

    /** Value of an expression in the page; `t` has the parts of the application. */
    async evaluate<T = unknown>(expression: string): Promise<T> {
        const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true,
        });
        const problem = exceptionDetails?.exception?.description ?? exceptionDetails?.text;
        assert.ok(!exceptionDetails, `${expression}\n${problem}`);
        return result.value as T;
    }

    /** Wait until an expression is true. */
    async until(expression: string, what = expression, ms = WAIT_MS): Promise<void> {
        const limit = Date.now() + ms;
        while (!(await this.evaluate(`!!(${expression})`))) {
            assert.ok(Date.now() < limit, `waited in vain for ${what}`);
            await sleep(POLL_MS);
        }
    }

    /** Wait until the rates belong to the settings. */
    async settled(): Promise<void> {
        // the evaluation starts a moment after a change
        let last: unknown;
        for (let same = 0; same < 5;) {
            const now = await this.evaluate(`(() => {
                if (window.lastResult !== t.app.result) {
                    window.lastResult = t.app.result;
                    window.results = (window.results ?? 0) + 1;
                }
                return t.app.result ? window.results : null;
            })()`);
            same = now !== null && now === last ? same + 1 : 0;
            last = now;
            await sleep(POLL_MS);
        }
    }

    text(selector: string): Promise<string> {
        return this.evaluate(
            `document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`,
        );
    }

    rate(node: string): Promise<number> {
        return this.evaluate(`t.app.result.freq[${JSON.stringify(node)}]`);
    }

    setting(node: string): Promise<unknown> {
        return this.evaluate(`t.app.state[${JSON.stringify(node)}]`);
    }

    /** A click with the mouse in the middle of an element, given as an expression. */
    async clickOn(element: string, what = element): Promise<void> {
        await this.until(element, what);
        const { x, y, hit } = await this.evaluate<{ x: number; y: number; hit: boolean }>(`(() => {
            const e = ${element};
            e.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            const b = e.getBoundingClientRect();
            const x = b.x + b.width / 2;
            const y = b.y + b.height / 2;
            const top = document.elementFromPoint(x, y);
            return { x, y, hit: !!top && (e.contains(top) || top.contains(e)) };
        })()`);
        assert.ok(hit, `${what} is covered or outside of the window`);
        const at = { x, y, button: 'left', clickCount: 1 };
        await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
        await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
    }

    click(selector: string): Promise<void> {
        return this.clickOn(`document.querySelector(${JSON.stringify(selector)})`, selector);
    }

    /** A button of the open dialog that is not disabled, by the start of its text. */
    press(text: string, scope = '.mbox'): Promise<void> {
        const find = `[...document.querySelectorAll(${JSON.stringify(scope + ' button')})]
            .find((b) => b.innerText.trim().startsWith(${JSON.stringify(text)}) && !b.disabled)`;
        return this.clickOn(find, `button "${text}"`);
    }

    async key(key: string, ...modifiers: (keyof typeof MODIFIERS)[]): Promise<void> {
        const code = KEYS[key] ?? key.toUpperCase().charCodeAt(0);
        const text =
            key === 'Enter' ? '\r' : key.length === 1 && !modifiers.length ? key : undefined;
        const event = {
            key,
            code: KEYS[key] ? key : `Key${key.toUpperCase()}`,
            windowsVirtualKeyCode: code,
            modifiers: modifiers.reduce((sum, m) => sum + MODIFIERS[m], 0),
        };
        const type = text ? 'keyDown' : 'rawKeyDown';
        await this.send('Input.dispatchKeyEvent', { type, text, ...event });
        await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
    }

    /** Text into the element that has the focus. */
    async type(text: string): Promise<void> {
        await this.send('Input.insertText', { text });
    }

    /** Replace the text of a field and leave it. */
    async fill(selector: string, text: string): Promise<void> {
        const field = `document.querySelector(${JSON.stringify(selector)})`;
        await this.until(field, selector);
        await this.evaluate(`${field}.focus(), ${field}.select()`);
        await this.type(text);
        await this.evaluate(`${field}.dispatchEvent(new Event('change', { bubbles: true }))`);
    }

    /** Files for a file field, as if they were picked in the dialog of the system. */
    async pick(selector: string, ...files: string[]): Promise<void> {
        const { root } = await this.send('DOM.getDocument');
        const { nodeId } = await this.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        await this.send('DOM.setFileInputFiles', { nodeId, files });
    }

    async choose(selector: string, value: string): Promise<void> {
        await this.evaluate(`(() => {
            const e = document.querySelector(${JSON.stringify(selector)});
            e.value = ${JSON.stringify(value)};
            e.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
    }

    /** Another size of the page, as if the window were resized. */
    async resize(width: number, height: number): Promise<void> {
        const size = { width, height, deviceScaleFactor: 1, mobile: false };
        await this.send('Emulation.setDeviceMetricsOverride', size);
        await this.until(`innerWidth === ${width}`);
        // the page reacts before it is drawn
        await this.evaluate(`new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
    }

    async screenshot(file: string): Promise<void> {
        const { data } = await this.send('Page.captureScreenshot');
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
    }

    /** Close it like a user does; what does not end is stopped. */
    async close(): Promise<void> {
        if (this.running) {
            this.session = undefined;
            await this.send('Browser.close').catch(() => {});
        }
        const stop = setTimeout(() => this.process.kill('SIGKILL'), 5000);
        await this.exited;
        clearTimeout(stop);
    }
}

export function temporaryData(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'clockcfg-gui-'));
}

/** Start the app, do something with it, and close it; a picture is kept if that fails. */
export async function withApp(options: Options, body: (app: App) => Promise<void>): Promise<void> {
    const data = options.data ?? temporaryData();
    const app = new App(options, data);
    try {
        await app.start();
        await body(app);
        assert.deepEqual(app.errors, [], 'errors in the page');
    } catch (error) {
        const file = path.join(os.tmpdir(), `clockcfg-gui-failed-${process.pid}-${Date.now()}.png`);
        await app.screenshot(file).then(
            () => console.error(`picture of the failure: ${file}`),
            () => {},
        );
        throw error;
    } finally {
        await app.close();
        if (!options.data) {
            fs.rmSync(data, { recursive: true, force: true });
        }
    }
}

/** Files go to `window.saved` instead of the dialog of the system. */
export async function catchFiles(app: App): Promise<void> {
    await app.evaluate(`void (HTMLAnchorElement.prototype.click = async function () {
        window.saved = { name: this.download, text: await (await fetchBlob(this.href)).text() };
    })`);
    await app.evaluate(`void (window.blobs = new Map(), window.fetchBlob = (u) => blobs.get(u),
        URL.createObjectURL = (b) => (blobs.set('blob:1', b), 'blob:1'))`);
}

/** A test with an application of its own. */
export function guiTest(
    name: string,
    body: (app: App) => Promise<void>,
    options: Options = {},
): void {
    void test(name, () => withApp(options, body));
}
