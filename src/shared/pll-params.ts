/*
 * Settings inside a PLL (its ratio, spread spectrum) in a State: `<pll id>:<name>`, next to the
 * rate under the id itself. The names come from the simulator library.
 */
import type { PllParams, State } from './types';

const KEY = /^([\w-]+):(\w{1,64})$/;

export const paramKey = (pll: string, name: string): string => `${pll}:${name}`;

/** The node a key of a State belongs to. */
export const nodeOfKey = (key: string): string => key.split(':', 1)[0];

/** Splits `<pll id>:<name>`; undefined for the key of a node. */
export function parseParamKey(key: string): { pll: string; name: string } | undefined {
    const match = KEY.exec(key);
    return match ? { pll: match[1], name: match[2] } : undefined;
}

export function paramsOf(state: State, pll: string): PllParams {
    const out: PllParams = {};
    for (const [key, value] of Object.entries(state)) {
        const parsed = parseParamKey(key);
        if (parsed?.pll === pll && typeof value === 'number') {
            out[parsed.name] = value;
        }
    }
    return out;
}

/** The settings of a PLL as they are kept in a State. */
export function pllSettings(pll: string, rate: number, params: PllParams): State {
    const entries = Object.entries(params).map(([name, value]) => [paramKey(pll, name), value]);
    return { [pll]: rate, ...Object.fromEntries(entries) };
}
