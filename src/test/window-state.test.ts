import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readWindowState, restoredState, writeWindowState } from '../lib/window-state';

const screen = { x: 0, y: 0, width: 1920, height: 1080 };
const second = { x: 1920, y: 0, width: 1280, height: 1024 };
const bounds = { x: 2000, y: 50, width: 1000, height: 700 };

test('the window opens where it was', () => {
    const saved = { bounds, maximized: true };
    assert.deepEqual(restoredState(saved, [screen, second]), saved);
});

test('a screen that is gone: the size stays, the system chooses the place', () => {
    assert.deepEqual(restoredState({ bounds }, [screen]), {
        bounds: { width: 1000, height: 700 },
        maximized: false,
    });
    const big = { x: 0, y: 0, width: 5000, height: 10 };
    assert.deepEqual(restoredState({ bounds: big }, [screen]).bounds, {
        x: 0,
        y: 0,
        width: 1920,
        height: 500,
    });
});

test('nothing or nonsense saved: the defaults', () => {
    for (const saved of [undefined, null, 7, {}, { bounds: { x: 'a' } }, { bounds: null }]) {
        assert.equal(restoredState(saved, [screen]).bounds.width, 1400);
    }
});

test('written and read again, also if the file cannot be used', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clockcfg-window-'));
    const file = path.join(dir, 'window.json');
    assert.equal(readWindowState(file, [screen]).bounds.width, 1400);
    writeWindowState(file, { bounds: { ...bounds, x: 10 }, maximized: false });
    assert.equal(readWindowState(file, [screen]).bounds.x, 10);
    fs.writeFileSync(file, '{');
    assert.equal(readWindowState(file, [screen]).bounds.width, 1400);
    writeWindowState(path.join(dir, 'missing', 'window.json'), { bounds, maximized: false });
    fs.rmSync(dir, { recursive: true });
});
