/*
 * The register writes that set the clock of one node: what the chipset library lists for the
 * clock and everything it runs from, completed with what a script for a real board needs: waits,
 * and masks for registers that several clocks share.
 */
import type {
    Chip,
    ClockNode,
    RegisterSequence,
    RegisterStep,
    State,
    Value,
} from '../shared/types';
import { paramKey } from '../shared/pll-params';
import { compare } from '../shared/compare';
import { orderChanges } from './change-order';
import { CLK_SIM_OK } from './clk-sim';
import { normalizeState } from './clock-model';
import { evaluateWithDriver } from './driver';
import { applyState } from './driver-apply';
import { type DriverSession, hwOf, PROBE_RATE, type RegWrite } from './driver-session';
import { BadRequest } from './solver';

/** Wait after a write if the library does not tell the time. */
const DEFAULT_SETTLE_US = 1000;

/** Highest divider bit that is tried when looking for the bits of a divider. */
const DIVIDER_BITS = 16;

/**
 * The bits of `clock` in a register it shares with `other`: change the setting and see what
 * becomes different in the register. Leaves the setting changed.
 */
function ownBits(
    session: DriverSession,
    clock: string,
    other: string,
    { address, block, offset }: RegWrite,
    path: number,
): number {
    const index = session.memoryMap().blocks.findIndex((b) => b.name === block);
    const read = (): number | undefined =>
        session.registerWrites(other, path)[1].find((w) => w.address === address)?.value;

    // an input that is not running cannot be selected
    const inputs = session.inputs(clock);
    for (const input of inputs) {
        if (!(session.getRate(input)[1] > 0)) {
            session.setRate(input, PROBE_RATE);
        }
        session.setEnable(input, true);
    }
    let mask = 0;
    let before = read();
    let held = session.readRegister(index, offset);
    const compare = (): void => {
        const now = read();
        if (before !== undefined && now !== undefined) {
            mask |= before ^ now;
        }
        before = now;
        // what the library lists for the other clock can hide it: "how to turn it on"
        const holds = session.readRegister(index, offset);
        mask |= held ^ holds;
        held = holds;
    };
    for (const input of inputs) {
        if (session.setParent(clock, input) === CLK_SIM_OK) {
            compare();
        }
    }
    const [gate, on] = session.getEnable(clock);
    if (gate === CLK_SIM_OK) {
        session.setEnable(clock, !on);
        compare();
        session.setEnable(clock, on);
        compare();
    }
    for (let bit = 0; bit < DIVIDER_BITS; bit++) {
        // a library may refuse some values; some dividers only take powers of two
        for (const divisor of [2 ** bit, 2 ** bit + 1]) {
            if (session.setDiv(clock, divisor) === CLK_SIM_OK) {
                compare();
            }
        }
    }
    return mask >>> 0;
}

/** Other clocks that run from `pll` with these settings. */
function usersOf(chip: Chip, state: State, pll: string, except: Set<string>): string[] {
    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    const users = new Set<string>();
    for (const n of chip.nodes) {
        const seen = new Set<string>();
        let at: string | undefined = n.id;
        while (at !== undefined && at !== pll && !seen.has(at)) {
            seen.add(at);
            const node = byId.get(at);
            at = node?.type === 'mux' ? (state[at] as string) : node?.in;
        }
        if (at === pll && n.id !== pll && !except.has(hwOf(n))) {
            users.add(hwOf(n));
        }
    }
    return [...users];
}

/** The sequence of one clock. */
export type ClockSequence = RegisterSequence & { clock: string; rate: number };

export function registerSequence(
    chip: Chip,
    session: DriverSession,
    state: unknown,
    node: string,
    path = 0,
): ClockSequence {
    const target = chip.nodes.find((n) => n.id === node);
    if (!target) {
        throw new BadRequest('unknown node: ' + node);
    }
    const paths = session.mmioPaths();
    if (!paths[path]) {
        throw new BadRequest('unknown address map: ' + path);
    }
    const clock = hwOf(target);
    const failed = (error: string): ClockSequence => ({
        ok: false,
        clock,
        rate: 0,
        paths,
        steps: [],
        notes: [],
        error,
    });
    if (target.type === 'source') {
        return failed('a clock source has no registers');
    }
    if (!session.has(clock)) {
        return failed(`the simulator has no node '${clock}'`);
    }

    const effective = normalizeState(chip, state).state;
    return session.exclusive(() => {
        const shared = session.sharedRegisters();
        const indexed = session.indexedRegisters();
        const problems: { id: string; msg: string }[] = [];
        applyState(chip, session, effective, problems);

        const list = (): [number, RegWrite[]] => session.registerWrites(clock, path);
        let [status, writes] = list();
        const notes: string[] = [];

        // the clock is meant to run afterwards: turn on the gates in its path
        const involved = new Set(writes.map((w) => w.clock));
        const off = chip.nodes.filter(
            (n) => n.type === 'gate' && involved.has(hwOf(n)) && effective[n.id] === false,
        );
        if (off.length) {
            off.forEach((n) => session.setEnable(hwOf(n), true));
            [status, writes] = list();
            const names = off.map((n) => n.id).join(', ');
            notes.push(`${names}: off in the current settings, on after this sequence.`);
        }
        if (status !== CLK_SIM_OK) {
            return failed('the simulator lists no registers: ' + session.describe(status));
        }

        const plls = new Set(chip.nodes.filter((n) => n.type === 'pll').map(hwOf));
        for (const pll of new Set(writes.map((w) => w.clock))) {
            if (!plls.has(pll)) {
                continue;
            }
            if (!session.getEnable(pll)[1]) {
                notes.push(`${pll}: off in the current settings, and off after this sequence.`);
            }
            const users = usersOf(chip, effective, pll, involved);
            if (users.length) {
                notes.push(
                    `${pll} stops while it is set, and with it ${users.length} other ` +
                        `clock${users.length > 1 ? 's' : ''} (${users.slice(0, 4).join(', ')}` +
                        `${users.length > 4 ? ', …' : ''}). Leave it out if it runs already.`,
                );
            }
        }
        for (const p of problems.filter((p) => involved.has(p.id))) {
            notes.push(`${p.id}: ${p.msg}`);
        }

        const rate = session.getRate(clock)[1];
        const waits = new Map<string, number>();
        const steps = writes.map((w): RegisterStep => {
            const wait = waits.get(w.clock) ?? session.settleTime(w.clock) ?? DEFAULT_SETTLE_US;
            waits.set(w.clock, wait);
            return { ...w, wait };
        });

        // Bits that are written but cannot be read back, such as a key or a command: the write needs
        // them, but reading the register first does not give them.
        const blocks = session.memoryMap().blocks.map((b) => b.name);
        const unread = steps.map(
            (s) => (s.value & ~session.readRegister(blocks.indexOf(s.block), s.offset)) >>> 0,
        );

        // last, because looking for the bits changes the settings
        for (const [i, step] of steps.entries()) {
            const others = [...(shared.get(wordKey(step)) ?? [])];
            const other = others.find((name) => name !== step.clock);
            // the value of an indexed register says which clock it is for
            if (other === undefined || indexed.has(wordKey(step))) {
                continue;
            }
            // Some settings can be written only once, so trying does not show their bits. They are
            // what is new since the write for the clock before.
            const earlier = steps.slice(0, i).findLast((s) => wordKey(s) === wordKey(step));
            const changed =
                earlier && earlier.clock !== step.clock ? earlier.value ^ step.value : 0;
            const mask = ownBits(session, step.clock, other, step, path) | changed;
            if (mask) {
                step.mask = (mask | unread[i]) >>> 0;
            } else if (step.value !== unread[i]) {
                // (a register that keeps nothing changes only what the value says)
                notes.push(
                    `${step.register} is shared with ${others.length - 1} other clocks and is ` +
                        'written as a whole, with their current settings.',
                );
            }
        }
        return { ok: true, clock, rate, paths, steps, notes };
    });
}

/* ---- from one configuration to another ------------------------------------------------------ */

const NAMED = 4;
const listed = (names: string[]): string =>
    names.slice(0, NAMED).join(', ') +
    (names.length > NAMED ? ` and ${names.length - NAMED} more` : '');

/** All registers by "block+offset". */
type Image = Map<string, number>;

const wordKey = (w: { block: string; offset: number }): string => `${w.block}+${w.offset}`;

const isOffIn = (n: ClockNode, state: State): boolean =>
    (n.type === 'gate' && !state[n.id]) || (n.type === 'pll' && !(Number(state[n.id]) > 0));

/**
 * What to write to the registers of a clock that is off, by "block+offset". `writes` is what the
 * library lists, and that is how the clock is turned on. Needs the settings in the simulator.
 */
function offWrites(
    session: DriverSession,
    clock: string,
    writes: RegWrite[],
    indexed: Set<string>,
): Map<string, number> {
    const blocks = session.memoryMap().blocks.map((b) => b.name);
    const read = (): Map<string, number> => {
        // an indexed register shows the clock that was looked at last
        session.getRate(clock);
        session.getEnable(clock);
        return new Map(
            writes.map((w) => [
                wordKey(w),
                session.readRegister(blocks.indexOf(w.block), w.offset),
            ]),
        );
    };
    const off = read();
    session.setEnable(clock, true);
    const on = read();
    session.setEnable(clock, false);
    return new Map(
        writes.map((w) => {
            const key = wordKey(w);
            const shows = indexed.has(key) || on.get(key) !== off.get(key);
            // bits that never read back, such as a key or a command, are needed to write at all
            const unread = shows ? w.value & ~on.get(key)! : 0;
            return [key, (off.get(key)! | unread) >>> 0];
        }),
    );
}

/**
 * The clocks that differ from the settings `to` after `steps` were written in the simulator that
 * has the settings `from`. The registers alone do not tell: some do more than keep a value.
 */
function replay(
    chip: Chip,
    session: DriverSession,
    from: State,
    to: State,
    steps: RegisterStep[],
): string[] {
    const clocks = [...new Set(chip.nodes.map(hwOf))].filter((clock) => session.has(clock));
    const outputs = (): string[] =>
        clocks.map((clock) => `${session.getRate(clock)[1]} ${session.getEnable(clock)[1]}`);
    const blocks = session.memoryMap().blocks.map((b) => b.name);

    applyState(chip, session, to, []);
    const wanted = outputs();
    applyState(chip, session, from, []);
    // the board provides the external clocks
    for (const n of chip.nodes.filter((n) => n.type === 'source' && n.range)) {
        session.setRate(hwOf(n), Number(to[n.id]));
    }
    for (const { block, offset, value, mask } of steps) {
        const index = blocks.indexOf(block);
        const old = mask === undefined ? 0 : session.readRegister(index, offset) & ~mask;
        session.writeRegister(index, offset, (old | (value & (mask ?? 0xffffffff))) >>> 0);
    }
    const now = outputs();
    return clocks.filter((_, i) => now[i] !== wanted[i]);
}

/** A setting in a comment of a script, so without special characters. */
function settingText(node: ClockNode, value: Value | null): string {
    if (typeof value === 'boolean') {
        return value ? 'on' : 'off';
    }
    if (node.type === 'pll' && typeof value === 'number') {
        return value > 0 ? `${value / 1e6} MHz` : 'off';
    }
    return String(value);
}

/**
 * The register writes that take a chip from the settings `from` to the settings `to`: only the
 * clocks that differ, in an order that keeps the others going.
 */
export function changeSequence(
    chip: Chip,
    session: DriverSession,
    from: unknown,
    to: unknown,
    path = 0,
): RegisterSequence {
    const map = session.memoryMap();
    const { paths } = map;
    if (!paths[path]) {
        throw new BadRequest('unknown address map: ' + path);
    }
    const before = { state: normalizeState(chip, from).state, name: 'first' };
    const after = { state: normalizeState(chip, to).state, name: 'second' };
    const [a, b] = [before, after].map(({ state }) => ({
        state,
        result: evaluateWithDriver(chip, session, state),
    }));
    const notes: string[] = [];
    for (const { name, side } of [
        { name: before.name, side: a },
        { name: after.name, side: b },
    ]) {
        const wrong = [...new Set(side.result.errors.map((e) => e.id))];
        if (wrong.length) {
            notes.push(`The ${name} settings have errors: ${listed(wrong)}.`);
        }
    }

    const byId = new Map(chip.nodes.map((n) => [n.id, n]));
    const differences = compare(chip.nodes, a, b).settings;
    const outside = differences.filter((d) => byId.get(d.node)!.type === 'source');
    if (outside.length) {
        const names = listed([...new Set(outside.map((d) => d.node))]);
        notes.push(`External clocks differ, the board has to provide them: ${names}.`);
    }
    const changes = differences.filter((d) => !outside.includes(d));
    const wanted = new Set(changes.map((d) => hwOf(byId.get(d.node)!)));

    return session.exclusive(() => {
        const shared = session.sharedRegisters();
        const indexed = session.indexedRegisters();
        const clockWords = session.clockRegisters();
        const image = (): Image => {
            const words: Image = new Map();
            map.blocks.forEach(({ name }, block) => {
                for (const offset of clockWords[block]) {
                    words.set(
                        wordKey({ block: name, offset }),
                        session.readRegister(block, offset),
                    );
                }
            });
            return words;
        };
        const writesOf = (clock: string): RegWrite[] =>
            session.has(clock)
                ? session.registerWrites(clock, path)[1].filter((w) => w.clock === clock)
                : [];

        applyState(chip, session, before.state, []);
        const first = image();
        applyState(chip, session, after.state, []);
        const last = image();

        const lists = new Map([...wanted].map((clock) => [clock, writesOf(clock)]));
        const switchedOff = (clock: string): boolean =>
            chip.nodes.some(
                (n) => n.type !== 'source' && hwOf(n) === clock && isOffIn(n, after.state),
            );
        const offValues = new Map(
            [...wanted]
                .filter(switchedOff)
                .map((clock) => [clock, offWrites(session, clock, lists.get(clock)!, indexed)]),
        );
        const isChanged = (clock: string): boolean =>
            lists
                .get(clock)!
                .some(
                    (w) =>
                        indexed.has(wordKey(w)) || first.get(wordKey(w)) !== last.get(wordKey(w)),
                );
        const same = [...wanted].filter((clock) => !isChanged(clock));
        if (same.length) {
            notes.push(
                `No register shows a difference for ${listed(same)}: the simulator does not ` +
                    'know it, or the clock cannot be set this way.',
            );
        }
        const units = [...wanted].filter(isChanged).map((clock) => ({
            clock,
            nodes: chip.nodes.filter((n) => n.type !== 'source' && hwOf(n) === clock),
        }));

        const order = orderChanges(
            chip,
            { state: a.state, freq: a.result.freq },
            { state: b.state, freq: b.result.freq },
            units,
        );
        const steps: RegisterStep[] = [];
        for (const { clock, disturbed } of order) {
            const { nodes } = units.find((u) => u.clock === clock)!;
            const own = changes.filter((d) => hwOf(byId.get(d.node)!) === clock);
            const change = own
                .map((d) => {
                    const node = byId.get(d.node)!;
                    const name = d.param === undefined ? d.node : paramKey(d.node, d.param);
                    const text = (v: Value | null): string =>
                        d.param === undefined ? settingText(node, v) : String(v);
                    return `${name === clock ? '' : name + ' '}${text(d.a)} -> ${text(d.b)}`;
                })
                .join(', ');
            const isOff = nodes.some((n) => isOffIn(n, after.state));
            const wait = session.settleTime(clock) ?? DEFAULT_SETTLE_US;
            const writes = lists.get(clock)!;
            writes.forEach((w, i) => {
                // The library lists how a clock is turned on, also for one that is off: what is
                // in the register at the end counts.
                const isLast = !writes.slice(i + 1).some((x) => wordKey(x) === wordKey(w));
                const held = last.get(wordKey(w))!;
                const isIndexed = indexed.has(wordKey(w));
                // some registers only act when they are written and do not keep the value
                const acts = !isOff && (w.value & ~held) !== 0;
                let value = isLast && !isIndexed && !acts ? held : w.value;
                if (isOff) {
                    if (!isLast && !isIndexed) {
                        return;
                    }
                    value = isLast ? offValues.get(clock)!.get(wordKey(w))! : w.value;
                }
                const detail = value === w.value ? w.detail : 'off';
                steps.push({ ...w, value, detail, wait, change });
            });

            if (disturbed.length) {
                notes.push(
                    `${clock}: until the next steps ${listed(disturbed)} ` +
                        `run${disturbed.length > 1 ? '' : 's'} faster than before and after, or ` +
                        'not at all.',
                );
            }
        }

        const running = (id: string): boolean => a.result.freq[id] > 0 && b.result.freq[id] > 0;
        for (const { clock } of units.filter((u) => u.nodes.some((n) => n.type === 'pll'))) {
            const moved = new Set(
                steps.slice(
                    0,
                    steps.findIndex((s) => s.clock === clock),
                ),
            );
            const already = new Set([...moved].map((s) => s.clock));
            const now = Object.fromEntries(
                chip.nodes.map((n) => [
                    n.id,
                    (already.has(hwOf(n)) ? after : before).state[n.id] as Value,
                ]),
            );
            const users = usersOf(chip, now, clock, new Set([clock])).filter(running);
            if (users.length) {
                notes.push(
                    `${clock} does not give its clock while it is set; running from it then: ` +
                        `${listed(users)}.`,
                );
            }
        }

        // replay it: does it really lead from the first to the second settings?
        const masks = new Map<RegisterStep, number>();
        for (const step of steps) {
            const others = [...(shared.get(wordKey(step)) ?? [])];
            const other = others.find((name) => name !== step.clock);
            if (other === undefined || indexed.has(wordKey(step))) {
                continue;
            }
            // looking for the bits changes the settings, but nothing is read from them any more
            const mask = ownBits(session, step.clock, other, step, path);
            const bits = (first.get(wordKey(step))! ^ last.get(wordKey(step))!) >>> 0;
            const unread = step.value & ~last.get(wordKey(step))!;
            masks.set(step, ((mask || bits) | unread) >>> 0);
        }
        masks.forEach((mask, step) => (step.mask = mask));
        const memory = new Map(first);
        for (const step of steps) {
            const mask = step.mask ?? 0xffffffff;
            const old = memory.get(wordKey(step)) ?? 0;
            memory.set(wordKey(step), ((old & ~mask) | (step.value & mask)) >>> 0);
        }
        const wrong = [...last].filter(([word, value]) => memory.get(word) !== value);
        const differing = wrong.length
            ? replay(chip, session, before.state, after.state, steps)
            : [];
        if (differing.length) {
            notes.unshift(
                `Not complete: ${wrong.length} register${wrong.length > 1 ? 's' : ''} ` +
                    `(${listed(wrong.map(([word]) => word.replace('+', ' + ')))}) would still ` +
                    `differ, and with them ${listed(differing)}.`,
            );
        }
        if (steps.length) {
            notes.push(
                'Only right for a chip that runs with exactly the first settings. Voltages, memory ' +
                    'and the clock of the running code are not looked at.',
            );
        }
        return { ok: true, paths, steps, notes };
    });
}
