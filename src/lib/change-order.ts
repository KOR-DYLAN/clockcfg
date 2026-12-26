/*
 * The order in which clocks change from one configuration to another, so that no clock runs faster
 * on the way than before or after, or stops although it runs in both.
 */
import type { Chip, ClockNode, State } from '../shared/types';

/** Everything of one simulator clock that is set together. */
export interface ChangeUnit {
    clock: string;
    nodes: ClockNode[];
}

export interface OrderedChange {
    clock: string;
    /** Clocks that run too fast, or not at all, until a later step. */
    disturbed: string[];
}

interface Configuration {
    state: State;
    freq: Record<string, number>;
}

/** Rates of the simulator are whole Hz, and dividing adds a little. */
const SLACK = 2;

export function orderChanges(
    chip: Chip,
    from: Configuration,
    to: Configuration,
    units: ChangeUnit[],
): OrderedChange[] {
    const { nodes } = chip;
    const indexOf = new Map(nodes.map((n, i) => [n.id, i]));
    const inputsOf = nodes.map((n) =>
        [...(n.type === 'mux' ? n.inputs! : [n.in]), n.factor_from]
            .map((id) => (id === undefined ? undefined : indexOf.get(id)))
            .filter((i) => i !== undefined),
    );
    const usersOf = nodes.map((): number[] => []);
    inputsOf.forEach((inputs, i) => inputs.forEach((k) => usersOf[k].push(i)));

    /** Nodes that already have their new setting. */
    const done = new Set<number>();

    /** The output of a node; `rate` gives the one of its inputs. */
    const output = (i: number, isNew: boolean, rate: (k: number) => number): number => {
        const node = nodes[i];
        const { state, freq } = isNew ? to : from;
        const value = state[node.id];
        const input = (id?: string): number => rate(indexOf.get(id ?? '') ?? -1);
        switch (node.type) {
            case 'source':
                return to.freq[node.id] ?? 0;
            case 'pll':
                return freq[node.id] ?? 0;
            case 'mux':
                return input(value as string);
            case 'divider':
                return input(node.in) / (Number(value) || 1);
            case 'multiplier':
                return input(node.in) * (Number(value) || 1);
            case 'mulcond': {
                const k = indexOf.get(node.factor_from!)!;
                const factor = (done.has(k) ? to : from).state[node.factor_from!];
                return input(node.in) * (factor !== 1 ? (node.factor ?? 2) : 1);
            }
            case 'gate':
                return value ? input(node.in) : 0;
            default:
                return input(node.in);
        }
    };

    /** New rates of `changed`; the other nodes keep the ones in `now`. */
    const settle = (
        changed: Iterable<number>,
        now: Float64Array,
        isNew: (i: number) => boolean,
    ): Map<number, number> => {
        const open = new Set(changed);
        const rates = new Map<number, number>();
        const rate = (i: number): number => {
            if (i < 0) {
                return 0;
            }
            if (!open.has(i)) {
                return now[i];
            }
            let hz = rates.get(i);
            if (hz === undefined) {
                rates.set(i, 0); // a loop of muxes ends here
                hz = output(i, isNew(i), rate);
                rates.set(i, hz);
            }
            return hz;
        };
        for (const i of open) {
            rate(i);
        }
        return rates;
    };
    const all = nodes.map((_, i) => i);
    const complete = (isNew: boolean): Float64Array => {
        const rates = settle(all, new Float64Array(nodes.length), () => isNew);
        return Float64Array.from(all, (i) => rates.get(i)!);
    };

    const now = complete(false);
    const end = complete(true);
    const start = now.slice();
    /** Not every clock works as simply as here: those are not watched. */
    const isKnown = all.map(
        (i) =>
            Math.abs(start[i] - (from.freq[nodes[i].id] ?? 0)) <= SLACK &&
            Math.abs(end[i] - (to.freq[nodes[i].id] ?? 0)) <= SLACK,
    );
    const isDisturbed = (i: number, hz: number): boolean =>
        isKnown[i] &&
        (hz > Math.max(start[i], end[i]) + SLACK || (hz === 0 && start[i] > 0 && end[i] > 0));

    const members = units.map((u) => u.nodes.map((n) => indexOf.get(n.id)!));
    const downstream = members.map((own) => {
        const found = new Set(own);
        for (const i of found) {
            usersOf[i].forEach((k) => found.add(k));
        }
        return [...found];
    });
    const unitOf = new Map(members.flatMap((own, u) => own.map((i) => [i, u] as const)));

    /** Units a node runs from in a configuration, nearest first. */
    const above = (i: number, { state }: Configuration): number[] => {
        const out: number[] = [];
        const seen = new Set<number>();
        for (let k: number | undefined = i; k !== undefined && !seen.has(k);) {
            seen.add(k);
            const u = unitOf.get(k);
            if (u !== undefined) {
                out.push(u);
            }
            const node: ClockNode = nodes[k];
            const input = node.type === 'mux' ? (state[node.id] as string) : node.in;
            k = input === undefined ? undefined : indexOf.get(input);
        }
        return out;
    };
    const sourcesBefore = units.map((_, u) => above(members[u].at(-1)!, from));
    const sourcesAfter = units.map((_, u) => above(members[u].at(-1)!, to));
    const isPll = units.map((u) => u.nodes.some((n) => n.type === 'pll'));
    const gates = units.map((u) => u.nodes.filter((n) => n.type === 'gate'));
    const turnsOff = gates.map((g) => g.some((n) => from.state[n.id] && !to.state[n.id]));
    const turnsOn = gates.map((g) => g.some((n) => !from.state[n.id] && to.state[n.id]));

    const pending = new Set(units.keys());
    /** What comes first if several units may change. */
    const rank = (u: number): number => {
        const waits = sourcesAfter[u].some((k) => k !== u && pending.has(k));
        if (turnsOff[u]) {
            return 0;
        }
        // away from a PLL before that changes
        if (!isPll[u] && !waits && sourcesBefore[u].some((k) => isPll[k] && pending.has(k))) {
            return 1;
        }
        if (isPll[u]) {
            return 2;
        }
        return (waits ? 4 : 3) + (turnsOn[u] ? 2 : 0);
    };
    // the last clocks of a path are switched off first, and on last
    const depth = units.map((_, u) => Math.max(sourcesBefore[u].length, sourcesAfter[u].length));
    const byRank = (): number[] => {
        const ranks = new Map([...pending].map((u) => [u, rank(u)]));
        return [...pending].sort(
            (a, b) =>
                ranks.get(a)! - ranks.get(b)! ||
                (turnsOff[a] ? depth[b] - depth[a] : depth[a] - depth[b]) ||
                a - b,
        );
    };

    const order: OrderedChange[] = [];
    while (pending.size) {
        let best: { u: number; rates: Map<number, number>; worse: number[] } | undefined;
        for (const u of byRank()) {
            const own = new Set(members[u]);
            const rates = settle(downstream[u], now, (i) => done.has(i) || own.has(i));
            const worse = [...rates]
                .filter(([i, hz]) => isDisturbed(i, hz) && !isDisturbed(i, now[i]))
                .map(([i]) => i);
            if (!best || worse.length < best.worse.length) {
                best = { u, rates, worse };
            }
            if (!worse.length) {
                break;
            }
        }
        const { u, rates, worse } = best!;
        members[u].forEach((i) => done.add(i));
        rates.forEach((hz, i) => (now[i] = hz));
        pending.delete(u);
        order.push({ clock: units[u].clock, disturbed: worse.map((i) => nodes[i].id) });
    }
    return order;
}
