/*
 * Texts about what an action changed: the settings, and the clocks it took along.
 */
import type { Change, Value } from '../shared/types';
import { html } from './dom.js';
import { formatHz, formatValue } from './format.js';
import { nodeById } from './store.js';

const NAMES_SHOWN = 6;

/** The setting of a PLL or an oscillator is its rate. */
export function settingText(id: string, value: Value | null): string {
    const type = nodeById(id)?.type;
    if (typeof value === 'number' && (type === 'pll' || type === 'source')) {
        return value > 0 ? formatHz(value) : 'off';
    }
    return typeof value === 'boolean' ? (value ? 'on' : 'off') : formatValue(value);
}

export const changesText = (changes: Change[]): string =>
    changes
        .map((c) => `${c.id} ${settingText(c.id, c.from)} → ${settingText(c.id, c.to)}`)
        .join(', ');

/** "Also changes 7 other running clocks: a, b, …"; all names are in the tooltip. */
export function affectedLine(affected: string[], className: string): HTMLElement {
    const more = affected.length > NAMES_SHOWN ? ', …' : '';
    const count = `${affected.length} other running clock${affected.length > 1 ? 's' : ''}`;
    const names = affected.slice(0, NAMES_SHOWN).join(', ') + more;
    const line = html('div', className, `Also changes ${count}: ${names}`);
    line.title = affected.join('\n');
    return line;
}
