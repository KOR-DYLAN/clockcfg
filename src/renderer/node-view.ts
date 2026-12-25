/*
 * The look of one node: a shape per kind of block and its interactive part.
 * All coordinates are relative to the top left corner of the node.
 */
import {
    muxBodyBottom,
    muxLabelY,
    MUX_ROW,
    muxHeight,
    muxInputY,
    muxLabelCapacity,
    muxNodeWidth,
    muxOutputPinY,
    muxRowCount,
    muxTrapTop,
    NODE_HEIGHT,
    NODE_WIDTH,
    PIN_Y,
} from '../shared/node-layout.js';
import type { ClockNode } from '../shared/types';
import { commitValue } from './controller.js';
import { html, option, svg } from './dom.js';
import { app } from './store.js';

export { NODE_WIDTH } from '../shared/node-layout.js';
/** Most the right side of a mux is shorter than the left, at the top and at the bottom. */
const MUX_SLANT = 8;

export interface Geometry {
    width: number;
    height: number;
    /** y of the i-th input pin. */
    inputY(i: number): number;
    outputY: number;
}

export function geometryOf(node: ClockNode): Geometry {
    if (node.type !== 'mux') {
        return {
            width: NODE_WIDTH,
            height: NODE_HEIGHT,
            inputY: () => PIN_Y,
            outputY: PIN_Y,
        };
    }
    const rows = muxRowCount(node);
    const width = muxNodeWidth(node);
    return {
        width,
        height: muxHeight(rows),
        inputY: muxInputY,
        outputY: muxOutputPinY(rows),
    };
}

/** Clicks on a widget are ignored while the layout is edited or the view is panned. */
const interactive = (): boolean => !app.editing && !app.panKey;

/** Vertical center of the body band between the title and the frequency line. */
function bodyCenterY(height: number): number {
    return Math.round((20 + height - 14) / 2);
}

/* ---- shapes --------------------------------------------------------------------------------- */

export function drawShape(node: ClockNode, group: SVGGElement, geometry: Geometry): void {
    const W = geometry.width;
    const box = (rx: number) =>
        svg('rect', { class: 'box', width: W, height: geometry.height, rx }, group);

    switch (node.type) {
        case 'mux': {
            const rows = muxRowCount(node);
            // One card-sized box so title, rows and footer share the same frame (no “floating” list).
            box(8);
            const top = muxTrapTop();
            const bottom = muxBodyBottom(rows);
            const slant = Math.min(MUX_SLANT, (bottom - top) / 6);
            const d = `M0,${top} L${W},${top + slant} V${bottom - slant} L0,${bottom} Z`;
            svg(
                'path',
                {
                    class: 'mux-body',
                    d,
                    fill: 'color-mix(in srgb, var(--kind) 7%, var(--card))',
                    stroke: 'var(--kind)',
                    'stroke-width': '1.2',
                },
                group,
            );
            break;
        }
        case 'source': {
            box(26);
            svg('circle', { class: 'sym', cx: 24, cy: PIN_Y, r: 13 }, group);
            svg('path', { class: 'glyph', d: `M15,${PIN_Y} q4.5,-10 9,0 t9,0` }, group);
            break;
        }
        case 'divider':
        case 'multiplier': {
            box(8);
            const cy = bodyCenterY(geometry.height);
            svg('circle', { class: 'sym', cx: 24, cy, r: 15 }, group);
            const operator = svg('text', { class: 'op', x: 24, y: cy + 7 }, group);
            operator.textContent = node.type === 'divider' ? '\u00f7' : '\u00d7';
            break;
        }
        case 'pll': {
            box(8);
            svg('circle', { class: 'sym', cx: 24, cy: PIN_Y, r: 15 }, group);
            const operator = svg('text', { class: 'op small', x: 24, y: PIN_Y + 4 }, group);
            operator.textContent = 'PLL';
            break;
        }
        case 'gate':
            box(8);
            break;
        default: {
            // a plain clock signal: square wave
            box(8);
            const d = `M10,${PIN_Y + 7} h7 v-14 h9 v14 h9 v-14 h7`;
            svg('path', { class: 'glyph', d }, group);
        }
    }
}

/* ---- controls ------------------------------------------------------------------------------- */

/** Refreshes a control from app.state. */
export type Sync = () => void;

function trimLabel(text: string, max: number): string {
    return text.length > max ? text.slice(0, Math.max(1, max - 1)) + '\u2026' : text;
}

function label(node: ClockNode, group: SVGGElement, x: number, y: number, maxChars: number): void {
    const el = svg('text', { class: 'lbl', x, y }, group);
    const full = node.label;
    const show = node.type === 'mux' ? trimLabel(full, maxChars) : full;
    el.textContent = show;
    if (node.type === 'mux' && full.length > maxChars) {
        svg('title', {}, el).textContent = full;
    }
}

/** One clickable row per input. */
function muxRows(node: ClockNode, group: SVGGElement, geometry: Geometry): Sync {
    const W = geometry.width;
    const maxChars = muxLabelCapacity(W);
    label(node, group, 8, muxLabelY(), maxChars);

    const list = svg('g', { class: 'mux-list' }, group);

    const rows = node.inputs!.map((source, i) => {
        const y = geometry.inputY(i);
        const row = svg('g', { class: 'mrow', 'data-input': source }, list);
        const background = {
            x: 8,
            y: y - MUX_ROW / 2 + 1,
            width: W - 16,
            height: MUX_ROW - 2,
            rx: 4,
        };
        svg('rect', background, row);
        svg('circle', { cx: 22, cy: y, r: 5 }, row);
        const name = svg('text', { x: 36, y: y + 4 }, row);
        const show = trimLabel(source, maxChars);
        name.textContent = show;
        if (source.length > show.length) {
            svg('title', {}, row).textContent = source;
        }
        row.addEventListener('click', () => {
            if (interactive()) {
                commitValue(node.id, source);
            }
        });
        return { source, row };
    });

    return () => {
        for (const { source, row } of rows) {
            row.classList.toggle('on', app.state[node.id] === source);
        }
    };
}

/** A switch: click to open or close the clock gate. */
function gateSwitch(node: ClockNode, group: SVGGElement, width: number, height: number): Sync {
    const W = width;
    const cy = bodyCenterY(height);
    const toggle = svg('g', { class: 'switch', role: 'switch', tabindex: 0 }, group);
    svg('rect', { x: 8, y: cy - 14, width: W - 16, height: 28, rx: 6 }, toggle);
    svg('circle', { cx: 26, cy, r: 4 }, toggle);
    svg('circle', { cx: 74, cy, r: 4 }, toggle);
    const lever = svg('line', { x1: 26, y1: cy }, toggle);
    const text = svg('text', { x: W - 18, y: cy + 4 }, toggle);

    const flip = (): void => {
        if (interactive()) {
            commitValue(node.id, !app.state[node.id]);
        }
    };
    toggle.addEventListener('click', flip);
    toggle.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            flip();
        }
    });

    return () => {
        const on = !!app.state[node.id];
        toggle.classList.toggle('on', on);
        toggle.setAttribute('aria-checked', String(on));
        // the open lever points upwards
        lever.setAttribute('x2', String(on ? 74 : 68));
        lever.setAttribute('y2', String(on ? cy : cy - 14));
        text.textContent = on ? 'ON' : 'OFF';
    };
}

/** The factor of a "x2 if the prescaler is not 1" block: shown, not edited. */
function conditionalFactor(node: ClockNode, group: SVGGElement): Sync {
    const text = svg('text', { class: 'factor', x: 56, y: PIN_Y + 6 }, group);
    return () => {
        const applies = app.state[node.factor_from!] !== 1;
        text.textContent = `\u00d7${applies ? (node.factor ?? 2) : 1}`;
    };
}

/** Value editor of a divider, multiplier, PLL or adjustable oscillator. */
function valueEditor(node: ClockNode): { element: HTMLElement; sync: Sync } | null {
    if (node.values) {
        const select = html('select');
        select.append(...node.values.map((v) => option(v)));
        select.onchange = () => commitValue(node.id, Number(select.value));
        const sync = (): void => {
            select.value = String(app.state[node.id]);
        };
        return { element: select, sync };
    }
    if (!node.range && node.type !== 'pll') {
        return null;
    }

    const input = html('input');
    input.type = 'number';
    // oscillators and PLLs are edited in MHz
    const scale = node.type === 'source' || node.type === 'pll' ? 1e6 : 1;
    input.step = scale > 1 ? '0.001' : '1';
    input.min = String((node.range?.[0] ?? 0) / scale);
    if (node.range) {
        input.max = String(node.range[1] / scale);
    }
    input.oninput = () => {
        if (input.value !== '' && !isNaN(+input.value)) {
            commitValue(node.id, +input.value * scale);
        }
    };
    const sync = (): void => {
        // do not overwrite what is being typed
        if (document.activeElement !== input) {
            input.value = String((app.state[node.id] as number) / scale);
        }
    };
    return { element: input, sync };
}

/** The interactive part of a node. Returns how to refresh it, or null if it is static. */
export function drawControl(node: ClockNode, group: SVGGElement, geometry: Geometry): Sync | null {
    if (node.type === 'mux') {
        return muxRows(node, group, geometry);
    }
    label(node, group, 10, 17, 999);
    if (node.type === 'gate') {
        return gateSwitch(node, group, geometry.width, geometry.height);
    }
    if (node.type === 'mulcond') {
        return conditionalFactor(node, group);
    }

    const editor = valueEditor(node);
    if (!editor) {
        return null;
    }
    // the symbol on the left takes less room than the square wave
    const hasSymbol = ['divider', 'multiplier', 'source', 'pll'].includes(node.type);
    const x = hasSymbol ? 44 : 50;
    const cy = bodyCenterY(geometry.height);
    const holder = svg(
        'foreignObject',
        { x, y: cy - 14, width: geometry.width - x - 10, height: 28 },
        group,
    );
    holder.appendChild(editor.element);
    return editor.sync;
}
