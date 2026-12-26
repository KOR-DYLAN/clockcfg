/*
 * Which clocks stand still because of an error somewhere before them.
 */
import type { ClockNode, EvalResult, State } from './types';

/**
 * Node with an error -> the clocks behind it that have stopped with it. Clocks that are switched
 * off, and the ones behind them, would not run anyway and are left out.
 */
export function stoppedBy(
    nodes: ClockNode[],
    state: State,
    result: Pick<EvalResult, 'freq' | 'errors'>,
): Map<string, string[]> {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const stands = (id: string): boolean => result.freq[id] === 0;
    const failed = new Set(result.errors.map((e) => e.id).filter(stands));
    const causes = new Map<string, string | undefined>();

    // Follows the settings, not the rates: the simulator may have switched a selector on the way
    // to an input that runs.
    const causeOf = (id: string): string | undefined => {
        if (causes.has(id)) {
            return causes.get(id);
        }
        causes.set(id, undefined); // a loop of muxes ends here
        const node = byId.get(id);
        if (!node) {
            return undefined;
        }
        const setting = state[id] ?? node.default;
        const off =
            (node.type === 'gate' && !setting) || (node.type === 'pll' && !(Number(setting) > 0));
        if (off) {
            return undefined;
        }
        const input = node.type === 'mux' ? String(setting) : node.in;
        // the first error on the way is the cause
        const cause =
            (input === undefined ? undefined : causeOf(input)) ?? (failed.has(id) ? id : undefined);
        causes.set(id, cause);
        return cause;
    };

    const stopped = new Map<string, string[]>();
    for (const { id } of nodes) {
        const cause = causeOf(id);
        if (cause !== undefined && cause !== id && stands(id)) {
            stopped.set(cause, [...(stopped.get(cause) ?? []), id]);
        }
    }
    return stopped;
}
