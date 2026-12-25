/*
 * Orthogonal wire routing. Pure geometry (no DOM), so it can be tested on its own.
 *
 * - Wires of different clocks that would run on top of each other in the same column get
 *   their own lane.
 * - Where wires of different clocks cross, the horizontal one jumps over with an arc.
 * - Where wires of the same clock branch, a junction dot marks the connection.
 */

export interface Point {
    x: number;
    y: number;
}

export interface Connection {
    /** Id of the source node: wires of one net are connected, not crossing. */
    net: string;
    from: Point;
    to: Point;
    /** Below this y a wire can safely go back to the left. */
    bottom: number;
    /** Leave the source vertically before crossing the long mux run (mux columns). */
    dropFirst?: boolean;
    /** PLL bottom center → post-div top center (stack inside the PLL cell). */
    pllStack?: boolean;
}

export interface Junction extends Point {
    net: string;
}

export interface Routing {
    /** SVG path data, one per connection, in the same order. */
    paths: string[];
    junctions: Junction[];
}

/** Radius of the arc where a wire jumps over another one. */
export const HOP = 6;
/** Horizontal distance between neighbouring vertical wires. */
const LANE = 14;
/** Length of the stubs of a wire that has to go backwards. */
const STUB = 18;

/** A target closer than this to the right of the source is reached by going around. */
const MIN_GAP = 16;

const isForward = (c: Connection): boolean => c.to.x - c.from.x >= MIN_GAP;

const middle = (c: Connection): number => Math.round((c.from.x + c.to.x) / 2);

/**
 * Horizontal offset of the vertical run of every net, per column. Nets going down get their
 * lane further right the higher they start (and the other way round going up), which keeps
 * parallel wires from crossing each other.
 */
function laneOffsets(connections: Connection[]): Map<string, number> {
    const columns = new Map<number, Map<string, number>>();
    for (const c of connections) {
        if (!isForward(c) || c.from.y === c.to.y) {
            continue;
        }
        const column = middle(c);
        const nets = columns.get(column) ?? new Map<string, number>();
        nets.set(c.net, c.to.y > c.from.y ? -c.from.y : c.from.y);
        columns.set(column, nets);
    }

    const offsets = new Map<string, number>();
    for (const [column, nets] of columns) {
        const sorted = [...nets].sort((a, b) => a[1] - b[1]);
        sorted.forEach(([net], i) => {
            offsets.set(`${column}:${net}`, (i - (sorted.length - 1) / 2) * LANE);
        });
    }
    return offsets;
}

/** Corner points of one wire. */
function polyline(c: Connection, offsets: Map<string, number>): Point[] {
    const { from, to } = c;
    if (c.pllStack) {
        if (from.x === to.x) {
            return [from, to];
        }
        const midY = Math.round((from.y + to.y) / 2);
        return [from, { x: from.x, y: midY }, { x: to.x, y: midY }, to];
    }
    if (c.dropFirst) {
        const stub = from.x + STUB;
        if (from.y === to.y) {
            return [from, { x: stub, y: from.y }, { x: to.x, y: to.y }];
        }
        return [from, { x: stub, y: from.y }, { x: stub, y: to.y }, to];
    }
    if (!isForward(c)) {
        // around: right, down, back to the left, to the input
        return [
            from,
            { x: from.x + STUB, y: from.y },
            { x: from.x + STUB, y: c.bottom },
            { x: to.x - STUB, y: c.bottom },
            { x: to.x - STUB, y: to.y },
            to,
        ];
    }
    if (from.y === to.y) {
        return [from, to];
    }
    const column = middle(c);
    const wanted = column + (offsets.get(`${column}:${c.net}`) ?? 0);
    const x = Math.min(Math.max(wanted, from.x + HOP), to.x - HOP);
    return [from, { x, y: from.y }, { x, y: to.y }, to];
}

interface Segment {
    net: string;
    a: Point;
    b: Point;
}

const isVertical = (s: Segment): boolean => s.a.x === s.b.x && s.a.y !== s.b.y;

const between = (value: number, a: number, b: number, margin: number): boolean =>
    value > Math.min(a, b) + margin && value < Math.max(a, b) - margin;

/** Index of the first vertical (sorted by x) right of `x`. */
function firstRightOf(verticals: Segment[], x: number): number {
    let lo = 0;
    let hi = verticals.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (verticals[mid].a.x <= x) {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    return lo;
}

/** x positions where the horizontal segment a-b has to jump over another net. */
function crossings(a: Point, b: Point, net: string, verticals: Segment[]): number[] {
    const left = Math.min(a.x, b.x) + HOP;
    const right = Math.max(a.x, b.x) - HOP;
    const found: number[] = [];
    for (let i = firstRightOf(verticals, left); i < verticals.length; i++) {
        const v = verticals[i];
        if (v.a.x >= right) {
            break;
        }
        if (v.net !== net && between(a.y, v.a.y, v.b.y, 1) && found.at(-1) !== v.a.x) {
            found.push(v.a.x);
        }
    }
    return found;
}

/** Path data of one wire, with arcs at the crossings. `verticals` is sorted by x. */
function pathData(points: Point[], net: string, verticals: Segment[]): string {
    let d = `M${points[0].x},${points[0].y}`;

    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        if (a.y !== b.y) {
            d += ` V${b.y}`;
            continue;
        }

        const direction = b.x >= a.x ? 1 : -1;
        const hops = crossings(a, b, net, verticals);
        if (direction < 0) {
            hops.reverse();
        }
        // neighbouring crossings share one wider arc
        for (let h = 0; h < hops.length; h++) {
            const first = hops[h];
            while (h + 1 < hops.length && Math.abs(hops[h + 1] - hops[h]) <= 2 * HOP) {
                h++;
            }
            const start = first - direction * HOP;
            const end = hops[h] + direction * HOP;
            const radius = Math.abs(end - start) / 2;
            const sweep = direction > 0 ? 1 : 0; // always bulge upwards
            d += ` H${start} A${radius},${HOP} 0 0 ${sweep} ${end},${a.y}`;
        }
        d += ` H${b.x}`;
    }
    return d;
}

/** Points where three or more wire directions of one net meet. */
function findJunctions(segments: Segment[]): Junction[] {
    const nets = new Map<string, Segment[]>();
    for (const s of segments) {
        const list = nets.get(s.net);
        if (list) {
            list.push(s);
        } else {
            nets.set(s.net, [s]);
        }
    }
    return [...nets.values()].flatMap(netJunctions);
}

/** Junctions of the segments of one net. */
function netJunctions(segments: Segment[]): Junction[] {
    const junctions = new Map<string, Junction>();

    for (const { net, a, b } of segments) {
        for (const point of [a, b]) {
            const directions = new Set<string>();
            for (const s of segments) {
                const onHorizontal =
                    s.a.y === point.y && s.b.y === point.y && between(point.x, s.a.x, s.b.x, -0.5);
                const onVertical =
                    s.a.x === point.x && s.b.x === point.x && between(point.y, s.a.y, s.b.y, -0.5);
                if (!onHorizontal && !onVertical) {
                    continue;
                }
                for (const end of [s.a, s.b]) {
                    const dx = Math.sign(end.x - point.x);
                    const dy = Math.sign(end.y - point.y);
                    if (dx || dy) {
                        directions.add(`${dx},${dy}`);
                    }
                }
            }
            if (directions.size >= 3) {
                junctions.set(`${net}:${point.x},${point.y}`, { net, x: point.x, y: point.y });
            }
        }
    }
    return [...junctions.values()];
}

export function routeAll(connections: Connection[]): Routing {
    const offsets = laneOffsets(connections);
    const lines = connections.map((c) => polyline(c, offsets));

    const segments: Segment[] = lines.flatMap((points, i) =>
        points.slice(1).map((b, k) => ({ net: connections[i].net, a: points[k], b })),
    );
    const verticals = segments.filter(isVertical).sort((p, q) => p.a.x - q.a.x);

    return {
        paths: lines.map((points, i) => pathData(points, connections[i].net, verticals)),
        junctions: findJunctions(segments),
    };
}
