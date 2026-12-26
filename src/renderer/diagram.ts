/*
 * The clock diagram of the current sheet: nodes, wires, port tags and PLL frames.
 */
import type { ClockNode } from '../shared/types';
import { select } from './detail.js';
import { byId, option, svg, svgRoot } from './dom.js';
import { formatClock, formatHz, formatLimit } from './format.js';
import { dragStart, setEditing } from './layout-edit.js';
import { CELL_TRUNK_X, isCompactMux } from '../shared/node-layout.js';
import type { Box } from '../shared/nearest.js';
import { clusters, isPllDivider, pllCells } from '../shared/structure.js';
import {
    drawBrief,
    drawControl,
    drawShape,
    Geometry,
    geometryOf,
    Sync,
    trimLabel,
} from './node-view.js';
import { fittingSize } from '../shared/brief-label.js';
import { Connection, routeAll } from './routing.js';
import { highlightedIds, initHighlightSync } from './highlights.js';
import {
    app,
    bypassNote,
    chip,
    consumersOf,
    inputsOf,
    isPort,
    limitOf,
    nodeById,
    sheetOf,
    sheets,
} from './store.js';
import { setView } from './tree-view.js';
import { openSheetView, scrollToPoint, setDiagramBounds } from './zoom.js';

/** Port tag left of an input pin. */
const TAG_WIDTH = 104;
const TAG_GAP = 10;
/** Characters that fit in a tag. */
const TAG_CHARS = 15;
/** The same in the zoomed out view, which shows only the name, and its largest size. */
const TAG_BRIEF_CHARS = 13;
const TAG_BRIEF_SIZE = 17;

function tagText(tag: Tag, clock: string): string {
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
    /** The rate in the zoomed out view. */
    setBrief: (rate: string) => void;
    sync: Sync | null;
    geometry: Geometry;
}

interface Wire {
    from: string;
    to: string;
    /** y of the input pin inside the target node (left pin). */
    inputY: number;
    /** From a PLL down to its divider, inside the cell of the PLL. */
    branch: boolean;
    path: SVGPathElement;
    /** As last painted. */
    live?: boolean;
}

interface Tag {
    source: string;
    to: string;
    /** At a mux that shows only its selected input: the source changes with the setting. */
    follows: boolean;
    /** Tooltip. */
    title: SVGTitleElement;
    group: SVGGElement;
    text: SVGTextElement;
    /** Only the name, for the zoomed out view. */
    brief: SVGTextElement;
    /** As last painted. */
    live?: boolean;
    err?: boolean;
}

interface Frame {
    members: ClockNode[];
    rect: SVGRectElement;
    title: SVGTextElement | null;
    /** The frame encloses the port tags and output markers of its nodes. */
    ports: boolean;
    /** Left, top, right, bottom. */
    pad: [number, number, number, number];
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
    byId('sheetBar').hidden = sheets().length < 2;
    const list = byId<HTMLSelectElement>('sheetSel');
    list.replaceChildren(...sheets().map((s) => option(s.id, s.title)));
    list.value = app.sheet;
    list.onchange = () => showSheet(list.value);

    for (const sheet of sheets()) {
        const tab = document.createElement('button');
        tab.textContent = sheet.title;
        tab.dataset.sheet = sheet.id;
        tab.classList.toggle('active', sheet.id === app.sheet);
        tab.onclick = () => showSheet(sheet.id);
        tabs.appendChild(tab);
    }
    tabs.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** Switch sheets, optionally scrolling to a node and highlighting it. */
export function showSheet(id: string, focus?: string): void {
    if (app.editing) {
        setEditing(false);
    }
    setView('diagram');
    app.sheet = id;
    renderTabs();
    markFailedSheets();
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

function describeTag(tag: Tag): void {
    const source = nodeById(tag.source)!;
    const sheet = sheets().find((s) => s.id === sheetOf(source));
    const where = sheets().length > 1 ? `"${sheet?.title}" \u203a ` : '';
    tag.title.textContent = `Go to ${where}${source.label}`;
    const name = trimLabel(tag.source, TAG_BRIEF_CHARS);
    tag.brief.textContent = name;
    tag.brief.style.fontSize = `${fittingSize(name, TAG_WIDTH - 20, TAG_BRIEF_SIZE)}px`;
}

/** Stand-in for a wire from a port (or from another sheet): a tag at the input pin. */
function drawTag(source: ClockNode, to: ClockNode, parent: SVGGElement, y: number): void {
    const group = svg('g', { class: 'port', 'data-tag': tags.length }, parent);
    const x1 = -TAG_GAP;
    const x0 = x1 - TAG_WIDTH;

    // the flag and the short line to the input pin are one path: sheets have many tags
    const flag = `M${x0},${y - 9} H${x1 - 8} L${x1},${y} L${x1 - 8},${y + 9} H${x0} Z M${x1},${y} H0`;
    svg('path', { class: 'flag', d: flag }, group);
    const text = svg('text', { x: x0 + 5, y: y + 4 }, group);
    const brief = svg('text', { class: 'brief-part', x: x0 + 4, y: y + 5 }, group);
    const title = svg('title', {}, group);
    const follows = isCompactMux(to);
    const tag = { source: source.id, to: to.id, follows, group, text, brief, title };
    describeTag(tag);
    tags.push(tag);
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

/** How the connection from `source` to `target` is drawn on the current sheet. */
function linkOf(source: ClockNode, target: ClockNode): 'branch' | 'wire' | 'tag' {
    if (sheetOf(source) !== app.sheet || sheetOf(target) !== app.sheet) {
        return 'tag';
    }
    if (isPllDivider(source, target)) {
        return 'branch';
    }
    return isPort(source) || isCompactMux(target) ? 'tag' : 'wire';
}

/**
 * Frames, from the outside in: the named groups of the chip description, PLLs described by their
 * dividers, a cell around each PLL with its dividers, and one around the nodes of each clock.
 */
function buildFrames(layer: SVGGElement): void {
    const here = chip().nodes.filter((n) => sheetOf(n) === app.sheet);
    const cells = [...pllCells(here)].filter(([, dividers]) => dividers.length);
    const inCell = new Set(cells.flatMap(([id, dividers]) => [id, ...dividers.map((d) => d.id)]));
    const clocks = clusters(
        here.filter((n) => !inCell.has(n.id)),
        (source, target) => linkOf(source, target) === 'wire',
    ).filter((nodes) => nodes.length > 1);

    type Wanted = Pick<Frame, 'ports' | 'pad'> & { kind: string; label: string; ids: string[] };
    const named = { ports: true, pad: [14, 34, 14, 14] } as const;
    const wanted: Wanted[] = [
        ...[...(chip().groups ?? [])]
            .sort((a, b) => b.nodes.length - a.nodes.length)
            .map((g) => ({ ...named, kind: 'band', label: g.label || g.id, ids: g.nodes })),
        ...(chip().plls ?? []).map((p) => ({
            ...named,
            kind: 'pll',
            label: p.label || p.id,
            ids: [p.m, p.n, ...p.outputs],
        })),
        ...cells.map(([id, dividers]) => ({
            kind: 'cell',
            label: '',
            ids: [id, ...dividers.map((d) => d.id)],
            ports: true,
            pad: [6, 8, 4, 8],
        })),
        ...clocks.map((nodes) => ({
            kind: 'set',
            label: '',
            ids: nodes.map((n) => n.id),
            ports: false,
            pad: [6, 6, 6, 6],
        })),
    ].map((w) => ({ ...w, pad: [...w.pad] as Frame['pad'] }));

    for (const { kind, label, ids, ports, pad } of wanted) {
        const members = ids.map((id) => nodeById(id)!).filter((n) => sheetOf(n) === app.sheet);
        if (!members.length) {
            continue;
        }
        const group = svg('g', { class: `group ${kind}` }, layer);
        const rect = svg('rect', { rx: 10 }, group);
        let title: SVGTextElement | null = null;
        if (label) {
            title = svg('text', {}, group);
            title.textContent = label;
        }
        frames.push({ members, rect, title, ports, pad });
    }
}

function buildNode(node: ClockNode, layer: SVGGElement): void {
    const geometry = geometryOf(node);
    const group = svg('g', { class: `node ${node.type}`, 'data-id': node.id }, layer);
    drawShape(node, group, geometry);
    const sync = drawControl(node, group, geometry);

    // bottom line: current frequency and allowed range
    const y = geometry.height - 7;
    const frequency = svg('text', { class: 'hz', x: 10, y }, group);
    const limitText = svg('text', { class: 'lim', x: geometry.width - 6, y }, group);
    const limit = limitOf(node);
    limitText.textContent = formatLimit(limit);
    const end = (hz?: number): string => (hz === undefined ? 'unknown' : formatHz(hz));
    svg('title', {}, limitText).textContent =
        `Min clock: ${end(limit.min)}\nMax clock: ${end(limit.max)}`;

    const setBrief = drawBrief(node, group, geometry);

    // inputs: a wire, or a tag for ports and other sheets
    const pin = (y: number): void => {
        svg('circle', { class: 'pin', cx: 0, cy: y, r: 3 }, group);
    };
    if (isCompactMux(node)) {
        const selected = nodeById(String(app.state[node.id])) ?? nodeById(node.inputs![0])!;
        drawTag(selected, node, group, geometry.inputY(0));
        pin(geometry.inputY(0));
    } else {
        inputsOf(node).forEach((id, i) => {
            const source = nodeById(id)!;
            const inputY = geometry.inputY(i);
            const link = linkOf(source, node);
            if (link !== 'tag') {
                const path = svg('path', { class: 'edge' }, deadLayer);
                wires.push({ from: id, to: node.id, inputY, branch: link === 'branch', path });
            } else {
                drawTag(source, node, group, inputY);
            }
            pin(inputY);
        });
    }

    // output
    const users = consumersOf(node.id);
    if (users.length) {
        svg('circle', { class: 'pin', cx: geometry.width, cy: geometry.outputY, r: 3 }, group);
        if (users.some((u) => linkOf(node, u) === 'tag')) {
            drawUserBadge(node, group, geometry.outputY, geometry.width);
        }
    }

    group.addEventListener('pointerdown', (event) => {
        if (!app.panKey && event.button === 0) {
            select(node.id);
        }
        dragStart(event, node.id, group);
    });
    views.set(node.id, { group, frequency, setBrief, sync, geometry });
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

/** The nodes of the sheet with their place in the diagram. */
export function nodeBoxes(): Box[] {
    return [...views].map(([id, { geometry }]) => {
        const { x, y } = app.positions[id];
        return { id, x, y, width: geometry.width, height: geometry.height };
    });
}

export const nodeElement = (id: string): SVGGElement | undefined => views.get(id)?.group;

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

/** Room right of a node for the marker of its users. */
const BADGE_ROOM = 40;

/** `tagged`: nodes with tags left of them. */
function placeFrame(frame: Frame, tagged: Set<string>): void {
    const boxes = frame.members.map((n) => {
        const { x, y } = app.positions[n.id];
        const { width, height } = views.get(n.id)!.geometry;
        return {
            left: x - (frame.ports && tagged.has(n.id) ? TAG_GAP + TAG_WIDTH : 0),
            top: y,
            right: x + width + (frame.ports && consumersOf(n.id).length ? BADGE_ROOM : 0),
            bottom: y + height,
        };
    });
    const [left, top, right, bottom] = frame.pad;
    const x = Math.min(...boxes.map((b) => b.left)) - left;
    const y = Math.min(...boxes.map((b) => b.top)) - top;
    const width = Math.max(...boxes.map((b) => b.right)) + right - x;
    const height = Math.max(...boxes.map((b) => b.bottom)) + bottom - y;

    for (const [name, value] of Object.entries({ x, y, width, height })) {
        setAttribute(frame.rect, name, String(value));
    }
    if (frame.title) {
        setAttribute(frame.title, 'x', String(x + 12));
        setAttribute(frame.title, 'y', String(y + 16));
    }
}

/** The lines to the dividers of a PLL do not mix with the wire at its output. */
const netOf = (wire: Wire): string => (wire.branch ? wire.from + '>' : wire.from);

function routeWires(): void {
    const connections: Connection[] = wires.map((wire) => {
        const a = app.positions[wire.from];
        const b = app.positions[wire.to];
        const fromG = views.get(wire.from)!.geometry;
        const toG = views.get(wire.to)!.geometry;
        return {
            net: netOf(wire),
            from: wire.branch
                ? { x: a.x + CELL_TRUNK_X, y: a.y + fromG.height }
                : { x: a.x + fromG.width, y: a.y + fromG.outputY },
            to: { x: b.x, y: b.y + wire.inputY },
            bottom: Math.max(a.y + fromG.height, b.y + toG.height) + 18,
            branch: wire.branch,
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
            liveNets.add(netOf(wire));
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
        const rate = formatClock(result.freq[id]) + bypassNote(nodeById(id));
        setText(view.frequency, rate);
        view.setBrief(rate);
        view.group.classList.toggle('stopped', !result.freq[id]);
        view.group.classList.toggle('err', failed.has(id));
        view.group.classList.toggle('chg', marks.has(id));
    }
    styleWires();

    // most tags keep their look between evaluations: touch only those that change
    for (const tag of tags) {
        const selected = String(app.state[tag.to]);
        if (tag.follows && tag.source !== selected && nodeById(selected)) {
            markConnections(app.selected, false);
            tag.source = selected;
            describeTag(tag);
            markConnections(app.selected, true);
        }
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

/** Error marker on the tabs of sheets with a failed node. */
export function markFailedSheets(): void {
    const failed = new Set(
        (app.result?.errors ?? []).flatMap((e) => {
            const node = nodeById(e.id);
            return node ? [sheetOf(node)] : [];
        }),
    );
    for (const tab of byId('tabs').children) {
        tab.classList.toggle('err', failed.has((tab as HTMLElement).dataset.sheet!));
    }
}
