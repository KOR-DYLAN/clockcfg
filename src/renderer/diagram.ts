/*
 * The clock diagram of the current sheet: nodes, wires, port tags and PLL frames.
 */
import type { ClockNode } from '../shared/types';
import { select } from './detail.js';
import { byId, svg, svgRoot } from './dom.js';
import { formatClock, formatLimit } from './format.js';
import { dragStart, setEditing } from './layout-edit.js';
import { MUX_TALL_INPUTS, muxHzY, muxRowCount } from '../shared/node-layout.js';
import { drawControl, drawShape, Geometry, geometryOf, Sync } from './node-view.js';
import { Connection, routeAll } from './routing.js';
import { highlightedIds, initHighlightSync } from './highlights.js';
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
import { openSheetView, scrollToPoint, setDiagramBounds } from './zoom.js';

/** Port tag left of an input pin. */
const TAG_WIDTH = 104;
const TAG_GAP = 10;
/** Characters that fit in a tag. */
const TAG_CHARS = 15;

function tagText(tag: Tag, clock: string): string {
    if (tag.compact) {
        return clock;
    }
    const room = TAG_CHARS - clock.length - 1;
    const name =
        tag.source.length > room
            ? tag.source.slice(0, Math.max(1, room - 1)) + '\u2026'
            : tag.source;
    return `${name} ${clock}`;
}

/*
 * Changing an element makes the browser lay out the sheet again, which is slow on sheets with
 * thousands of elements; most values stay the same between updates.
 */
function setText(element: SVGTextElement, text: string): void {
    if (element.textContent !== text) {
        element.textContent = text;
    }
}

function setAttribute(element: Element, name: string, value: string): void {
    if (element.getAttribute(name) !== value) {
        element.setAttribute(name, value);
    }
}

interface NodeView {
    group: SVGGElement;
    frequency: SVGTextElement;
    sync: Sync | null;
    geometry: Geometry;
}

interface Wire {
    from: string;
    to: string;
    /** y of the input pin inside the target node (left pin). */
    inputY: number;
    /** pll stacked above its post-div: bottom center → top center. */
    stackIn?: boolean;
    path: SVGPathElement;
    /** As last painted. */
    live?: boolean;
}

interface Tag {
    source: string;
    to: string;
    /** At a mux row, which already names the source: the tag shows only the frequency. */
    compact: boolean;
    group: SVGGElement;
    text: SVGTextElement;
    /** As last painted. */
    live?: boolean;
    err?: boolean;
}

interface Frame {
    members: ClockNode[];
    rect: SVGRectElement;
    title: SVGTextElement | null;
    /** Close around the nodes, leaving out their tags. */
    tight: boolean;
}

let views = new Map<string, NodeView>();
let wires: Wire[] = [];
let tags: Tag[] = [];
let frames: Frame[] = [];
/** Wires of a connection a mux does not select, below the live ones. */
let deadLayer: SVGGElement;
let liveLayer: SVGGElement;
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

    const view = focus ? views.get(focus) : undefined;
    if (!view || !focus) {
        openSheetView();
        return;
    }
    const position = app.positions[focus];
    view.group.classList.add('hl');
    setTimeout(() => view.group.classList.remove('hl'), 1500);
    scrollToPoint(position.x, position.y);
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

/** Small port shape at a mux row (matches schematic: one connector per input). */
function drawMuxInputStub(mux: ClockNode, parent: SVGGElement, y: number): void {
    if (mux.type !== 'mux') {
        return;
    }
    const d = `M-10,${y - 8} H-3 L0,${y} L-3,${y + 8} H-10 Z`;
    svg('path', { class: 'mux-in', d }, parent);
}

/** Stand-in for a wire from a port (or from another sheet): a tag at the input pin. */
function drawTag(source: ClockNode, to: string, parent: SVGGElement, y: number): void {
    const group = svg('g', { class: 'port', 'data-tag': tags.length }, parent);
    const x1 = -TAG_GAP;
    const x0 = x1 - TAG_WIDTH;

    // the flag and the short line to the input pin are one path: sheets have thousands of tags
    const flag = `M${x0},${y - 9} H${x1 - 8} L${x1},${y} L${x1 - 8},${y + 9} H${x0} Z M${x1},${y} H0`;
    svg('path', { class: 'flag', d: flag }, group);
    const text = svg('text', { x: x0 + 5, y: y + 4 }, group);

    // the row of a mux already names the source; a title per tag is costly on large sheets
    const compact = nodeById(to)!.type === 'mux';
    if (!compact) {
        const sheet = sheets().find((s) => s.id === sheetOf(source));
        const where = sheets().length > 1 ? `"${sheet?.title}" \u203a ` : '';
        svg('title', {}, group).textContent = `Go to ${where}${source.label}`;
    }
    tags.push({ source: source.id, to, compact, group, text });
}

/**
 * Events of all tags, on the layer of the nodes: a sheet can have thousands of tags.
 * A tag goes to its source; hovering it highlights the source and its other tags.
 */
function listenToTags(layer: SVGGElement): void {
    const tagAt = (target: EventTarget | null): Tag | undefined => {
        const element = target instanceof Element ? target.closest<SVGGElement>('.port') : null;
        return element?.dataset.tag === undefined ? undefined : tags[Number(element.dataset.tag)];
    };
    // capture: before the node around the tag selects itself
    layer.addEventListener(
        'pointerdown',
        (event) => {
            if (tagAt(event.target) && !app.editing) {
                event.stopPropagation();
            }
        },
        true,
    );
    layer.addEventListener('click', (event) => {
        const tag = tagAt(event.target);
        if (tag && !app.editing) {
            showSheet(sheetOf(nodeById(tag.source)!), tag.source);
        }
    });
    layer.addEventListener('pointerover', (event) => {
        const tag = tagAt(event.target);
        if (tag && tag !== tagAt(event.relatedTarget)) {
            trace(tag.source, true);
        }
    });
    layer.addEventListener('pointerout', (event) => {
        const tag = tagAt(event.target);
        if (tag && tag !== tagAt(event.relatedTarget)) {
            trace(tag.source, false);
        }
    });
}

/** Marker on the output of a node whose users show tags: how many there are. */
function drawUserBadge(node: ClockNode, parent: SVGGElement, y: number, width: number): void {
    const users = consumersOf(node.id);
    const title = 'Used by ' + users.map((u) => u.id).join(', ');
    const badge = svg('g', { class: 'out-port' }, parent);
    const x = width + 4;

    svg('path', { class: 'flag', d: `M${x},${y - 9} h22 l8,9 l-8,9 h-22 Z` }, badge);
    svg('text', { x: width + 16, y: y + 4 }, badge).textContent = String(users.length);
    svg('title', {}, badge).textContent = title;

    badge.addEventListener('pointerenter', () => trace(node.id, true));
    badge.addEventListener('pointerleave', () => trace(node.id, false));
}

/* ---- building ------------------------------------------------------------------------------- */

/** Nodes that hold the settings of one driver clock (`hw`), with the clock itself. */
function driverSets(): string[][] {
    const sets = new Map<string, string[]>();
    for (const n of chip().nodes) {
        if (n.hw && n.hw !== n.id) {
            sets.set(n.hw, [...(sets.get(n.hw) ?? []), n.id]);
        }
    }
    return [...sets].map(([hw, ids]) => (nodeById(hw) ? [...ids, hw] : ids));
}

/**
 * A named frame around the nodes of each PLL and each node group on this sheet, and a tight
 * one without a name around each driver clock drawn as several nodes.
 */
function buildFrames(layer: SVGGElement): void {
    // outer frames first: a later one is drawn on top
    const nodeGroups = [...(chip().groups || [])].sort((a, b) => b.nodes.length - a.nodes.length);
    const wanted = [
        ...nodeGroups.map((g) => ({
            kind: 'band',
            label: g.label || g.id,
            ids: g.nodes,
        })),
        ...(chip().plls || []).map((p) => ({
            kind: 'pll',
            label: p.label || p.id,
            ids: [p.m, p.n, ...p.outputs],
        })),
        ...driverSets().map((ids) => ({ kind: 'set', label: '', ids })),
    ];
    for (const { kind, label, ids } of wanted) {
        const members = ids.map((id) => nodeById(id)!).filter((n) => sheetOf(n) === app.sheet);
        if (!members.length) {
            continue;
        }
        const group = svg('g', { class: `group ${kind}` }, layer);
        const tight = kind === 'set';
        const rect = svg('rect', { rx: tight ? 8 : 12 }, group);
        let title: SVGTextElement | null = null;
        if (label) {
            title = svg('text', {}, group);
            title.textContent = label;
        }
        frames.push({ members, rect, title, tight });
    }
}

function buildNode(node: ClockNode, layer: SVGGElement): void {
    const geometry = geometryOf(node);
    const tallMux = node.type === 'mux' && muxRowCount(node) >= MUX_TALL_INPUTS;
    const group = svg(
        'g',
        { class: `node ${node.type}${tallMux ? ' tall' : ''}`, 'data-id': node.id },
        layer,
    );
    drawShape(node, group, geometry);
    const sync = drawControl(node, group, geometry);

    // bottom line: current frequency and allowed range
    const x = node.type === 'mux' ? 8 : 10;
    const y = node.type === 'mux' ? muxHzY(geometry.height) : geometry.height - 6;
    const frequency = svg(
        'text',
        {
            class: 'hz',
            x,
            y,
            ...(node.type === 'mux' ? { 'dominant-baseline': 'alphabetic' } : {}),
        },
        group,
    );
    const limitText = svg('text', { class: 'lim', x: geometry.width - 6, y }, group);
    const limit = limitOf(node);
    limitText.textContent = formatLimit(limit);
    if (limit) {
        svg('title', {}, limitText).textContent = 'Allowed clock: ' + formatLimit(limit);
    }

    const wiredFrom = (source: ClockNode): boolean => {
        if (sheetOf(source) !== app.sheet) {
            return false;
        }
        if (isPort(source)) {
            return false;
        }
        return true;
    };

    // inputs: a wire, or a tag for ports and other sheets
    inputsOf(node).forEach((id, i) => {
        const source = nodeById(id)!;
        const inputY = geometry.inputY(i);
        const muxListsSource = node.type === 'mux' && node.inputs!.includes(source.id);
        if (!wiredFrom(source) && !muxListsSource) {
            drawTag(source, node.id, group, inputY);
        } else if (muxListsSource && (sheetOf(source) !== app.sheet || isPort(source))) {
            svg('circle', { class: 'pin', cx: 0, cy: inputY, r: 3 }, group);
        } else {
            const path = svg('path', { class: 'edge' }, deadLayer);
            wires.push({ from: id, to: node.id, inputY, path });
            svg('circle', { class: 'pin', cx: 0, cy: inputY, r: 3 }, group);
            drawMuxInputStub(node, group, inputY);
        }
    });

    // output
    const users = consumersOf(node.id);
    if (users.length) {
        svg('circle', { class: 'pin', cx: geometry.width, cy: geometry.outputY, r: 3 }, group);
        if (isPort(node) || users.some((u) => sheetOf(u) !== app.sheet)) {
            drawUserBadge(node, group, geometry.outputY, geometry.width);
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
    deadLayer = svg('g', {}, canvas);
    liveLayer = svg('g', {}, canvas);
    junctionLayer = svg('g', {}, canvas);
    const nodeLayer = svg('g', {}, canvas);
    listenToTags(nodeLayer);

    buildFrames(frameLayer);
    for (const node of chip().nodes) {
        if (sheetOf(node) === app.sheet) {
            buildNode(node, nodeLayer);
        }
    }
    syncControls();
    layoutAll();
    markConnections(app.selected, true);
}

export function syncHighlightClasses(): void {
    const marks = highlightedIds();
    for (const [id, view] of views) {
        view.group.classList.toggle('chg', marks.has(id));
    }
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
    markConnections(id, on);
}

/** Highlight the wires and tags into and out of a node, and the nodes at their other end. */
function markConnections(id: string | null, on: boolean): void {
    if (!id) {
        return;
    }
    for (const wire of wires) {
        if (wire.from === id || wire.to === id) {
            wire.path.classList.toggle('focus', on);
            views.get(wire.from === id ? wire.to : wire.from)?.group.classList.toggle('near', on);
            if (on) {
                // on top of the other wires of its layer
                wire.path.parentNode!.appendChild(wire.path);
            }
        }
    }
    for (const tag of tags) {
        if (tag.source === id || tag.to === id) {
            tag.group.classList.toggle('focus', on);
            views.get(tag.source === id ? tag.to : tag.source)?.group.classList.toggle('near', on);
        }
    }
}

/* ---- positions and wires -------------------------------------------------------------------- */

/** `tagged`: nodes with tags left of them, which the frame has to enclose too. */
function placeFrame(frame: Frame, tagged: Set<string>): void {
    const tagRoom = frame.tight ? 0 : TAG_GAP + TAG_WIDTH;
    const lefts = frame.members.map(
        (n) => app.positions[n.id].x - (tagged.has(n.id) ? tagRoom : 0),
    );
    const ys = frame.members.map((n) => app.positions[n.id].y);
    const bottoms = frame.members.map(
        (n) => app.positions[n.id].y + views.get(n.id)!.geometry.height,
    );

    const [left, top, right, bottom] = frame.tight ? [6, 6, 6, 6] : [14, 24, 40, 12];
    const x = Math.min(...lefts) - left;
    const y = Math.min(...ys) - top;
    const rights = frame.members.map(
        (n) => app.positions[n.id].x + views.get(n.id)!.geometry.width,
    );
    const width = Math.max(...rights) + right - x;
    const height = Math.max(...bottoms) + bottom - y;

    for (const [name, value] of Object.entries({ x, y, width, height })) {
        setAttribute(frame.rect, name, String(value));
    }
    if (frame.title) {
        setAttribute(frame.title, 'x', String(x + 12));
        setAttribute(frame.title, 'y', String(y + 16));
    }
}

function routeWires(): void {
    const connections: Connection[] = wires.map((wire) => {
        const a = app.positions[wire.from];
        const b = app.positions[wire.to];
        const fromG = views.get(wire.from)!.geometry;
        const toG = views.get(wire.to)!.geometry;
        const stacked = Boolean(wire.stackIn);
        return {
            net: stacked ? `${wire.from}>${wire.to}` : wire.from,
            from: stacked
                ? { x: a.x + fromG.width / 2, y: a.y + fromG.height }
                : { x: a.x + fromG.width, y: a.y + fromG.outputY },
            to: stacked ? { x: b.x + toG.width / 2, y: b.y } : { x: b.x, y: b.y + wire.inputY },
            bottom: Math.max(a.y + fromG.height, b.y + toG.height) + 18,
            ...(stacked ? { pllStack: true } : {}),
        };
    });

    const { paths, junctions } = routeAll(connections);
    wires.forEach((wire, i) => setAttribute(wire.path, 'd', paths[i]));

    const dots = junctions.map(({ net, x, y }) => `${net}:${x},${y}`).join(' ');
    if (junctionLayer.dataset.dots !== dots) {
        junctionLayer.dataset.dots = dots;
        junctionLayer.replaceChildren();
        for (const { net, x, y } of junctions) {
            const attributes = { class: 'junction', 'data-net': net, cx: x, cy: y, r: 4 };
            svg('circle', attributes, junctionLayer);
        }
    }
    styleWires();
}

export function layoutAll(): void {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = 0;
    let maxY = 0;
    const grow = (x: number, y: number, w: number, h: number): void => {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x + w);
        maxY = Math.max(maxY, y + h);
    };
    for (const [id, view] of views) {
        const position = app.positions[id];
        setAttribute(view.group, 'transform', `translate(${position.x},${position.y})`);
        grow(position.x, position.y, view.geometry.width, view.geometry.height);
    }
    const tagged = new Set(tags.map((t) => t.to));
    frames.forEach((frame) => {
        placeFrame(frame, tagged);
        const fx = Number(frame.rect.getAttribute('x'));
        const fy = Number(frame.rect.getAttribute('y'));
        const fw = Number(frame.rect.getAttribute('width'));
        const fh = Number(frame.rect.getAttribute('height'));
        grow(fx, fy, fw, fh);
    });
    if (!Number.isFinite(minX)) {
        minX = 0;
        minY = 0;
    }
    setDiagramBounds(minX, minY, maxX, maxY);
    routeWires();
}

let layoutFrame = 0;

/** layoutAll() once before the next frame: pointer moves come faster than the screen. */
export function layoutSoon(): void {
    if (!layoutFrame) {
        layoutFrame = requestAnimationFrame(() => {
            layoutFrame = 0;
            layoutAll();
        });
    }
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
        if (live) {
            liveNets.add(wire.from);
        }
        if (live !== wire.live) {
            wire.live = live;
            stylePath(wire.path, live);
            // live wires are drawn on top of dead ones that share a stretch
            (live ? liveLayer : deadLayer).appendChild(wire.path);
        }
    }
    for (const dot of junctionLayer.children) {
        const net = (dot as SVGElement).dataset.net!;
        const on = liveNets.has(net);
        dot.classList.toggle('active', on);
        dot.classList.toggle('dead', !on);
    }
}

/** Frequencies, errors and live paths from the last evaluation. */
export function paintDiagram(): void {
    const result = app.result;
    if (!result || !app.chip) {
        return;
    }
    const failed = new Set(result.errors.map((e) => e.id));

    const marks = highlightedIds();
    for (const [id, view] of views) {
        setText(view.frequency, formatClock(result.freq[id]));
        view.group.classList.toggle('err', failed.has(id));
        view.group.classList.toggle('chg', marks.has(id));
    }
    styleWires();

    // most tags keep their look between evaluations: touch only those that change
    for (const tag of tags) {
        const live = isLive(tag.to, tag.source);
        const err = failed.has(tag.source);
        setText(tag.text, tagText(tag, formatClock(result.freq[tag.source] ?? 0)));
        if (live !== tag.live) {
            tag.live = live;
            tag.group.classList.toggle('dead', !live);
        }
        if (err !== tag.err) {
            tag.err = err;
            tag.group.classList.toggle('err', err);
        }
    }
}

initHighlightSync(() => syncHighlightClasses());
