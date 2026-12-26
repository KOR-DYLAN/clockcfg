/*
 * Apply a reference tool per-node JSON and clk_summary lines to a clk_sim session, then read settings
 * back into chip node defaults (chipgen).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
    CLK_SIM_NODE,
    CLK_SIM_NOTSUP,
    CLK_SIM_OK,
    ClkSimSession,
    type ClkSimPllConfig,
} from './clk-sim';
import type { Value } from '../shared/types';

interface PllJson {
    mult?: number;
    indiv?: number;
    outshift?: number;
    fine?: number;
    bypass?: boolean;
    select?: number;
}

interface ClockJson {
    node: string;
    pll?: PllJson;
    enable?: boolean;
    mux?: number;
    div?: number;
    rate?: number;
}

interface RegisterJson {
    offset: string;
    value: string;
}

export interface PerNodeJson {
    version?: number;
    subsystem?: string;
    clocks?: ClockJson[];
    registers?: RegisterJson[];
}

/** `chips/defaults/<chipset>/<preset>/preset.yaml` */
export interface ChipPresetMeta {
    name: string;
    title?: string;
    /** The preset chipgen takes the chip defaults from; else the first one by name. */
    default?: boolean;
    /** Path to clk_summary text, relative to the repo root. */
    summary_log?: string;
    all_plls_on?: boolean;
    all_gates_on?: boolean;
}

export interface GenLike {
    id: string;
    type: string;
    hw?: string;
    freq?: number;
    default?: Value;
    range?: [number, number];
    summary_rate?: number;
}

const hwOf = (n: GenLike): string => n.hw ?? n.id;

function setCompositeEnable(sim: ClkSimSession, node: string, on: boolean): void {
    const id = sim.idOf(node);
    if (id === undefined) {
        throw new Error(`defaults: unknown clock '${node}'`);
    }
    const status = sim.setEnable(id, on)[0];
    if (status !== CLK_SIM_OK && status !== CLK_SIM_NODE && status !== CLK_SIM_NOTSUP) {
        throw new Error(`defaults: set_enable(${node}): ${sim.statusString(status)}`);
    }
}

/** One clock entry; PLL before mux, like the reference tool. */
export function applyClockEntry(sim: ClkSimSession, entry: ClockJson): void {
    const id = sim.idOf(entry.node);
    if (id === undefined) {
        throw new Error(`defaults: unknown clock '${entry.node}'`);
    }
    if (entry.pll) {
        applyPll(sim, id, entry.pll);
    }
    if (entry.mux !== undefined) {
        const status = sim.muxSetValue(id, entry.mux)[0];
        if (status !== CLK_SIM_OK) {
            throw new Error(`defaults: mux_set_value(${entry.node}): ${sim.statusString(status)}`);
        }
    }
    if (entry.rate !== undefined) {
        const status = sim.setRate(id, entry.rate)[0];
        if (status !== CLK_SIM_OK && status !== CLK_SIM_NODE) {
            throw new Error(`defaults: set_rate(${entry.node}): ${sim.statusString(status)}`);
        }
    }
    if (entry.div !== undefined) {
        const status = sim.divSetValue(id, entry.div - 1)[0];
        if (status !== CLK_SIM_OK) {
            throw new Error(`defaults: div_set_value(${entry.node}): ${sim.statusString(status)}`);
        }
    }
    if (entry.enable !== undefined) {
        setCompositeEnable(sim, entry.node, entry.enable);
    }
}

/** Same order as the reference tool: PLL entries first, then the rest. */
export function applyPerNodeConfig(sim: ClkSimSession, data: PerNodeJson): void {
    const clocks = data.clocks ?? [];
    for (const entry of clocks.filter((c) => c.pll)) {
        applyClockEntry(sim, entry);
    }
    for (const entry of clocks.filter((c) => !c.pll)) {
        applyClockEntry(sim, entry);
    }
}

function applyPll(sim: ClkSimSession, id: number, pll: PllJson): void {
    const [status, cfg] = sim.pllGetConfig(id);
    if (status !== CLK_SIM_OK) {
        throw new Error(`defaults: pll_get_config: ${sim.statusString(status)}`);
    }
    const merged: ClkSimPllConfig = { ...cfg };
    if (pll.mult !== undefined) {
        merged.mult = pll.mult;
    }
    if (pll.indiv !== undefined) {
        merged.indiv = pll.indiv;
    }
    if (pll.outshift !== undefined) {
        merged.outshift = pll.outshift;
    }
    if (pll.fine !== undefined) {
        merged.fine = pll.fine;
    }
    if (pll.bypass !== undefined) {
        merged.bypass = pll.bypass ? 1 : 0;
    }
    if (pll.select !== undefined) {
        merged.select = pll.select;
    }
    const set = sim.pllSetConfig(id, merged)[0];
    if (set !== CLK_SIM_OK) {
        throw new Error(`defaults: pll_set_config: ${sim.statusString(set)}`);
    }
}

export interface ClkSummaryEntry {
    name: string;
    /** First enable column is > 0, or prepare column > 0. */
    on: boolean;
    rate: number;
}

/** Parent clock name from Linux clk_summary indentation (one row above, less indent). */
export function parseClkSummaryParents(text: string): Map<string, string> {
    const parents = new Map<string, string>();
    const stack: { name: string; col: number }[] = [];
    for (const line of text.split('\n')) {
        const match = line.match(/^(\s*)([\w-]+)\s+\d+\s+\d+\s+\d+\s+(\d+)\s/);
        if (!match) {
            continue;
        }
        const col = match[1].length;
        const name = match[2];
        if (name === 'auto_parent') {
            continue;
        }
        while (stack.length && stack[stack.length - 1].col >= col) {
            stack.pop();
        }
        if (stack.length) {
            parents.set(name, stack[stack.length - 1].name);
        }
        stack.push({ name, col });
    }
    return parents;
}

/**
 * Mux parent from clk_summary indentation when JSON mux_set_value did not hit the log rate
 * (display tree parent is often correct; the indentation is not the mux input of every clock).
 */
export function reconcileClkSummaryParents(
    sim: ClkSimSession,
    parents: Map<string, string>,
    summary: Map<string, ClkSummaryEntry>,
    muxHw: Set<string>,
    jsonMux: Set<string>,
): void {
    for (const [name, parentName] of parents) {
        if (!muxHw.has(name)) {
            continue;
        }
        const row = summary.get(name);
        if (!row || row.rate <= 0) {
            continue;
        }
        const id = sim.idOf(name);
        const parentId = sim.idOf(parentName);
        if (id === undefined || parentId === undefined) {
            continue;
        }
        const [, possible] = sim.getPossibleParents(id);
        if (possible.length <= 1 || !possible.includes(parentId)) {
            continue;
        }
        const [, hz] = sim.getRate(id);
        if (Math.abs(hz - row.rate) < 2) {
            continue;
        }
        const [, wasParent] = sim.getParent(id);
        const status = sim.setParent(id, parentId)[0];
        if (status !== CLK_SIM_OK) {
            if (!jsonMux.has(name)) {
                throw new Error(`defaults: set_parent(${name}): ${sim.statusString(status)}`);
            }
            continue;
        }
        const [, hzAfter] = sim.getRate(id);
        if (Math.abs(hzAfter - row.rate) >= 2) {
            if (wasParent !== undefined) {
                sim.setParent(id, wasParent);
            }
            if (!jsonMux.has(name)) {
                throw new Error(
                    `defaults: parent ${parentName} for ${name} rate ${hzAfter} vs ${row.rate}`,
                );
            }
            continue;
        }
    }
}

/** Parse Linux `clk_summary` lines (Linux debugfs). */
export function parseClkSummary(text: string): Map<string, ClkSummaryEntry> {
    const out = new Map<string, ClkSummaryEntry>();
    for (const line of text.split('\n')) {
        const match = line.match(/^(\s*)([\w-]+)\s+(\d+)\s+(\d+)\s+\d+\s+(\d+)\s/);
        if (!match) {
            continue;
        }
        const [, , name, enable, prepare, rate] = match;
        out.set(name, {
            name,
            on: Number(enable) > 0 || Number(prepare) > 0,
            rate: Number(rate),
        });
    }
    return out;
}

/**
 * PLL nodes only: set rate and enable from clk_summary when JSON did not configure them.
 * Mux/div/gate are left to per-node JSON.
 */
export function applyClkSummaryPlls(
    sim: ClkSimSession,
    summary: Map<string, ClkSummaryEntry>,
): void {
    for (const [name, row] of summary) {
        const id = sim.idOf(name);
        if (id === undefined) {
            continue;
        }
        const [, info] = sim.getNodeInfo(id);
        if (info.kind !== 2) {
            continue;
        }
        if (row.on && row.rate > 0) {
            const en = sim.setEnable(id, true)[0];
            if (en !== CLK_SIM_OK) {
                throw new Error(`defaults: enable ${name}: ${sim.statusString(en)}`);
            }
            const rate = sim.setRate(id, row.rate)[0];
            if (rate !== CLK_SIM_OK) {
                throw new Error(`defaults: set_rate ${name}: ${sim.statusString(rate)}`);
            }
        }
    }
}

/** Standalone gate nodes: enable from clk_summary (composite clocks use JSON / patchCompositeGateDefaults). */
export function applyClkSummaryGates(
    sim: ClkSimSession,
    summary: Map<string, ClkSummaryEntry>,
    compositeOutputs: Set<string>,
): void {
    for (const [name, row] of summary) {
        if (compositeOutputs.has(name)) {
            continue;
        }
        const id = sim.idOf(name);
        if (id === undefined) {
            continue;
        }
        const [, info] = sim.getNodeInfo(id);
        if (info.kind !== 5) {
            continue;
        }
        const status = sim.setEnable(id, row.on)[0];
        if (status !== CLK_SIM_OK) {
            throw new Error(`defaults: gate ${name}: ${sim.statusString(status)}`);
        }
    }
}

export function loadPerNodeJson(file: string): PerNodeJson {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as PerNodeJson;
}

export function chipsetDefaultsDir(root: string, chipset: string): string {
    return path.join(root, 'chips/defaults', chipset);
}

export function presetPath(root: string, chipset: string, preset: string): string {
    return path.join(chipsetDefaultsDir(root, chipset), preset);
}

/** Preset ids are subdirectory names that contain `preset.yaml` or `preset.json`. */
export function listChipPresets(root: string, chipset: string): string[] {
    const base = chipsetDefaultsDir(root, chipset);
    if (!fs.existsSync(base)) {
        return [];
    }
    return fs
        .readdirSync(base, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .filter((name) => {
            const dir = path.join(base, name);
            return (
                fs.existsSync(path.join(dir, 'preset.yaml')) ||
                fs.existsSync(path.join(dir, 'preset.json'))
            );
        })
        .sort();
}

export function defaultPreset(root: string, chipset: string): string | undefined {
    const presets = listChipPresets(root, chipset);
    return presets.find((p) => loadPresetMeta(presetPath(root, chipset, p))?.default) ?? presets[0];
}

export function loadPresetMeta(presetDir: string): ChipPresetMeta | undefined {
    const yamlFile = path.join(presetDir, 'preset.yaml');
    if (fs.existsSync(yamlFile)) {
        return parseYaml(fs.readFileSync(yamlFile, 'utf8')) as ChipPresetMeta;
    }
    const jsonFile = path.join(presetDir, 'preset.json');
    if (fs.existsSync(jsonFile)) {
        return JSON.parse(fs.readFileSync(jsonFile, 'utf8')) as ChipPresetMeta;
    }
    return undefined;
}

/** Merge subsystem `*.json` files in a preset directory (sorted by file name). */
export function loadPresetPerNode(presetDir: string): PerNodeJson {
    const clocks: ClockJson[] = [];
    const registers: RegisterJson[] = [];
    const files = fs
        .readdirSync(presetDir)
        .filter((f) => f.endsWith('.json'))
        .sort();
    for (const file of files) {
        const part = loadPerNodeJson(path.join(presetDir, file));
        if (part.clocks?.length) {
            clocks.push(...part.clocks);
        }
        if (part.registers?.length) {
            registers.push(...part.registers);
        }
    }
    return {
        version: 1,
        clocks,
        ...(registers.length ? { registers } : {}),
    };
}

/**
 * Read settings from the session back into node `default` fields. The power-on value of a divider
 * can be below the range it accepts; its default is then the lowest value of the range.
 */
export function patchDefaultsFromSim(sim: ClkSimSession, nodes: GenLike[]): void {
    const composite = new Set(nodes.filter((n) => n.type === 'gate' && !n.hw).map((n) => n.id));

    for (const n of nodes) {
        const hw = hwOf(n);
        const id = sim.idOf(hw);
        if (id === undefined) {
            continue;
        }
        if (n.type === 'source' && n.id === hw && n.freq !== undefined) {
            const [, hz] = sim.getRate(id);
            n.freq = hz;
            n.default = hz;
        } else if (n.type === 'mux' && n.hw) {
            const [, parent] = sim.getSource(id);
            const parentName = parent !== undefined ? sim.getNodeInfo(parent)[1].name : undefined;
            if (parentName) {
                n.default = parentName;
            }
        } else if (n.type === 'divider' && n.hw) {
            const [, div] = sim.divGetValue(id);
            n.default = Math.max(div + 1, n.range?.[0] ?? 1);
        } else if (n.type === 'gate' && composite.has(n.id)) {
            const [, on] = sim.getEnable(id);
            n.default = on;
        } else if (n.type === 'pll') {
            const [, on] = sim.getEnable(id);
            const [, hz] = sim.getRate(id);
            n.default = on ? hz : 0;
        } else if (n.type === 'mux' && !n.hw) {
            const [, parent] = sim.getSource(id);
            const parentName = parent !== undefined ? sim.getNodeInfo(parent)[1].name : undefined;
            if (parentName) {
                n.default = parentName;
            }
        } else if (n.type === 'divider' && !n.hw) {
            const [, div] = sim.divGetValue(id);
            n.default = Math.max(div + 1, n.range?.[0] ?? 1);
        } else if (n.type === 'gate' && !composite.has(n.id)) {
            const [, on] = sim.getEnable(id);
            n.default = on;
        }
    }
}

export function applyChipPresetDefaults(
    sim: ClkSimSession,
    nodes: GenLike[],
    root: string,
    chipset: string,
    preset: string,
): void {
    const dir = presetPath(root, chipset, preset);
    if (!fs.existsSync(dir)) {
        return;
    }
    const meta = loadPresetMeta(dir) ?? { name: preset };
    sim.reset();
    const perNode = loadPresetPerNode(dir);
    if (!(perNode.clocks?.length || perNode.registers?.length)) {
        return;
    }
    applyPerNodeConfig(sim, perNode);
    let summary: Map<string, ClkSummaryEntry> | undefined;
    if (meta.summary_log) {
        const logFile = path.join(root, meta.summary_log);
        if (!fs.existsSync(logFile)) {
            throw new Error(`preset '${preset}': ${meta.summary_log} is missing`);
        }
        const text = fs.readFileSync(logFile, 'utf8');
        summary = parseClkSummary(text);
        applyClkSummaryPlls(sim, summary);
        const muxHw = new Set(nodes.filter((n) => n.type === 'mux').map((n) => hwOf(n)));
        const jsonMux = new Set(
            (perNode.clocks ?? []).filter((c) => c.mux !== undefined).map((c) => c.node),
        );
        reconcileClkSummaryParents(sim, parseClkSummaryParents(text), summary, muxHw, jsonMux);
        const composite = new Set(nodes.flatMap((n) => (n.hw && n.hw !== n.id ? [n.hw] : [])));
        applyClkSummaryGates(sim, summary, composite);
        if (meta.all_plls_on !== false) {
            enableAllPllsInSim(sim, nodes, summary);
        }
        if (meta.all_gates_on !== false) {
            enableAllGatesInSim(sim, nodes);
        }
    }
    patchDefaultsFromSim(sim, nodes);
    if (summary) {
        patchClkSummaryPllRates(summary, nodes);
    }
    if (meta.all_plls_on !== false && meta.all_gates_on !== false) {
        patchDefaultsAllPllsAndGatesOn(nodes, summary);
    }
}

/** Turn on every PLL at the clk_summary rate when present (also those that are off in the log). */
export function enableAllPllsInSim(
    sim: ClkSimSession,
    nodes: GenLike[],
    summary: Map<string, ClkSummaryEntry>,
): void {
    for (const n of nodes) {
        if (n.type !== 'pll') {
            continue;
        }
        const row = summary.get(n.id);
        const target = row && row.rate > 0 ? row.rate : undefined;
        const id = sim.idOf(n.id);
        if (id === undefined) {
            continue;
        }
        if (target === undefined) {
            const [, hz] = sim.getRate(id);
            if (hz <= 0) {
                continue;
            }
            sim.setEnable(id, true);
            continue;
        }
        const en = sim.setEnable(id, true)[0];
        if (en !== CLK_SIM_OK && en !== CLK_SIM_NODE && en !== CLK_SIM_NOTSUP) {
            continue;
        }
        sim.setRate(id, target);
    }
}

/** Every gate on (clk_summary omits many composite gate enables). */
export function enableAllGatesInSim(sim: ClkSimSession, nodes: GenLike[]): void {
    for (const n of nodes) {
        if (n.type !== 'gate') {
            continue;
        }
        const id = sim.idOf(hwOf(n));
        if (id === undefined) {
            continue;
        }
        sim.setEnable(id, true);
    }
}

/** Linux clk_summary lists a rate even when enable/prepare are 0. */
export function patchClkSummaryPllRates(
    summary: Map<string, ClkSummaryEntry>,
    nodes: GenLike[],
): void {
    for (const n of nodes) {
        if (n.type !== 'pll') {
            continue;
        }
        const row = summary.get(n.id);
        if (row && row.rate > 0) {
            n.summary_rate = row.rate;
        }
    }
}

/** YAML defaults: all gates on; PLLs at clk_summary rate (Hz > 0 means on in the UI). */
export function patchDefaultsAllPllsAndGatesOn(
    nodes: GenLike[],
    summary: Map<string, ClkSummaryEntry> | undefined,
): void {
    for (const n of nodes) {
        if (n.type === 'gate') {
            n.default = true;
        } else if (n.type === 'pll') {
            const row = summary?.get(n.id);
            if (row && row.rate > 0) {
                n.default = row.rate;
            } else if (n.summary_rate && (n.default === 0 || n.default === undefined)) {
                n.default = n.summary_rate;
            }
        }
    }
}
