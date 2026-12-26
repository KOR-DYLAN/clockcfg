/*
 * The register writes that set the clock of one node: what the chipset library lists for the
 * clock and everything it runs from, completed with what a script for a real board needs: waits,
 * and masks for registers that several clocks share.
 */
import type { Chip, RegisterSequence, RegisterStep, State } from '../shared/types';
import { CLK_SIM_OK } from './clk-sim';
import { normalizeState } from './clock-model';
import { applyState, type DriverSession, hwOf, type RegWrite } from './driver';
import { BadRequest } from './solver';

/**
 * Lock time of a PLL in cycles of its reference clock behind the reference divider: the longest
 * one of common PLLs (fractional ones; integer PLLs need a few hundred).
 */
const LOCK_CYCLES = 3000;
/** For a PLL whose ratio or reference clock is unknown. */
const DEFAULT_LOCK_US = 1000;
/** Between other writes: switches and dividers take a few cycles to follow. */
const SETTLE_US = 1;

/** Highest divider bit that is tried when looking for the bits of a divider. */
const DIVIDER_BITS = 16;

function lockTime(session: DriverSession, pll: string): number {
    const ratio = session.getRatio(pll);
    const divider = ratio?.indiv;
    const input = session.getParent(pll);
    const hz = input === undefined ? 0 : session.getRate(input)[1];
    return divider && hz > 0 ? Math.ceil((LOCK_CYCLES * divider * 1e6) / hz) : DEFAULT_LOCK_US;
}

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

export function registerSequence(
    chip: Chip,
    session: DriverSession,
    state: unknown,
    node: string,
    path = 0,
): RegisterSequence {
    const target = chip.nodes.find((n) => n.id === node);
    if (!target) {
        throw new BadRequest('unknown node: ' + node);
    }
    const paths = session.mmioPaths();
    if (!paths[path]) {
        throw new BadRequest('unknown address map: ' + path);
    }
    const clock = hwOf(target);
    const failed = (error: string): RegisterSequence => ({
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
        const waits = new Map([...plls].map((p) => [p, 0]));
        const steps = writes.map((w): RegisterStep => {
            if (waits.get(w.clock) === 0) {
                waits.set(w.clock, lockTime(session, w.clock));
            }
            return { ...w, wait: waits.get(w.clock) ?? SETTLE_US };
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
