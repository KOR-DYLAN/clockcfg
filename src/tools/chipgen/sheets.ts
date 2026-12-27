/*
 * Divides the clocks of a chip into sheets and named groups. Only the structure of the tree and
 * the word structure of the clock names are used ("a_uart0" and "a_uart1" are one family,
 * whatever the words are), so a new chipset needs no code here.
 */
import {
    clockOf,
    clusters,
    inputsOf,
    isPllDivider,
    isSourceGate,
    pllCells,
} from '../../shared/structure';
import type { GenNode } from './read-tree';

/** Sheets are split above this many nodes. */
const SHEET_MAX = 120;
/** A block with more single gates than this gets separate gate sheets. */
const GATES_INLINE_MAX = 30;
/** A clock with more users than this is drawn as tags at its users instead of wires. */
const PORT_USERS = 4;
/** ... unless they are only gates: one fan of wires that crosses nothing. */
const GATE_FAN_MAX = 12;

/** A named band of a sheet. Each cluster is drawn as one unit. */
export interface Band {
    label: string;
    clusters: GenNode[][];
}

export interface GenSheet {
    id: string;
    title: string;
    bands: Band[];
}

const natural = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/** A clock source, or the gate at its output. */
function isSourceOutput(n: GenNode | undefined, byId: Map<string, GenNode>): boolean {
    const from = n?.in === undefined ? undefined : byId.get(n.in);
    return n?.type === 'source' || (!!n && !!from && isSourceGate(from, n));
}

/** `target` is the gate of the same clock as the PLL divider `source`: the two are one part. */
function isDividerGate(source: GenNode, target: GenNode, byId: Map<string, GenNode>): boolean {
    const pll = source.type === 'divider' ? byId.get(source.in!) : undefined;
    return pll?.type === 'pll' && target.type === 'gate' && clockOf(source) === clockOf(target);
}

/* ---- ports ---------------------------------------------------------------------------------- */

/**
 * Mark the clocks that are shown as tags at their users: PLLs and what divides a PLL or a source
 * directly, clocks with many users, and clocks whose wire would run past another node.
 */
export function markPorts(nodes: GenNode[]): void {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const users = new Map<string, GenNode[]>();
    for (const n of nodes) {
        for (const input of inputsOf(n)) {
            users.set(input, [...(users.get(input) ?? []), n]);
        }
    }
    for (const n of nodes) {
        const from = n.type === 'divider' ? byId.get(n.in!) : undefined;
        const list = users.get(n.id) ?? [];
        const gateFan =
            list.length <= GATE_FAN_MAX &&
            list.every((u) => u.type === 'gate' && u.block === n.block);
        const hasGate = list.length === 1 && isDividerGate(n, list[0], byId);
        const divider = n.type === 'gate' ? byId.get(n.in!) : undefined;
        if (
            n.type === 'pll' ||
            (from?.type === 'pll' && !hasGate) ||
            (divider && list.length && isDividerGate(divider, n, byId)) ||
            isSourceOutput(from, byId) ||
            (n.type !== 'source' && isSourceOutput(n, byId)) ||
            (n.type !== 'source' && list.length > PORT_USERS && !gateFan)
        ) {
            n.port = true;
        }
        if (n.type === 'source' && list.length === 1 && isSourceGate(n, list[0])) {
            n.port = false;
        }
    }

    const depth = depths(nodes);
    for (const n of nodes) {
        for (const input of inputsOf(n)) {
            const source = byId.get(input);
            if (source && isWire(source) && depth.get(n.id)! - depth.get(input)! > 1) {
                source.port = true;
            }
        }
    }
}

/** Drawn as a wire if both ends are on one sheet; the page shows sources and ports as tags. */
export const isWire = (source: GenNode): boolean => !(source.port ?? source.type === 'source');

const joined = (source: GenNode, target: GenNode): boolean =>
    isWire(source) || isPllDivider(source, target);

/** Longest chain of wires in front of each node, inside `group`. */
export function depths(group: GenNode[]): Map<string, number> {
    const inGroup = new Map(group.map((n) => [n.id, n]));
    const depth = new Map<string, number>();
    const visit = (n: GenNode): number => {
        const known = depth.get(n.id);
        if (known !== undefined) {
            return known;
        }
        depth.set(n.id, 0); // a loop of muxes ends here
        let d = 0;
        for (const input of inputsOf(n)) {
            const source = inGroup.get(input);
            if (source && isWire(source)) {
                d = Math.max(d, visit(source) + 1);
            }
        }
        depth.set(n.id, d);
        return d;
    };
    group.forEach(visit);
    return depth;
}

/* ---- families of clock names ---------------------------------------------------------------- */

const nameOf = (cluster: GenNode[]): string => {
    const ids = new Set(cluster.map((n) => n.id));
    return clockOf(cluster.find((n) => !inputsOf(n).some((i) => ids.has(i))) ?? cluster[0]);
};

const wordsOf = (cluster: GenNode[]): string[] => nameOf(cluster).split(/[_-]+/);

/** Words that all names start with say nothing: "x_uart", "x_can" are the families uart, can. */
function commonWords(list: GenNode[][]): number {
    const names = list.map(wordsOf);
    const shortest = Math.min(...names.map((w) => w.length));
    let count = 0;
    while (count < shortest - 1 && names.every((w) => w[count] === names[0][count])) {
        count++;
    }
    return count;
}

/** Clusters by `words` words of their name after the first `skip`; the number of a word does not count. */
function families(list: GenNode[][], skip: number, words: number): Band[] {
    const found = new Map<string, GenNode[][]>();
    for (const cluster of list) {
        const key = wordsOf(cluster)
            .slice(skip, skip + words)
            .map((w) => w.replace(/(?<=[a-z])\d+$/i, ''))
            .join('_');
        found.set(key, [...(found.get(key) ?? []), cluster]);
    }
    return [...found]
        .map(([label, members]) => ({ label, clusters: members }))
        .sort((a, b) => natural(a.label, b.label));
}

/** Bands by family, if the names have families at all; a clock alone in its family goes to "Other". */
function familyBands(list: GenNode[][], skip: number, words: number): Band[] {
    const bands = families(list, skip, words);
    const real = bands.filter((b) => b.clusters.length > 1);
    if (real.length < 2) {
        return list.length ? [{ label: 'Clocks', clusters: list }] : [];
    }
    const rest = bands.filter((b) => b.clusters.length === 1).flatMap((b) => b.clusters);
    return rest.length ? [...real, { label: 'Other clocks', clusters: rest }] : real;
}

/* ---- sheets --------------------------------------------------------------------------------- */

const sizeOf = (list: GenNode[][]): number => list.reduce((sum, c) => sum + c.length, 0);

/** Bands in parts of at most `SHEET_MAX` nodes. A band is only split if it is larger than that. */
function pages(bands: Band[]): Band[][] {
    const out: Band[][] = [];
    let room = 0;
    const put = (band: Band): void => {
        const size = sizeOf(band.clusters);
        if (!out.length || size > room) {
            out.push([]);
            room = SHEET_MAX;
        }
        out.at(-1)!.push(band);
        room -= size;
    };
    for (const band of bands) {
        let part: GenNode[][] = [];
        for (const cluster of band.clusters) {
            if (part.length && sizeOf(part) + cluster.length > SHEET_MAX) {
                put({ label: band.label, clusters: part });
                part = [];
            }
            part.push(cluster);
        }
        put({ label: band.label, clusters: part });
    }
    return out;
}

interface Part {
    id: string;
    title: string;
    bands: Band[];
}

/** The sheets of one SFR block. */
function blockParts(group: GenNode[]): Part[] {
    const byId = new Map(group.map((n) => [n.id, n]));
    const all = clusters(group, joined);
    all.sort((a, b) => natural(nameOf(a), nameOf(b)));

    const plls = pllCells(group);
    const take = (test: (c: GenNode[]) => boolean): GenNode[][] => {
        const taken = all.filter(test);
        taken.forEach((c) => all.splice(all.indexOf(c), 1));
        return taken;
    };
    const infra: Band[] = [
        { label: 'Clock sources', clusters: take((c) => c.every((n) => isSourceOutput(n, byId))) },
        { label: 'PLLs', clusters: take((c) => c.some((n) => plls.has(n.id))) },
        {
            label: 'Source dividers',
            clusters: take(
                (c) =>
                    c.length === 1 &&
                    c[0].type === 'divider' &&
                    isSourceOutput(byId.get(c[0].in!), byId),
            ),
        },
    ].filter((b) => b.clusters.length);

    // gates on their own: by the clock they gate
    const single = take((c) => c.length === 1 && c[0].type === 'gate');
    const byInput = new Map<string, GenNode[][]>();
    for (const c of single) {
        byInput.set(c[0].in!, [...(byInput.get(c[0].in!) ?? []), c]);
    }
    const lone = [...byInput.values()].filter((l) => l.length < 3).flat();
    const gates: Band[] = [...byInput]
        .filter(([, l]) => l.length >= 3)
        .sort(([a], [b]) => natural(a, b))
        .map(([input, l]) => ({ label: `Gates of ${input}`, clusters: l }));
    if (lone.length) {
        gates.push({ label: 'Clock gates', clusters: lone });
    }

    const skip = all.length ? commonWords(all) : 0;
    const separateGates = single.length > GATES_INLINE_MAX;
    const parts: Part[] = [];
    const inline = separateGates ? [] : gates;

    if (group.length - (separateGates ? single.length : 0) <= SHEET_MAX) {
        const bands = [...infra, ...familyBands(all, skip, 1), ...inline];
        if (bands.length) {
            parts.push({ id: '', title: '', bands });
        }
    } else {
        // a sheet of its own for every large family, the small ones together
        const large = families(all, skip, 1).filter((b) => sizeOf(b.clusters) > SHEET_MAX / 4);
        const small = all.filter((c) => !large.some((b) => b.clusters.includes(c)));
        // a few leftovers do not deserve a sheet
        const leftover = small.length > 0 && sizeOf(small) <= SHEET_MAX / 10;
        if (leftover) {
            infra.push({ label: 'Other clocks', clusters: small });
        }
        if (infra.length) {
            parts.push({
                id: '',
                title: leftover ? 'sources, PLLs, other' : 'sources and PLLs',
                bands: infra,
            });
        }
        const sets = large.map(({ label, clusters: list }) => ({
            // with one family for everything its name says nothing
            id: large.length > 1 ? label : 'clocks',
            title: large.length > 1 ? `${label} clocks` : 'clocks',
            bands: familyBands(list, skip, 2),
        }));
        if (small.length && !leftover) {
            sets.push({ id: 'other', title: 'other clocks', bands: familyBands(small, skip, 1) });
        }
        for (const set of sets) {
            const list = pages(set.bands);
            list.forEach((bands, i) => {
                const many = list.length > 1;
                parts.push({
                    id: set.id + (many ? `_${i + 1}` : ''),
                    title: set.title + (many ? ` ${i + 1}/${list.length}` : ''),
                    bands,
                });
            });
        }
        if (inline.length) {
            parts.push({ id: 'gates', title: 'gates', bands: inline });
        }
    }
    if (separateGates) {
        const list = pages(gates);
        list.forEach((bands, i) => {
            const many = list.length > 1;
            parts.push({
                id: 'gates' + (many ? `_${i + 1}` : ''),
                title: 'gates' + (many ? ` ${i + 1}/${list.length}` : ''),
                bands,
            });
        });
    }
    return parts;
}

export const fileId = (text: string): string =>
    text
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '') || 'sheet';

/** `describe` names an SFR block. */
export function makeSheets(
    nodes: GenNode[],
    describe: (block: number) => { alias: string; title: string },
): GenSheet[] {
    const blocks = new Map<number, GenNode[]>();
    for (const n of nodes) {
        blocks.set(n.block, [...(blocks.get(n.block) ?? []), n]);
    }
    const sheets: GenSheet[] = [];
    const used = new Set<string>();
    for (const [block, group] of [...blocks].sort(([a], [b]) => a - b)) {
        const { alias, title } = describe(block);
        for (const part of blockParts(group)) {
            const id = fileId(alias + (part.id ? '_' + part.id : ''));
            let unique = id;
            for (let i = 2; used.has(unique); i++) {
                unique = `${id}_${i}`;
            }
            used.add(unique);
            sheets.push({
                id: unique,
                title: title + (part.title ? ` \u2014 ${part.title}` : ''),
                bands: part.bands,
            });
        }
    }
    return sheets;
}
