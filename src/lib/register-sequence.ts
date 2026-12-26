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
import { type DriverSession, hwOf, type RegWrite } from './driver-session';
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
    address: number,
    path: number,
): number {
    const read = (): number | undefined =>
        session.registerWrites(other, path)[1].find((w) => w.address === address)?.value;

    let mask = 0;
    let before = read();
    const compare = (): void => {
        const now = read();
        if (before !== undefined && now !== undefined) {
            mask |= before ^ now;
        }
        before = now;
    };
    const [gate, on] = session.getEnable(clock);
    if (gate === CLK_SIM_OK) {
        session.setEnable(clock, !on);
        compare();
        session.setEnable(clock, on);
        compare();
    }
    for (let bit = 0; bit < DIVIDER_BITS; bit++) {
        // a library may refuse some values
        if (session.setDiv(clock, 2 ** bit + 1) === CLK_SIM_OK) {
            compare();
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

        // last, because looking for the bits changes the settings
        for (const step of steps) {
            const others = [...(shared.get(`${step.block}+${step.offset}`) ?? [])];
            const other = others.find((name) => name !== step.clock);
            if (other === undefined) {
                continue;
            }
            const mask = ownBits(session, step.clock, other, step.address, path);
            if (mask) {
                step.mask = mask;
            } else {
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
        const isChanged = (clock: string): boolean =>
            lists.get(clock)!.some((w) => first.get(wordKey(w)) !== last.get(wordKey(w)));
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
            const isOff = nodes.some((n) => n.type === 'gate' && !after.state[n.id]);
            const wait = session.settleTime(clock) ?? DEFAULT_SETTLE_US;
            const writes = lists.get(clock)!;
            writes.forEach((w, i) => {
                // The library lists how a clock is turned on, also for one that is off: what is
                // in the register at the end counts.
                const isLast = !writes.slice(i + 1).some((x) => wordKey(x) === wordKey(w));
                const value = isLast ? last.get(wordKey(w))! : w.value;
                if (isOff && !isLast) {
                    return;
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
            if (other === undefined) {
                continue;
            }
            // looking for the bits changes the settings, but nothing is read from them any more
            const mask = ownBits(session, step.clock, other, step.address, path);
            const bits = (first.get(wordKey(step))! ^ last.get(wordKey(step))!) >>> 0;
            masks.set(step, mask || bits);
        }
        masks.forEach((mask, step) => (step.mask = mask));
        const memory = new Map(first);
        for (const step of steps) {
            const mask = step.mask ?? 0xffffffff;
            const old = memory.get(wordKey(step)) ?? 0;
            memory.set(wordKey(step), ((old & ~mask) | (step.value & mask)) >>> 0);
        }
        const wrong = [...last].filter(([word, value]) => memory.get(word) !== value);
        if (wrong.length) {
            notes.unshift(
                `Not complete: ${wrong.length} register${wrong.length > 1 ? 's' : ''} ` +
                    `(${listed(wrong.map(([word]) => word.replace('+', ' + ')))}) would still differ.`,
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
