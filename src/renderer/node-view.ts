/*
 * The look of one node: a shape per kind of block and its interactive part.
 * All coordinates are relative to the top left corner of the node.
 */
import {
    inputPinY,
    isCompactMux,
    MUX_ROW,
    muxBodyBottom,
    muxRowCount,
    muxTrapTop,
    NODE_HEIGHT,
    NODE_WIDTH,
    nodeHeight,
    outputPinY,
    PIN_Y,
} from '../shared/node-layout.js';
import { fittingSize, twoLines } from '../shared/brief-label.js';
import type { ClockNode } from '../shared/types';
import { commitValue } from './controller.js';
import { svg } from './dom.js';
import { app } from './store.js';
import { inputSelect, valueEditor, type Sync } from './widgets.js';

export type { Sync };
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
    return {
        width: NODE_WIDTH,
        height: nodeHeight(node),
        inputY: (i) => inputPinY(node, i),
        outputY: outputPinY(node),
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
            if (!rows) {
                box(8);
                const cy = bodyCenterY(geometry.height);
                const d = `M14,${cy - 15} L34,${cy - 8} V${cy + 8} L14,${cy + 15} Z`;
                svg('path', { class: 'sym', d }, group);
                break;
            }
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

/** Characters of a node name (12px, semibold) and of a mux row that fit. */
const LABEL_CHARS = 24;
const ROW_CHARS = 21;

/** Shortened in the middle: similar names tend to differ at the end. */
export function trimLabel(text: string, max: number): string {
    if (text.length <= max) {
        return text;
    }
    const tail = Math.floor((max - 1) / 2);
    return text.slice(0, max - 1 - tail) + '\u2026' + text.slice(-tail);
}

function label(node: ClockNode, group: SVGGElement, x: number, y: number): void {
    const el = svg('text', { class: 'lbl', x, y }, group);
    el.textContent = trimLabel(node.label, LABEL_CHARS);
    if (node.label.length > LABEL_CHARS) {
        svg('title', {}, el).textContent = node.label;
    }
}

/** One clickable row per input. */
function muxRows(node: ClockNode, group: SVGGElement, geometry: Geometry): Sync {
    const W = geometry.width;
    label(node, group, 8, 14);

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
        const show = trimLabel(source, ROW_CHARS);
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

/** Largest text of the zoomed out view, and the room beside it. */
const BRIEF_SIZE = 21;
const BRIEF_MARGIN = 8;

/**
 * What a node shows instead of everything else when the diagram is zoomed out (style.css): its
 * name and its rate. Returns how to set the rate.
 */
export function drawBrief(
    node: ClockNode,
    group: SVGGElement,
    { width, height }: Geometry,
): (rate: string) => void {
    const room = width - 2 * BRIEF_MARGIN;
    const holder = svg('g', { class: 'brief-part' }, group);
    const text = (className: string, y: number): SVGTextElement =>
        svg('text', { class: className, x: width / 2, y }, holder);

    const lines = twoLines(node.label);
    const size = Math.min(...lines.map((l) => fittingSize(l, room, BRIEF_SIZE)));
    // the lines are in the middle of a node that is taller than usual
    const top = (height - NODE_HEIGHT) / 2;
    lines.forEach((line, i) => {
        const element = text('bname', top + (lines.length > 1 ? 22 + i * 20 : 33));
        element.style.fontSize = `${size}px`;
        element.textContent = line;
    });
    svg('title', {}, holder).textContent = node.label;

    const rateText = text('hz', top + (lines.length > 1 ? 66 : 60));
    return (rate) => {
        if (rateText.textContent !== rate) {
            rateText.textContent = rate;
            rateText.style.fontSize = `${fittingSize(rate, room, BRIEF_SIZE)}px`;
        }
    };
}

/** The interactive part of a node. Returns how to refresh it, or null if it is static. */
export function drawControl(node: ClockNode, group: SVGGElement, geometry: Geometry): Sync | null {
    if (muxRowCount(node) > 0) {
        return muxRows(node, group, geometry);
    }
    label(node, group, 10, 17);
    if (node.type === 'gate') {
        return gateSwitch(node, group, geometry.width, geometry.height);
    }
    if (node.type === 'mulcond') {
        return conditionalFactor(node, group);
    }

    const editor = isCompactMux(node) ? inputSelect(node) : valueEditor(node, 'typing');
    if (!editor) {
        return null;
    }
    // the symbol on the left takes less room than the square wave
    const hasSymbol = ['divider', 'multiplier', 'source', 'pll', 'mux'].includes(node.type);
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
