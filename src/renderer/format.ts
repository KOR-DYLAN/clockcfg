/*
 * Text formats for frequencies, limits and register values.
 */
import type { Limit, Value } from '../shared/types';

export function formatHz(hz: number): string {
    if (hz >= 1e6) {
        return +(hz / 1e6).toPrecision(7) + ' MHz';
    }
    if (hz >= 1e3) {
        return +(hz / 1e3).toPrecision(7) + ' kHz';
    }
    return hz + ' Hz';
}

/** Frequency of a node, "off" for 0 Hz, empty if unknown. */
export function formatClock(hz: number | undefined): string {
    if (hz === undefined) {
        return '';
    }
    return hz ? formatHz(hz) : 'off';
}

function unitOf(hz: number): [string, number] {
    if (hz >= 1e6) {
        return ['MHz', 1e6];
    }
    if (hz >= 1e3) {
        return ['kHz', 1e3];
    }
    return ['Hz', 1];
}

/** Limits in short, for the diagram: `25\u20133200 MHz`, `\u2264 168 MHz`, `?` if unknown. */
export function formatLimit(limit: Limit): string {
    const { max } = limit;
    // "0 Hz to" says nothing
    const min = limit.min || undefined;
    if (min !== undefined && max !== undefined) {
        const [unit, divisor] = unitOf(max);
        // write the unit once if both ends share it
        if (unitOf(min)[0] !== unit) {
            return `${formatHz(min)}\u2013${formatHz(max)}`;
        }
        const low = +(min / divisor).toPrecision(6);
        const high = +(max / divisor).toPrecision(6);
        return `${low}\u2013${high} ${unit}`;
    }
    if (max !== undefined) {
        return `\u2264 ${formatHz(max)}`;
    }
    return min !== undefined ? `\u2265 ${formatHz(min)}` : '?';
}

export function formatHex(value: number, width = 8): string {
    return '0x' + (value >>> 0).toString(16).toUpperCase().padStart(width, '0');
}

export function formatValue(value: Value | null): string {
    return String(value);
}

/** Relative error as a percentage. */
export function formatError(error: number): string {
    if (error === 0) {
        return '0 %';
    }
    if (error < 1e-6) {
        return '< 0.0001 %';
    }
    const percent = error * 100;
    return (percent < 99.5 ? percent.toPrecision(2) : Math.round(percent)) + ' %';
}
