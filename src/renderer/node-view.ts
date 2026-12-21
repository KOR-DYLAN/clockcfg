/*
 * The look of one node: a shape per kind of block and its interactive part.
 * All coordinates are relative to the top left corner of the node.
 */
import type { ClockNode } from '../shared/types';
import { commitValue } from './controller.js';
import { html, option, svg } from './dom.js';
import { app } from './store.js';

export const NODE_WIDTH = 150;
const NODE_HEIGHT = 76;
const PIN_Y = 42;
const MUX_ROW = 22;

export interface Geometry {
    height: number;
    /** y of the i-th input pin. */
    inputY(i: number): number;
    outputY: number;
}

export function geometryOf(node: ClockNode): Geometry {
    if (node.type !== 'mux') {
        return { height: NODE_HEIGHT, inputY: () => PIN_Y, outputY: PIN_Y };
    }
    const rows = node.inputs!.length;
    return {
        height: 24 + rows * MUX_ROW + 22,
        inputY: (i) => 35 + i * MUX_ROW,
        outputY: 24 + (rows * MUX_ROW) / 2,
    };
}

/** Clicks on a widget are ignored while the layout is edited or the view is panned. */
const interactive = (): boolean => !app.editing && !app.panKey;

/* ---- shapes --------------------------------------------------------------------------------- */

export function drawShape(node: ClockNode, group: SVGGElement, geometry: Geometry): void {
    const W = NODE_WIDTH;
    const box = (rx: number) =>
        svg('rect', { class: 'box', width: W, height: geometry.height, rx }, group);

    switch (node.type) {
        case 'mux': {
            // a trapezoid, like in a block diagram
            const h = geometry.height;
            const d = `M0,20 L${W},34 V${h - 34} L0,${h - 18} Z`;
            svg('path', { class: 'box', d }, group);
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
            svg('circle', { class: 'sym', cx: 24, cy: PIN_Y, r: 15 }, group);
            const operator = svg('text', { class: 'op', x: 24, y: PIN_Y + 7 }, group);
            operator.textContent = node.type === 'divider' ? '\u00f7' : '\u00d7';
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

function label(node: ClockNode, group: SVGGElement, x: number, y: number): void {
    svg('text', { class: 'lbl', x, y }, group).textContent = node.label;
}

/** One clickable row per input. */
function muxRows(node: ClockNode, group: SVGGElement, geometry: Geometry): Sync {
    label(node, group, 0, 14);

    const rows = node.inputs!.map((source, i) => {
        const y = geometry.inputY(i);
        const row = svg('g', { class: 'mrow', 'data-input': source }, group);
        const background = {
            x: 4,
            y: y - MUX_ROW / 2 + 1,
            width: NODE_WIDTH - 30,
            height: MUX_ROW - 2,
            rx: 4,
        };
        svg('rect', background, row);
        svg('circle', { cx: 15, cy: y, r: 5 }, row);
        svg('text', { x: 27, y: y + 4 }, row).textContent = source;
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
function gateSwitch(node: ClockNode, group: SVGGElement): Sync {
    const W = NODE_WIDTH;
    const toggle = svg('g', { class: 'switch', role: 'switch', tabindex: 0 }, group);
    svg('rect', { x: 8, y: 26, width: W - 16, height: 28, rx: 6 }, toggle);
    svg('circle', { cx: 26, cy: PIN_Y, r: 4 }, toggle);
    svg('circle', { cx: 74, cy: PIN_Y, r: 4 }, toggle);
    const lever = svg('line', { x1: 26, y1: PIN_Y }, toggle);
    const text = svg('text', { x: W - 18, y: PIN_Y + 4 }, toggle);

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
        lever.setAttribute('y2', String(on ? PIN_Y : PIN_Y - 14));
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

/** Value editor of a divider, multiplier or adjustable oscillator. */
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
    if (!node.range) {
        return null;
    }

    const input = html('input');
    input.type = 'number';
    // oscillators are edited in MHz
    const scale = node.type === 'source' ? 1e6 : 1;
    input.step = scale > 1 ? '0.001' : '1';
    input.min = String(node.range[0] / scale);
    input.max = String(node.range[1] / scale);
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
    label(node, group, 10, 17);
    if (node.type === 'gate') {
        return gateSwitch(node, group);
    }
    if (node.type === 'mulcond') {
        return conditionalFactor(node, group);
    }

    const editor = valueEditor(node);
    if (!editor) {
        return null;
    }
    // the symbol on the left takes less room than the square wave
    const hasSymbol = ['divider', 'multiplier', 'source'].includes(node.type);
    const x = hasSymbol ? 44 : 50;
    const holder = svg(
        'foreignObject',
        { x, y: 28, width: NODE_WIDTH - x - 10, height: 28 },
        group,
    );
    holder.appendChild(editor.element);
    return editor.sync;
}
