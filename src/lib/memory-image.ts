/*
 * Settings <-> contents of the clock registers in memory: the image of a configuration, and the
 * configuration that belongs to a memory dump.
 */
import { stateChanges } from '../shared/state-diff';
import type { Chip, MemoryExport, MemoryImport, MemoryMap, State, Word } from '../shared/types';
import { CLK_SIM_OK } from './clk-sim';
import { normalizeState } from './clock-model';
import { applyState } from './driver-apply';
import { readSettings } from './driver-read';
import { type DriverSession, hwOf } from './driver-session';
import { BadRequest } from './solver';

/** Clocks that are named in a note before it says "and more". */
const NAMED = 5;

const listed = (names: string[]): string =>
    names.slice(0, NAMED).join(', ') +
    (names.length > NAMED ? ` and ${names.length - NAMED} more` : '');

/** What an image of the registers cannot hold; empty if it holds everything. */
function indexedNote(session: DriverSession, words: { block: string; offset: number }[]): string[] {
    const indexed = session.indexedRegisters();
    const found = words
        .filter(({ block, offset }) => indexed.has(`${block}+${offset}`))
        .map(({ block, offset }) => `${block} + 0x${offset.toString(16)}`);
    return found.length
        ? [
              `Not complete: ${listed([...new Set(found)])} show one clock at a time, so a dump ` +
                  'does not hold the settings of the others.',
          ]
        : [];
}

/** The registers of a configuration. */
export function exportMemory(chip: Chip, session: DriverSession, state: unknown): MemoryExport {
    const effective = normalizeState(chip, state).state;
    const map = session.memoryMap();
    return session.exclusive(() => {
        const clocks = session.clockRegisters();
        const all = map.blocks.flatMap(({ name }, block) =>
            [...clocks[block]].map((offset) => ({ block: name, offset })),
        );
        const incomplete = indexedNote(session, all);
        const problems: { id: string; msg: string }[] = [];
        applyState(chip, session, effective, problems);
        const registers = map.blocks.map(({ size }, block) => {
            const words: Word[] = [];
            for (let offset = 0; offset < size; offset += 4) {
                const value = session.readRegister(block, offset);
                if (value !== 0 || clocks[block].has(offset)) {
                    words.push([offset, value]);
                }
            }
            return words;
        });
        const wrong = [...new Set(problems.map((p) => p.id))];
        const notes = wrong.length
            ? [`Not set as shown, because the settings have errors: ${listed(wrong)}.`]
            : [];
        notes.push(...incomplete);
        // their rate is known from elsewhere, but not the ratio
        const unknown = chip.nodes
            .filter((n) => n.type === 'pll' && Number(effective[n.id]) > 0)
            .filter((n) => !wrong.includes(n.id) && !(session.getRate(hwOf(n))[1] > 0))
            .map((n) => n.id);
        if (unknown.length) {
            notes.push(
                `The register values of these PLLs are not known, 0 is exported: ${listed(unknown)}.`,
            );
        }
        return { map, registers, notes };
    });
}

/** Index of the block an address belongs to. */
function blockOf(map: MemoryMap, path: number, address: number): number {
    return map.blocks.findIndex(
        ({ bases, size }) => address >= bases[path] && address < bases[path] + size,
    );
}

/** The address map most of the addresses belong to. */
function guessPath(map: MemoryMap, words: Word[]): number {
    const hits = map.paths.map(
        (_, path) => words.filter(([address]) => blockOf(map, path, address) >= 0).length,
    );
    return hits.indexOf(Math.max(...hits));
}

/** Rates of all clocks as the registers are now, 0 for the ones that are switched off. */
function rates(chip: Chip, session: DriverSession): Map<string, number> {
    const selectors = new Set(chip.nodes.filter((n) => n.type === 'mux').map((n) => n.id));
    // a clock that is only a selector has no switch and always reads as off
    const switched = chip.nodes.filter((n) => n.type === 'gate' && !selectors.has(n.in!));
    const off = switched.map(hwOf).filter((hw) => {
        const [status, on] = session.getEnable(hw);
        return status === CLK_SIM_OK && !on;
    });
    const all = new Map(chip.nodes.map((n) => [hwOf(n), session.getRate(hwOf(n))[1]]));
    off.forEach((hw) => all.set(hw, 0));
    return all;
}

/**
 * The configuration after `words` were written on top of `state`. Registers that are not in
 * `words` keep their settings; the last word wins if an address comes more than once.
 */
export function importMemory(
    chip: Chip,
    session: DriverSession,
    state: unknown,
    words: Word[],
    chosenPath?: number,
): MemoryImport {
    const effective = normalizeState(chip, state).state;
    const map = session.memoryMap();
    const path = chosenPath ?? guessPath(map, words);
    if (!map.paths[path]) {
        throw new BadRequest('unknown address map: ' + path);
    }

    const written = new Map<string, [block: number, offset: number, value: number]>();
    let ignored = 0;
    for (const [address, value] of words) {
        const block = blockOf(map, path, address);
        if (block < 0) {
            ignored++;
            continue;
        }
        const offset = address - map.blocks[block].bases[path];
        written.set(`${block}+${offset}`, [block, offset, value]);
    }
    const used = map.blocks
        .map(({ name, size }, block) => ({
            block: name,
            words: [...written.values()].filter(([b]) => b === block).length,
            size,
        }))
        .filter((b) => b.words);
    const result = { path, used, ignored, state: effective, changes: [], notes: [] };
    if (!written.size) {
        return { ...result, ok: false, error: 'none of the addresses is a clock register' };
    }

    return session.exclusive(() => {
        const indexed = session.indexedRegisters();
        const nameOf = (block: number): string => map.blocks[block].name;
        const loaded = [...written.values()];
        const incomplete = indexedNote(
            session,
            loaded.map(([block, offset]) => ({ block: nameOf(block), offset })),
        );
        applyState(chip, session, effective, []);
        const before = readSettings(chip, session, effective);
        applyState(chip, session, effective, []);
        for (const [block, offset, value] of loaded) {
            // one that has the value already may do something when it is written, such as clear
            const same = session.readRegister(block, offset) === value;
            if (!same && !indexed.has(`${nameOf(block)}+${offset}`)) {
                session.writeRegister(block, offset, value);
            }
        }
        const refused = loaded
            .filter(([block, offset]) => !indexed.has(`${nameOf(block)}+${offset}`))
            .filter(([block, offset, value]) => session.readRegister(block, offset) !== value)
            .map(([block, offset]) => `${nameOf(block)} + 0x${offset.toString(16)}`);
        if (refused.length) {
            incomplete.push(`These registers did not take the loaded value: ${listed(refused)}.`);
        }
        const wanted = rates(chip, session);
        const after = readSettings(chip, session, effective);

        // only what the words changed: `state` may hold settings the registers do not
        const next: State = { ...effective };
        for (const { id } of stateChanges(before, after)) {
            next[id] = after[id];
        }
        applyState(chip, session, next, []);
        const now = rates(chip, session);
        const different = [...wanted].filter(([id, hz]) => Math.abs(hz - now.get(id)!) > 1);
        const notes = different.length
            ? [
                  'These clocks run at another rate than with the loaded registers, which hold ' +
                      `something that cannot be set here: ${listed(different.map(([id]) => id))}.`,
              ]
            : [];
        notes.unshift(...incomplete);
        return { ...result, ok: true, state: next, changes: stateChanges(effective, next), notes };
    });
}
