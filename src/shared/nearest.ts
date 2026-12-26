/*
 * Which box the arrow keys go to.
 */
export interface Box {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

/** A step to the side counts this much more than one ahead. */
const ASIDE = 8;

/** The nearest box in a direction, preferring the same row or column. */
export function nearestBox(boxes: Box[], from: Box, direction: Direction): Box | undefined {
    const across = direction === 'up' || direction === 'down';
    const sign = direction === 'right' || direction === 'down' ? 1 : -1;
    /** Start and end of a box along the way and beside it. */
    const spans = (b: Box) => {
        const h = [b.x, b.x + b.width];
        const v = [b.y, b.y + b.height];
        return across ? { along: v, beside: h } : { along: h, beside: v };
    };
    const middle = ([a, b]: number[]): number => (a + b) / 2;
    const own = spans(from);

    let best: Box | undefined;
    let least = Infinity;
    for (const box of boxes) {
        const other = spans(box);
        const ahead = (middle(other.along) - middle(own.along)) * sign;
        // boxes that overlap along the way are beside, not ahead
        const clear = sign > 0 ? other.along[0] >= own.along[1] : other.along[1] <= own.along[0];
        if (box.id === from.id || ahead <= 0 || !clear) {
            continue;
        }
        const gap = Math.max(0, other.beside[0] - own.beside[1], own.beside[0] - other.beside[1]);
        const offset = Math.abs(middle(other.beside) - middle(own.beside));
        // the offset only decides between boxes that are equally far
        const cost = ahead + gap * ASIDE + offset * 0.1;
        if (cost < least) {
            least = cost;
            best = box;
        }
    }
    return best;
}
