/*
 * Node positions of a generated sheet: named bands from top to bottom, and inside a band the
 * clusters in columns of equal width, so that equal clocks line up.
 */
import {
    CELL_GAP,
    CELL_INDENT,
    inputPinY,
    NODE_WIDTH,
    nodeHeight,
    outputPinY,
    TAG_ROOM,
} from '../../shared/node-layout';
import { clockOf, inputsOf, pllCells } from '../../shared/structure';
import type { Layout } from '../../shared/types';
import type { GenNode } from './read-tree';
import { depths, isWire, type GenSheet } from './sheets';

/** Room for the marker right of an output that shows how many users it has. */
const BADGE_ROOM = 40;
/** Between the parts of one clock, which have no tags in between. */
const PART_GAP = 30;
const ROW_GAP = 20;
const CLUSTER_GAP = 30;
const MARGIN = 30;
/** Room for the title of a band above its nodes, and between two bands. */
const BAND_TITLE = 38;
const BAND_GAP = 40;
/** Width to height of a sheet, about that of the diagram area of the window. */
const ASPECT = 1.6;

/** A cluster, placed relative to its own top left corner. */
interface Block {
    at: Layout;
    width: number;
    height: number;
}

/**
 * A PLL with its dividers below it, indented: the PLL is what they belong to. `gates` are those of
 * the dividers, right of them.
 */
function cellBlock(pll: GenNode, dividers: GenNode[], gates: GenNode[]): Block {
    const at: Layout = { [pll.id]: { x: TAG_ROOM, y: 0 } };
    let y = nodeHeight(pll);
    for (const d of dividers) {
        y += CELL_GAP;
        const x = TAG_ROOM + CELL_INDENT;
        at[d.id] = { x, y };
        const gate = gates.find((g) => g.in === d.id);
        if (gate) {
            const level = y + outputPinY(d) - inputPinY(gate, 0);
            at[gate.id] = { x: x + NODE_WIDTH + PART_GAP, y: level };
        }
        y += Math.max(nodeHeight(d), gate ? nodeHeight(gate) : 0);
    }
    const indent = dividers.length ? CELL_INDENT : 0;
    const right = gates.length ? PART_GAP + NODE_WIDTH : 0;
    return { at, width: TAG_ROOM + indent + NODE_WIDTH + right + BADGE_ROOM, height: y };
}

/** Columns in the direction of the clock; a node is level with its input if there is room. */
function chainBlock(nodes: GenNode[]): Block {
    const depth = depths(nodes);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const columns: GenNode[][] = [];
    for (const n of nodes) {
        (columns[depth.get(n.id)!] ??= []).push(n);
    }

    const at: Layout = {};
    let x = columns[0].some((n) => inputsOf(n).length) ? TAG_ROOM : 0;
    let height = 0;
    columns.forEach((column, c) => {
        if (c > 0) {
            // a tag needs room in front of a mux with other inputs
            const close = column.every((n) => n.type !== 'mux' || clockOf(n) !== n.id);
            x += NODE_WIDTH + (close ? PART_GAP : TAG_ROOM + PART_GAP);
        }
        const wanted = new Map(
            column.map((n) => {
                const levels = inputsOf(n).flatMap((input, i) => {
                    const source = byId.get(input);
                    return source && isWire(source) && at[input]
                        ? [at[input].y + outputPinY(source) - inputPinY(n, i)]
                        : [];
                });
                return [n.id, levels.length ? Math.min(...levels) : 0];
            }),
        );
        // stable: nodes with the same input keep their order
        const ordered = [...column].sort((a, b) => wanted.get(a.id)! - wanted.get(b.id)!);
        let y = 0;
        for (const n of ordered) {
            y = Math.max(y, wanted.get(n.id)!);
            at[n.id] = { x, y };
            y += nodeHeight(n);
            height = Math.max(height, y);
            y += ROW_GAP;
        }
    });
    return { at, width: x + NODE_WIDTH + BADGE_ROOM, height };
}

function blockOf(cluster: GenNode[]): Block {
    const pll = cluster.find((n) => n.type === 'pll');
    const dividers = pll ? (pllCells(cluster).get(pll.id) ?? []) : [];
    const gates = dividers.flatMap((d) =>
        cluster.filter((n) => n.type === 'gate' && n.in === d.id && clockOf(n) === clockOf(d)),
    );
    return pll && dividers.length + gates.length + 1 === cluster.length
        ? cellBlock(pll, dividers, gates)
        : chainBlock(cluster);
}

export function placeSheet(sheet: GenSheet, layout: Layout): void {
    const bands = sheet.bands.map((band) => band.clusters.map(blockOf));
    const all = bands.flat();
    const area = all.reduce(
        (sum, b) => sum + (b.width + CLUSTER_GAP) * (b.height + CLUSTER_GAP),
        0,
    );
    const sheetWidth = Math.max(...all.map((b) => b.width), Math.sqrt(area * ASPECT));

    let top = MARGIN;
    for (const blocks of bands) {
        top += BAND_TITLE;
        const step = Math.max(...blocks.map((b) => b.width)) + CLUSTER_GAP;
        const count = Math.max(1, Math.round((sheetWidth + CLUSTER_GAP) / step));
        // always into the column that is filled least, the left one if they are equal
        const bottoms = Array<number>(Math.min(count, blocks.length)).fill(top);
        for (const block of blocks) {
            const c = bottoms.indexOf(Math.min(...bottoms));
            for (const [id, p] of Object.entries(block.at)) {
                layout[id] = { x: MARGIN + c * step + p.x, y: bottoms[c] + p.y };
            }
            bottoms[c] += block.height + CLUSTER_GAP;
        }
        top = Math.max(...bottoms) - CLUSTER_GAP + BAND_GAP;
    }
}
