/*
 * Manual layout editing (drag nodes, undo, save, reset) and panning the view.
 */
import type { Layout } from '../shared/types';
import { api, ApiError } from './api.js';
import { paint } from './controller.js';
import { build, layoutAll } from './diagram.js';
import { byId, isTyping, setStatus, svgRoot } from './dom.js';
import { app, chip } from './store.js';

const GRID = 10;

export function setLayoutDirty(dirty: boolean): void {
    app.layoutDirty = dirty;
    byId<HTMLButtonElement>('saveBtn').disabled = !dirty;
    byId<HTMLButtonElement>('undoBtn').disabled = !app.undo.length;
}

export function pushUndo(positions: Layout): void {
    app.undo.push(positions);
}

export function setEditing(on: boolean): void {
    app.editing = on;
    const toggle = byId('editBtn');
    toggle.classList.toggle('on', on);
    toggle.textContent = on ? 'Done editing' : 'Edit layout';
    // style.css lets the whole node be grabbed while editing
    svgRoot().classList.toggle('editing', on);
}

/* ---- loading -------------------------------------------------------------------------------- */

/**
 * The saved layout of the current chip, or its default. Returns what is wrong with the saved
 * file, or '' if nothing is (having none is normal).
 */
export async function loadLayout(): Promise<string> {
    const defaults = chip().layout;
    let problem = '';
    try {
        app.positions = await api<Layout>('layout/' + app.chipName);
        setStatus('saved layout loaded');
    } catch (e) {
        app.positions = structuredClone(defaults);
        if (e instanceof ApiError && e.status === 404) {
            setStatus('default layout');
        } else {
            problem = (e as Error).message;
        }
    }
    // nodes added to the chip after the layout was saved
    for (const node of chip().nodes) {
        if (!app.positions[node.id]) {
            app.positions[node.id] = structuredClone(defaults[node.id] || { x: 20, y: 20 });
        }
    }
    app.undo = [];
    setLayoutDirty(false);
    return problem;
}

/* ---- dragging nodes ------------------------------------------------------------------------- */

function canvasPoint(event: PointerEvent): { x: number; y: number } {
    const bounds = svgRoot().getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function snap(value: number): number {
    const snapping = byId<HTMLInputElement>('snapChk').checked;
    return snapping ? Math.round(value / GRID) * GRID : Math.round(value);
}

export function dragStart(event: PointerEvent, id: string, group: SVGGElement): void {
    if (!app.editing || event.button !== 0 || app.panKey) {
        return;
    }
    const position = app.positions[id];
    const start = canvasPoint(event);
    const grab = { x: start.x - position.x, y: start.y - position.y };
    const before = structuredClone(app.positions);
    let moved = false;

    group.classList.add('drag');
    group.setPointerCapture(event.pointerId);

    group.onpointermove = (move) => {
        const point = canvasPoint(move);
        app.positions[id] = {
            ...app.positions[id],
            x: Math.max(0, snap(point.x - grab.x)),
            y: Math.max(0, snap(point.y - grab.y)),
        };
        moved = true;
        layoutAll();
    };
    group.onpointerup = group.onpointercancel = () => {
        group.onpointermove = group.onpointerup = group.onpointercancel = null;
        group.classList.remove('drag');
        if (moved) {
            pushUndo(before);
            setLayoutDirty(true);
        }
    };
}

/* ---- panning: hold Space and drag (or the middle mouse button), like draw.io ---------------- */

function initPan(): void {
    const wrap = byId('canvasWrap');
    let pan: { x: number; y: number; left: number; top: number; pointer: number } | null = null;

    addEventListener('keydown', (event) => {
        if (event.code !== 'Space' || isTyping(event.target)) {
            return;
        }
        event.preventDefault(); // no page scroll / button click
        app.panKey = true;
        wrap.classList.add('pan');
    });

    const release = (): void => {
        app.panKey = false;
        wrap.classList.remove('pan');
    };
    addEventListener('keyup', (event) => {
        if (event.code === 'Space') {
            release();
        }
    });
    addEventListener('blur', release);

    wrap.addEventListener(
        'pointerdown',
        (event) => {
            const wanted = (app.panKey && event.button === 0) || event.button === 1;
            if (!wanted) {
                return;
            }
            // capture phase: beats node drag and widgets
            event.preventDefault();
            event.stopPropagation();
            pan = {
                x: event.clientX,
                y: event.clientY,
                left: wrap.scrollLeft,
                top: wrap.scrollTop,
                pointer: event.pointerId,
            };
            wrap.setPointerCapture(event.pointerId);
            wrap.classList.add('panning');
        },
        true,
    );
    wrap.addEventListener('pointermove', (event) => {
        if (pan && event.pointerId === pan.pointer) {
            wrap.scrollLeft = pan.left - (event.clientX - pan.x);
            wrap.scrollTop = pan.top - (event.clientY - pan.y);
        }
    });

    const end = (event: PointerEvent): void => {
        if (pan && event.pointerId === pan.pointer) {
            pan = null;
            wrap.classList.remove('panning');
        }
    };
    wrap.addEventListener('pointerup', end);
    wrap.addEventListener('pointercancel', end);
}

/* ---- buttons -------------------------------------------------------------------------------- */

function undo(): void {
    const previous = app.undo.pop();
    if (previous) {
        app.positions = previous;
        build();
        paint();
    }
    setLayoutDirty(app.layoutDirty && app.undo.length > 0);
}

async function save(): Promise<void> {
    try {
        await api('layout/' + app.chipName, 'PUT', app.positions);
        setLayoutDirty(false);
        setStatus('layout saved');
    } catch (e) {
        setStatus('save failed: ' + (e as Error).message, true);
    }
}

async function reset(): Promise<void> {
    try {
        await api('layout/' + app.chipName, 'DELETE');
    } catch (e) {
        setStatus('reset failed: ' + (e as Error).message, true);
        return;
    }
    pushUndo(structuredClone(app.positions));
    app.positions = structuredClone(chip().layout);
    build();
    paint();
    setLayoutDirty(false);
    setStatus('layout reset to default');
}

export function initLayoutEditing(): void {
    byId('editBtn').onclick = () => setEditing(!app.editing);
    byId('undoBtn').onclick = undo;
    byId('saveBtn').onclick = save;
    byId('resetBtn').onclick = reset;

    addEventListener('keydown', (event) => {
        if (event.ctrlKey && event.key === 'z' && app.editing && !isTyping(event.target)) {
            event.preventDefault();
            byId('undoBtn').click();
        }
    });
    // unsaved layout: the main process asks before closing
    addEventListener('beforeunload', (event) => {
        if (app.layoutDirty) {
            event.preventDefault();
            event.returnValue = '';
        }
    });
    initPan();
}
