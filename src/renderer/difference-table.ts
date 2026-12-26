/*
 * Tables of what differs between two settings, for "Compare" and "Load memory".
 */
import type { ClockDifference, Side } from '../shared/compare.js';
import { isBypassed } from '../shared/rate-formula.js';
import { html } from './dom.js';
import { formatClock } from './format.js';
import { nodeById } from './store.js';

/** How a rate differs: in percent, or that the clock starts or stops. */
export function changeOf({ a, b }: ClockDifference): string {
    if (!a || !b) {
        return a ? 'stops' : 'starts';
    }
    const percent = (b / a - 1) * 100;
    const digits = Math.abs(percent) < 1 ? percent.toPrecision(2) : percent.toFixed(1);
    return `${percent > 0 ? '+' : ''}${digits} %`;
}

export function table(head: string[], rows: HTMLElement[][]): HTMLElement {
    const element = html('table', 'cmp');
    const header = html('tr');
    header.append(...head.map((text) => html('th', '', text)));
    element.append(html('thead'), html('tbody'));
    element.tHead!.append(header);
    element.tBodies[0].append(
        ...rows.map((cells) => {
            const row = html('tr');
            row.append(
                ...cells.map((content) => {
                    const cell = html('td');
                    cell.append(content);
                    return cell;
                }),
            );
            return row;
        }),
    );
    return element;
}

/** The rates of the clocks on both sides; `nameOf` makes the first cell. */
export function clockTable(
    [nameA, nameB]: [string, string],
    { a, b }: { a: Side; b: Side },
    clocks: ClockDifference[],
    nameOf: (id: string) => HTMLElement,
): HTMLElement {
    const rate = (side: Side, id: string, hz: number): HTMLElement => {
        const bypassed = isBypassed(nodeById(id)!, side.state, side.result.freq);
        return html('span', '', formatClock(hz) + (bypassed ? ' (bypass)' : ''));
    };
    return table(
        ['Clock', nameA, nameB, 'Change'],
        clocks.map((d) => [
            nameOf(d.node),
            rate(a, d.node, d.a),
            rate(b, d.node, d.b),
            html('span', '', changeOf(d)),
        ]),
    );
}
