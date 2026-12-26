/*
 * Says in words what is wrong with a setting: the value, why, and what is possible instead.
 */
import type { ClockNode, Issue } from '../shared/types';

/** Number for a message: at most 6 significant digits. */
const short = (x: number): string => String(Number(x.toPrecision(6)));

export function formatHz(hz: number): string {
    if (hz >= 1e6) {
        return `${short(hz / 1e6)} MHz`;
    }
    if (hz >= 1e3) {
        return `${short(hz / 1e3)} kHz`;
    }
    return `${short(hz)} Hz`;
}

export interface Span {
    /** 0: not known. */
    min: number;
    max: number;
}

/** Highest rate taken for plausible if the range is not known. */
const PLAUSIBLE: Span = { min: 1e7, max: 1e10 };

/**
 * Rates are entered in MHz. One that is far too high was probably meant in Hz or kHz: the rate
 * that fits then.
 */
function meant(hz: number, { min, max }: Span): number | undefined {
    const span = max > 0 ? { min, max } : PLAUSIBLE;
    if (hz <= span.max) {
        return undefined;
    }
    return [hz / 1e6, hz / 1e3].find((x) => x >= span.min && x <= span.max);
}

type Problem = Omit<Issue, 'id'>;

/** Why `hz` is refused; `reason` is used if it is inside the range. */
export function rateProblem(hz: number, span: Span, reason: string): Problem {
    const { min, max } = span;
    const possible = min > 0 ? `${formatHz(min)} to ${formatHz(max)}` : `up to ${formatHz(max)}`;
    const suggest = meant(hz, span);
    const hint = suggest === undefined ? {} : { suggest };
    if (max > 0 && hz > max) {
        return { msg: `${formatHz(hz)} is too high, possible: ${possible}`, ...hint };
    }
    if (hz < min) {
        return { msg: `${formatHz(hz)} is too low, possible: ${possible}`, ...hint };
    }
    return { msg: `${formatHz(hz)} is not possible: ${reason}`, ...hint };
}

export const isRate = (n: ClockNode): boolean => n.type === 'source' || n.type === 'pll';

/** What the chip description says against a value. */
export function valueProblem(n: ClockNode, value: number): Problem | undefined {
    if (n.range && (value < n.range[0] || value > n.range[1])) {
        const [min, max] = n.range;
        // a PLL whose lower end is not known still makes no rate of a few kHz
        const span = n.type === 'pll' && !min ? { min: PLAUSIBLE.min, max } : { min, max };
        const { suggest } = rateProblem(value, span, '');
        return isRate(n)
            ? { ...rateProblem(value, { min, max }, ''), suggest }
            : { msg: `${short(value)} is not possible, only ${min} to ${max}` };
    }
    if (n.values && !n.values.includes(value)) {
        return { msg: `${short(value)} is not possible, only ${n.values.join(', ')}` };
    }
    return undefined;
}
