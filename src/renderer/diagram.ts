/*
 * The clock diagram of the current sheet: nodes, wires, port tags and PLL frames.
 */
import type { ClockNode } from '../shared/types';
import { select } from './detail.js';
import { byId, svg, svgRoot } from './dom.js';
import { formatClock, formatLimit } from './format.js';
import { dragStart, setEditing } from './layout-edit.js';
import { drawControl, drawShape, Geometry, geometryOf, NODE_WIDTH, Sync } from './node-view.js';
import { Connection, routeAll } from './routing.js';
import {
    app,
    chip,
    consumersOf,
    inputsOf,
    isPort,
    limitOf,
    nodeById,
    sheetOf,
    sheets,
} from './store.js';

/** Port tag left of an input pin. */
const TAG_WIDTH = 104;
const TAG_GAP = 10;

interface NodeView {
    group: SVGGElement;
    frequency: SVGTextElement;
    sync: Sync | null;
    geometry: Geometry;
}

interface Wire {
    from: string;
    to: string;
    /** y of the input pin inside the target node. */
    inputY: number;
    path: SVGPathElement;
}

interface Tag {
    source: string;
    to: string;
    group: SVGGElement;
    text: SVGTextElement;
    wire: SVGPathElement;
}

interface Frame {
    members: ClockNode[];
    rect: SVGRectElement;
    title: SVGTextElement;
}

let views = new Map<string, NodeView>();
let wires: Wire[] = [];
let tags: Tag[] = [];
let frames: Frame[] = [];
let wireLayer: SVGGElement;
let junctionLayer: SVGGElement;

/* ---- sheet tabs ----------------------------------------------------------------------------- */

export function renderTabs(): void {
    const tabs = byId('tabs');
    tabs.replaceChildren();
    // a single sheet needs no tab bar
    tabs.hidden = sheets().length < 2;

    for (const sheet of sheets()) {
        const tab = document.createElement('button');
        tab.textContent = sheet.title;
        tab.dataset.sheet = sheet.id;
        tab.classList.toggle('active', sheet.id === app.sheet);
        tab.onclick = () => showSheet(sheet.id);
        tabs.appendChild(tab);
    }
}

/** Switch sheets, optionally scrolling to a node and highlighting it. */
export function showSheet(id: string, focus?: string): void {
    if (app.editing) {
        setEditing(false);
    }
    app.sheet = id;
    renderTabs();
    build();
    paintDiagram();

    const wrap = byId('canvasWrap');
    const view = focus ? views.get(focus) : undefined;
    if (!view || !focus) {
        wrap.scrollTo({ left: 0, top: 0 });
        return;
    }
    const position = app.positions[focus];
    view.group.classList.add('hl');
    setTimeout(() => view.group.classList.remove('hl'), 1500);
    wrap.scrollTo({
        left: Math.max(0, position.x - 80),
        top: Math.max(0, position.y - 80),
    });
}

/* ---- ports ---------------------------------------------------------------------------------- */

/** Highlight a port source together with all of its tags. */
function trace(id: string, on: boolean): void {
    views.get(id)?.group.classList.toggle('trace', on);
    for (const tag of tags) {
        if (tag.source === id) {
            tag.group.classList.toggle('trace', on);
        }
    }
}

/** Stand-in for a wire from a port (or from another sheet): a tag at the input pin. */
function drawTag(source: ClockNode, to: string, parent: SVGGElement, y: number): void {
    const group = svg('g', { class: 'port', 'data-src': source.id }, parent);
    const x1 = -TAG_GAP;
    const x0 = x1 - TAG_WIDTH;

    const wire = svg('path', { class: 'edge', d: `M${x1},${y} H0` }, group);
    const flag = `M${x0},${y - 9} H${x1 - 8} L${x1},${y} L${x1 - 8},${y + 9} H${x0} Z`;
    svg('path', { class: 'flag', d: flag }, group);
    const text = svg('text', { x: x0 + 5, y: y + 4 }, group);

    const sheet = sheets().find((s) => s.id === sheetOf(source));
    const where = sheets().length > 1 ? `"${sheet?.title}" \u203a ` : '';
    svg('title', {}, group).textContent = `Go to ${where}${source.label}`;

    group.addEventListener('pointerdown', (event) => {
        if (!app.editing) {
            event.stopPropagation();
        }
    });
    group.addEventListener('click', () => {
        if (!app.editing) {
            showSheet(sheetOf(source), source.id);
        }
    });
    group.addEventListener('pointerenter', () => trace(source.id, true));
    group.addEventListener('pointerleave', () => trace(source.id, false));
    tags.push({ source: source.id, to, group, text, wire });
}

/** Marker on the output of a node whose users show tags: how many there are. */
function drawUserBadge(node: ClockNode, parent: SVGGElement, y: number): void {
    const users = consumersOf(node.id);
    const badge = svg('g', { class: 'out-port' }, parent);
    const x = NODE_WIDTH + 4;

    svg('path', { class: 'flag', d: `M${x},${y - 9} h22 l8,9 l-8,9 h-22 Z` }, badge);
    svg('text', { x: NODE_WIDTH + 16, y: y + 4 }, badge).textContent = String(users.length);
    svg('title', {}, badge).textContent = 'Used by ' + users.map((u) => u.id).join(', ');

    badge.addEventListener('pointerenter', () => trace(node.id, true));
    badge.addEventListener('pointerleave', () => trace(node.id, false));
}

/* ---- building ------------------------------------------------------------------------------- */

/** A frame around the nodes of each PLL on this sheet. */
function buildFrames(layer: SVGGElement): void {
    for (const pll of chip().plls || []) {
        const members = [pll.m, pll.n, ...pll.outputs]
            .map((id) => nodeById(id)!)
            .filter((n) => sheetOf(n) === app.sheet);
        if (!members.length) {
            continue;
        }
        const group = svg('g', { class: 'group' }, layer);
        const rect = svg('rect', { rx: 12 }, group);
        const title = svg('text', {}, group);
        title.textContent = pll.label || pll.id;
        frames.push({ members, rect, title });
    }
}

function buildNode(node: ClockNode, layer: SVGGElement): void {
    const geometry = geometryOf(node);
    const group = svg('g', { class: `node ${node.type}`, 'data-id': node.id }, layer);
    drawShape(node, group, geometry);
    const sync = drawControl(node, group, geometry);

    // bottom line: current frequency and allowed range
    const x = node.type === 'mux' ? 4 : 10;
    const y = geometry.height - 6;
    const frequency = svg('text', { class: 'hz', x, y }, group);
    const limitText = svg('text', { class: 'lim', x: NODE_WIDTH - 6, y }, group);
    const limit = limitOf(node);
    limitText.textContent = formatLimit(limit);
    if (limit) {
        svg('title', {}, limitText).textContent = 'Allowed clock: ' + formatLimit(limit);
    }

    // inputs: a wire, or a tag for ports and other sheets
    inputsOf(node).forEach((id, i) => {
        const source = nodeById(id)!;
        const inputY = geometry.inputY(i);
        if (sheetOf(source) !== app.sheet || isPort(source)) {
            drawTag(source, node.id, group, inputY);
        } else {
            const path = svg('path', { class: 'edge' }, wireLayer);
            wires.push({ from: id, to: node.id, inputY, path });
        }
        svg('circle', { class: 'pin', cx: 0, cy: inputY, r: 3 }, group);
    });

    // output
    const users = consumersOf(node.id);
    if (users.length) {
        svg('circle', { class: 'pin', cx: NODE_WIDTH, cy: geometry.outputY, r: 3 }, group);
        if (isPort(node) || users.some((u) => sheetOf(u) !== app.sheet)) {
            drawUserBadge(node, group, geometry.outputY);
        }
    }

    group.addEventListener('pointerdown', (event) => {
        if (!app.panKey && event.button === 0) {
            select(node.id);
        }
        dragStart(event, node.id, group);
    });
    views.set(node.id, { group, frequency, sync, geometry });
    if (node.id === app.selected) {
        group.classList.add('sel');
    }
}

export function build(): void {
    const canvas = svgRoot();
    canvas.replaceChildren();
    views = new Map();
    wires = [];
    tags = [];
    frames = [];

    const frameLayer = svg('g', {}, canvas);
    wireLayer = svg('g', {}, canvas);
    junctionLayer = svg('g', {}, canvas);
    const nodeLayer = svg('g', {}, canvas);

    buildFrames(frameLayer);
    for (const node of chip().nodes) {
        if (sheetOf(node) === app.sheet) {
            buildNode(node, nodeLayer);
        }
    }
    syncControls();
    layoutAll();
}

export function syncControls(): void {
    for (const view of views.values()) {
        view.sync?.();
    }
}

export function setSelected(id: string | null, on: boolean): void {
    if (id) {
        views.get(id)?.group.classList.toggle('sel', on);
    }
}

/* ---- positions and wires -------------------------------------------------------------------- */

function placeFrame(frame: Frame): void {
    const xs = frame.members.map((n) => app.positions[n.id].x);
    const ys = frame.members.map((n) => app.positions[n.id].y);
    const bottoms = frame.members.map(
        (n) => app.positions[n.id].y + views.get(n.id)!.geometry.height,
    );

    const x = Math.min(...xs) - 14;
    const y = Math.min(...ys) - 24;
    const width = Math.max(...xs) + NODE_WIDTH + 40 - x;
    const height = Math.max(...bottoms) + 12 - y;

    for (const [name, value] of Object.entries({ x, y, width, height })) {
        frame.rect.setAttribute(name, String(value));
    }
    frame.title.setAttribute('x', String(x + 12));
    frame.title.setAttribute('y', String(y + 16));
}

function routeWires(): void {
    const connections: Connection[] = wires.map((wire) => {
        const a = app.positions[wire.from];
        const b = app.positions[wire.to];
        const from = views.get(wire.from)!.geometry;
        const to = views.get(wire.to)!.geometry;
        return {
            net: wire.from,
            from: { x: a.x + NODE_WIDTH, y: a.y + from.outputY },
            to: { x: b.x, y: b.y + wire.inputY },
            bottom: Math.max(a.y + from.height, b.y + to.height) + 18,
        };
    });

    const { paths, junctions } = routeAll(connections);
    wires.forEach((wire, i) => wire.path.setAttribute('d', paths[i]));

    junctionLayer.replaceChildren();
    for (const { net, x, y } of junctions) {
        svg('circle', { class: 'junction', 'data-net': net, cx: x, cy: y, r: 4 }, junctionLayer);
    }
    styleWires();
}

export function layoutAll(): void {
    let maxX = 0;
    let maxY = 0;
    for (const [id, view] of views) {
        const position = app.positions[id];
        view.group.setAttribute('transform', `translate(${position.x},${position.y})`);
        maxX = Math.max(maxX, position.x + NODE_WIDTH);
        maxY = Math.max(maxY, position.y + view.geometry.height);
    }
    frames.forEach(placeFrame);

    // Extra room so the view can be panned past the last node (like an unbounded canvas).
    const canvas = svgRoot();
    canvas.setAttribute('width', String(maxX + 400));
    canvas.setAttribute('height', String(maxY + 300));
    routeWires();
}

/* ---- live values ---------------------------------------------------------------------------- */

/** A connection is dead when a mux has selected another input. */
function isLive(to: string, from: string): boolean {
    return nodeById(to)!.type !== 'mux' || app.state[to] === from;
}

function stylePath(path: SVGPathElement, live: boolean): void {
    path.classList.toggle('active', live);
    path.classList.toggle('dead', !live);
}

function styleWires(): void {
    const liveNets = new Set<string>();
    for (const wire of wires) {
        const live = isLive(wire.to, wire.from);
        stylePath(wire.path, live);
        if (live) {
            liveNets.add(wire.from);
            // draw live wires on top of dead ones that share a stretch
            wireLayer.appendChild(wire.path);
        }
    }
    for (const dot of junctionLayer.children) {
        dot.classList.toggle('active', liveNets.has((dot as SVGElement).dataset.net!));
    }
}

/** Frequencies, errors and live paths from the last evaluation. */
export function paintDiagram(): void {
    const result = app.result;
    if (!result || !app.chip) {
        return;
    }
    const failed = new Set(result.errors.map((e) => e.id));

    for (const [id, view] of views) {
        view.frequency.textContent = formatClock(result.freq[id]);
        view.group.classList.toggle('err', failed.has(id));
    }
    styleWires();

    for (const tag of tags) {
        const live = isLive(tag.to, tag.source);
        tag.text.textContent = `${tag.source} ${formatClock(result.freq[tag.source] ?? 0)}`;
        stylePath(tag.wire, live);
        tag.group.classList.toggle('dead', !live);
        tag.group.classList.toggle('err', failed.has(tag.source));
    }
}
