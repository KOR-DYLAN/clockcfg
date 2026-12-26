/*
 * Loads a chip description that is split over several files:
 *   chips/<name>/chip.yaml     chip, title, driver, flash, summary, sheets[{id,title,file}]
 *   chips/<name>/<file>.yaml   one sheet (subsystem): nodes, registers, plls, groups
 *   chips/<name>/layout.xml    default node positions
 * The files are merged into one document. Errors name the file that has the problem.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseDocument } from 'yaml';
import type { Chip, ClockNode, NodeGroup, Pll, Register } from '../shared/types';
import { parseLayout } from './layout-xml';

export class ChipNotFound extends Error {}

/** Windows takes these for devices, with any ending: such a file cannot be saved there. */
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

export const validName = (s: unknown): s is string =>
    typeof s === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(s) && !DEVICE_NAME.test(s);

const NODE_TYPES = new Set([
    'source',
    'mux',
    'divider',
    'multiplier',
    'out',
    'mulcond',
    'gate',
    'pll',
]);

/* The documents are untrusted data until they have been checked. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** Node id -> the sheet file that defines it. */
type NodeFiles = Map<string, string>;

const isObject = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === 'object' && !Array.isArray(v);

const isString = (v: unknown): v is string => typeof v === 'string';

function fail(where: string, msg: string): never {
    throw new Error(`${where}: ${msg}`);
}

function isFile(file: string): boolean {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

/** Syntax errors, duplicate keys and unknown tags are rejected, with line and column. */
function readYaml(file: string, where: string): Json {
    try {
        const document = parseDocument(fs.readFileSync(file, 'utf8'));
        const problem = document.errors[0] ?? document.warnings[0];
        if (problem) {
            throw problem;
        }
        return document.toJS();
    } catch (e) {
        return fail(where, (e as Error).message);
    }
}

function onlyKeys(object: object, allowed: string[], where: string): void {
    for (const key of Object.keys(object)) {
        if (!allowed.includes(key)) {
            fail(where, `unknown key '${key}'`);
        }
    }
}

function need(object: unknown, key: string, where: string): Json {
    if (!isObject(object) || object[key] === undefined) {
        fail(where, `missing '${key}'`);
    }
    return object[key];
}

const isSheetFile = (f: string): boolean =>
    /^[A-Za-z0-9_.-]+\.yaml$/.test(f) && f !== 'chip.yaml' && !f.includes('..');

/* ---- checks across all files ---------------------------------------------------------------- */

function validateNodes(chip: Chip, nodeFiles: NodeFiles, name: string): void {
    const exists = (id: unknown): boolean => nodeFiles.has(id as string);

    for (const n of chip.nodes) {
        const where = `${name}/${nodeFiles.get(n.id)}`;
        const context = `node '${n.id}': `;

        if (!NODE_TYPES.has(n.type)) {
            fail(where, context + 'unknown or missing type');
        }
        if (n.port !== undefined && typeof n.port !== 'boolean') {
            fail(where, context + "'port' must be true or false");
        }
        if (n.hw !== undefined && !isString(n.hw)) {
            fail(where, context + "'hw' must be a string");
        }
        if (n.type === 'mux') {
            if (!Array.isArray(n.inputs) || !n.inputs.length) {
                fail(where, context + "mux needs a non-empty 'inputs'");
            }
            for (const input of n.inputs) {
                if (!exists(input)) {
                    fail(where, context + 'unknown input ' + JSON.stringify(input));
                }
            }
            if (n.default !== undefined && !n.inputs.includes(n.default as string)) {
                fail(where, context + 'default is not one of the inputs');
            }
        } else if (n.type !== 'source' && !exists(n.in)) {
            fail(where, context + "unknown or missing input 'in'");
        }
        if (n.type === 'mulcond' && !exists(n.factor_from)) {
            fail(where, context + "unknown or missing 'factor_from'");
        }
    }
}

function validateMeta(chip: Chip, nodeFiles: NodeFiles, name: string): void {
    const where = `${name}/chip.yaml`;
    const flash: Json = chip.flash;

    if (
        flash !== undefined &&
        !(isObject(flash) && nodeFiles.has(flash.node as string) && flash.step !== undefined)
    ) {
        fail(where, "'flash' needs an existing 'node' and a 'step'");
    }
    if (chip.summary !== undefined) {
        if (!Array.isArray(chip.summary)) {
            fail(where, "'summary' must be an array");
        }
        for (const id of chip.summary) {
            if (!nodeFiles.has(id)) {
                fail(where, 'summary: unknown node ' + JSON.stringify(id));
            }
        }
    }
}

function validateRegisters(registers: Json[], nodeFiles: NodeFiles, where: string): void {
    for (const register of registers) {
        if (!isObject(register) || !isString(register.id)) {
            fail(where, "register without a string 'id'");
        }
        const context = `register '${register.id}': `;
        if (register.address !== undefined && !isString(register.address)) {
            fail(where, context + "'address' must be a quoted string");
        }
        if (!Array.isArray(register.fields)) {
            fail(where, context + "missing 'fields'");
        }

        for (const field of register.fields as Json[]) {
            const fieldContext = `${context}field '${field.name ?? '?'}': `;
            if (!isString(field.node) || !nodeFiles.has(field.node)) {
                fail(where, fieldContext + 'unknown node');
            }
            const bits = field.bits;
            if (!Array.isArray(bits) || bits.length !== 2 || !bits.every(Number.isInteger)) {
                fail(where, fieldContext + "'bits' must be [high, low]");
            }
            const [hi, lo] = bits as [number, number];
            if (lo < 0 || hi < lo || hi > 31) {
                fail(where, fieldContext + 'bad bit range');
            }
            if (field.map === undefined) {
                continue;
            }
            if (!Array.isArray(field.map)) {
                fail(where, fieldContext + "'map' must be an array");
            }
            for (const m of field.map as Json[]) {
                if (!isObject(m) || m.match === undefined || m.value === undefined) {
                    fail(where, fieldContext + "map entries need 'match' and 'value'");
                }
                if (!isString(m.match)) {
                    fail(where, fieldContext + "'match' must be a quoted string");
                }
                if (m.match.length !== hi - lo + 1) {
                    fail(
                        where,
                        `${fieldContext}pattern '${m.match}' does not match the field width`,
                    );
                }
                if (!/^[01xX]*$/.test(m.match)) {
                    fail(where, `${fieldContext}pattern '${m.match}' may only contain 0, 1 and x`);
                }
            }
        }
    }
}

/** PLL groups tell the driver API which nodes form one PLL (set_pll/get_pll take all at once). */
function validatePlls(
    chip: Chip,
    plls: Json[],
    nodeFiles: NodeFiles,
    seen: Set<string>,
    where: string,
): void {
    const types = new Map(chip.nodes.map((n) => [n.id, n.type]));
    const needType = (id: unknown, type: string, context: string): void => {
        if (!nodeFiles.has(id as string)) {
            fail(where, context + 'unknown node ' + JSON.stringify(id));
        }
        if (types.get(id as string) !== type) {
            fail(where, `${context}node '${id}' must be a ${type}`);
        }
    };

    for (const pll of plls) {
        if (!isObject(pll) || !isString(pll.id)) {
            fail(where, "pll without a string 'id'");
        }
        onlyKeys(pll, ['id', 'label', 'm', 'n', 'outputs'], where);

        const context = `pll '${pll.id}': `;
        if (nodeFiles.has(pll.id)) {
            fail(where, context + 'the id is also a node id');
        }
        if (seen.has(pll.id)) {
            fail(where, context + 'duplicate pll id');
        }
        seen.add(pll.id);

        for (const key of ['m', 'n', 'outputs']) {
            if (pll[key] === undefined) {
                fail(where, `${context}missing '${key}'`);
            }
        }
        needType(pll.m, 'divider', context + "'m': ");
        needType(pll.n, 'multiplier', context + "'n': ");

        const outputs = pll.outputs;
        if (!Array.isArray(outputs) || !outputs.length || outputs.length > 8) {
            fail(where, context + "'outputs' must list 1 to 8 dividers");
        }
        for (const output of outputs) {
            needType(output, 'divider', context + 'output: ');
        }
    }
}

/** Frames drawn around nodes of the sheet the group is written in. */
function validateGroups(
    groups: Json[],
    nodeFiles: NodeFiles,
    file: string,
    seen: Set<string>,
    where: string,
): void {
    for (const group of groups) {
        if (!isObject(group) || !isString(group.id)) {
            fail(where, "group without a string 'id'");
        }
        onlyKeys(group, ['id', 'label', 'nodes'], where);
        const context = `group '${group.id}': `;
        if (seen.has(group.id)) {
            fail(where, context + 'duplicate group id');
        }
        seen.add(group.id);
        if (group.label !== undefined && !isString(group.label)) {
            fail(where, context + "'label' must be a string");
        }
        if (!Array.isArray(group.nodes) || !group.nodes.length) {
            fail(where, context + "'nodes' must be a non-empty array");
        }
        for (const id of group.nodes) {
            if (!nodeFiles.has(id as string)) {
                fail(where, context + 'unknown node ' + JSON.stringify(id));
            }
            if (nodeFiles.get(id as string) !== file) {
                fail(where, `${context}node '${id}' is on another sheet`);
            }
        }
    }
}

/* ---- loading -------------------------------------------------------------------------------- */

/** Reads and checks chip.yaml; the returned chip has no nodes yet. */
function readMeta(dir: string, name: string): { chip: Chip; sheets: Json[] } {
    const where = name + '/chip.yaml';
    const meta = readYaml(path.join(dir, 'chip.yaml'), where);
    if (!isObject(meta)) {
        fail(where, 'must be an object');
    }
    onlyKeys(
        meta,
        [
            'chip',
            'title',
            'driver',
            'flash',
            'summary',
            'sheets',
            'state_version',
            'defaults_preset',
        ],
        where,
    );

    if (!isString(need(meta, 'chip', where))) {
        fail(where, "'chip' must be a string");
    }
    const sheets = need(meta, 'sheets', where);
    if (!Array.isArray(sheets) || !sheets.length) {
        fail(where, "'sheets' must be a non-empty array");
    }

    const chip = { chip: meta.chip } as Json;
    if (meta.state_version !== undefined) {
        if (typeof meta.state_version !== 'number' || !Number.isInteger(meta.state_version)) {
            fail(where, "'state_version' must be an integer");
        }
        chip.state_version = meta.state_version;
    }
    for (const key of ['title', 'driver', 'flash', 'summary', 'defaults_preset']) {
        if (meta[key] !== undefined) {
            chip[key] = meta[key];
        }
    }
    Object.assign(chip, {
        sheets: [],
        nodes: [],
        registers: [],
        plls: [],
        groups: [],
        layout: {},
    });

    if (chip.driver !== undefined && !validName(chip.driver)) {
        fail(where, "'driver' must be a name made of letters, digits, _ and -");
    }
    return { chip, sheets };
}

function readLayout(dir: string, name: string, chip: Chip, nodeFiles: NodeFiles): void {
    const where = name + '/layout.xml';
    const file = path.join(dir, 'layout.xml');
    if (!isFile(file)) {
        fail(where, 'file not found');
    }
    try {
        chip.layout = parseLayout(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        fail(where, (e as Error).message);
    }
    for (const id of Object.keys(chip.layout)) {
        if (!nodeFiles.has(id)) {
            fail(where, `'${id}' is not a node of this chip`);
        }
    }
    for (const id of nodeFiles.keys()) {
        if (!Object.hasOwn(chip.layout, id)) {
            fail(where, `no position for node '${id}'`);
        }
    }
}

export function loadChip(root: string, name: string): Chip {
    if (!validName(name)) {
        throw new ChipNotFound('unknown chip');
    }
    const dir = path.join(root, name);
    if (!isFile(path.join(dir, 'chip.yaml'))) {
        throw new ChipNotFound('unknown chip: ' + name);
    }

    const metaWhere = name + '/chip.yaml';
    const { chip, sheets } = readMeta(dir, name);

    const nodeFiles: NodeFiles = new Map();
    const sheetIds = new Set<string>();
    const files = new Set<string>();
    const registerIds = new Set<string>();
    const registerLists: [string, Register[]][] = [];
    const pllLists: [string, Pll[]][] = [];
    const groupLists: [string, string, Json[]][] = [];

    for (const sheet of sheets) {
        if (!isObject(sheet)) {
            fail(metaWhere, 'each sheet must be an object');
        }
        onlyKeys(sheet, ['id', 'title', 'file'], metaWhere);
        for (const key of ['id', 'title', 'file']) {
            if (!isString(need(sheet, key, metaWhere))) {
                fail(metaWhere, `sheet '${key}' must be a string`);
            }
        }

        const { id, title, file } = sheet as { id: string; title: string; file: string };
        const where = `${name}/${file}`;
        if (sheetIds.has(id)) {
            fail(metaWhere, `duplicate sheet id '${id}'`);
        }
        sheetIds.add(id);
        if (!isSheetFile(file)) {
            fail(metaWhere, `bad sheet file name '${file}'`);
        }
        if (files.has(file)) {
            fail(metaWhere, `file '${file}' is used by two sheets`);
        }
        files.add(file);
        if (!isFile(path.join(dir, file))) {
            fail(metaWhere, `sheet '${id}': file '${file}' not found`);
        }
        chip.sheets.push({ id, title });

        const doc = readYaml(path.join(dir, file), where);
        if (!isObject(doc)) {
            fail(where, 'must be an object');
        }
        onlyKeys(doc, ['nodes', 'registers', 'plls', 'groups'], where);

        const nodes = need(doc, 'nodes', where);
        if (!Array.isArray(nodes)) {
            fail(where, "'nodes' must be an array");
        }
        for (const node of nodes as Json[]) {
            if (!isObject(node) || !isString(node.id)) {
                fail(where, "node without a string 'id'");
            }
            if (node.sheet !== undefined) {
                fail(where, `node '${node.id}': remove 'sheet'; it is the file's sheet '${id}'`);
            }
            if (nodeFiles.has(node.id)) {
                const other = nodeFiles.get(node.id);
                fail(where, `duplicate node id '${node.id}' (also in ${other})`);
            }
            nodeFiles.set(node.id, file);
            chip.nodes.push({ ...node, sheet: id } as unknown as ClockNode);
        }

        if (doc.registers !== undefined) {
            if (!Array.isArray(doc.registers)) {
                fail(where, "'registers' must be an array");
            }
            for (const register of doc.registers as Json[]) {
                if (isObject(register) && isString(register.id)) {
                    if (registerIds.has(register.id)) {
                        fail(where, `duplicate register id '${register.id}'`);
                    }
                    registerIds.add(register.id);
                }
                chip.registers.push(register as Register);
            }
            registerLists.push([where, doc.registers as Register[]]);
        }

        if (doc.plls !== undefined) {
            if (!Array.isArray(doc.plls)) {
                fail(where, "'plls' must be an array");
            }
            chip.plls.push(...(doc.plls as Pll[]));
            pllLists.push([where, doc.plls as Pll[]]);
        }

        if (doc.groups !== undefined) {
            if (!Array.isArray(doc.groups)) {
                fail(where, "'groups' must be an array");
            }
            chip.groups.push(...(doc.groups as NodeGroup[]));
            groupLists.push([where, file, doc.groups as Json[]]);
        }
    }

    // Registers may refer to nodes of any sheet, so they are checked once all files are read.
    for (const [where, registers] of registerLists) {
        validateRegisters(registers, nodeFiles, where);
    }
    validateNodes(chip, nodeFiles, name);
    validateMeta(chip, nodeFiles, name);

    const pllIds = new Set<string>();
    for (const [where, plls] of pllLists) {
        validatePlls(chip, plls, nodeFiles, pllIds, where);
    }
    const groupIds = new Set<string>();
    for (const [where, file, groups] of groupLists) {
        validateGroups(groups, nodeFiles, file, groupIds, where);
    }
    readLayout(dir, name, chip, nodeFiles);
    return chip;
}

export function listChips(root: string): string[] {
    let entries: fs.Dirent[] = [];
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
        return [];
    }
    return entries
        .filter((e) => e.isDirectory() && validName(e.name))
        .filter((e) => isFile(path.join(root, e.name, 'chip.yaml')))
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
}

/** Cache around loadChip(): a chip is read again when any of its files changes. */
export class ChipStore {
    private readonly cache = new Map<string, { stamp: string; chip: Chip }>();

    constructor(private readonly root: string) {}

    list(): string[] {
        return listChips(this.root);
    }

    get(name: string): Chip {
        if (!validName(name)) {
            throw new ChipNotFound('unknown chip');
        }
        const stamp = this.stampOf(path.join(this.root, name));
        if (!stamp) {
            throw new ChipNotFound('unknown chip: ' + name);
        }

        const hit = this.cache.get(name);
        if (hit && hit.stamp === stamp) {
            return hit.chip;
        }
        const chip = loadChip(this.root, name);
        this.cache.set(name, { stamp, chip });
        return chip;
    }

    /** Names, times and sizes of the description files; empty if there is no such directory. */
    private stampOf(dir: string): string {
        let stamp = '';
        try {
            const files = fs.readdirSync(dir).filter((f) => /\.(yaml|xml)$/.test(f));
            for (const file of files.sort()) {
                const stat = fs.statSync(path.join(dir, file), { bigint: true });
                stamp += `${file}:${stat.mtimeNs}:${stat.size};`;
            }
        } catch {
            // no directory: the caller reports it
        }
        return stamp;
    }
}
