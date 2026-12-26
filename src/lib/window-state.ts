/*
 * Size and place of the window, kept from one start to the next.
 */
import * as fs from 'node:fs';

export interface Rectangle {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface WindowState {
    bounds: Partial<Rectangle> & { width: number; height: number };
    maximized: boolean;
}

export const MIN_SIZE = { width: 800, height: 500 };
const FIRST: WindowState = { bounds: { width: 1400, height: 860 }, maximized: false };

/** So much of the window has to be on a screen to be found and moved. */
const GRIP = { width: 100, height: 40 };

const isRectangle = (r: unknown): r is Rectangle =>
    !!r &&
    typeof r === 'object' &&
    ['x', 'y', 'width', 'height'].every((k) =>
        Number.isSafeInteger((r as Record<string, unknown>)[k]),
    );

/**
 * What to open the window with. Without a place the system chooses one: at the first start, and if
 * the screen the window was on is gone.
 */
export function restoredState(saved: unknown, screens: Rectangle[]): WindowState {
    const { bounds, maximized } = (saved ?? {}) as Partial<WindowState>;
    if (!isRectangle(bounds)) {
        return FIRST;
    }
    const { x, y } = bounds;
    const width = Math.max(bounds.width, MIN_SIZE.width);
    const height = Math.max(bounds.height, MIN_SIZE.height);
    // the title bar is at the top
    const reachable = screens.some(
        (s) =>
            Math.min(x + width, s.x + s.width) - Math.max(x, s.x) >= GRIP.width &&
            y >= s.y - GRIP.height &&
            y + GRIP.height <= s.y + s.height,
    );
    const most = (key: 'width' | 'height'): number =>
        Math.max(MIN_SIZE[key], ...screens.map((s) => s[key]));
    const size = {
        width: Math.min(width, most('width')),
        height: Math.min(height, most('height')),
    };
    return { bounds: reachable ? { x, y, ...size } : size, maximized: maximized === true };
}

export function readWindowState(file: string, screens: Rectangle[]): WindowState {
    let saved: unknown;
    try {
        saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        // first start, or not readable: the defaults
    }
    return restoredState(saved, screens);
}

export function writeWindowState(file: string, state: WindowState): void {
    try {
        fs.writeFileSync(file, JSON.stringify(state));
    } catch {
        // only a convenience: must not keep the window from closing
    }
}
