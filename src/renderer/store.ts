/*
 * The state of the page, and questions about the loaded chip.
 */
import type {
    ChipResponse,
    ClockNode,
    EvalResult,
    Layout,
    Limit,
    Sheet,
    State,
} from '../shared/types';

export const app = {
    chipName: '',
    chip: null as ChipResponse | null,
    /** Current settings. */
    state: {} as State,
    /** Node positions (and port flags). */
    positions: {} as Layout,
    undo: [] as Layout[],
    /** The layout has unsaved changes. */
    layoutDirty: false,
    editing: false,
    /** Space is held: dragging pans the view. */
    panKey: false,
    /** Last evaluation. */
    result: null as EvalResult | null,
    sheet: '',
    /** Scale of the diagram (1 = 100%). */
    zoom: 1,
    selected: null as string | null,
    /** Name of the open project, null if unsaved. */
    project: null as string | null,
    /** Settings as last saved to that project. */
    savedSnapshot: null as string | null,
    /** Last applied `chips/defaults/...` preset id (runtime). */
    presetId: null as string | null,
};

export function chip(): ChipResponse {
    if (!app.chip) {
        throw new Error('no chip loaded');
    }
    return app.chip;
}

interface Index {
    byId: Map<string, ClockNode>;
    users: Map<string, ClockNode[]>;
}

const indexes = new WeakMap<ChipResponse, Index>();

/** Lookups by id, built once per loaded chip (large chips have thousands of nodes). */
function index(): Index {
    const current = chip();
    let found = indexes.get(current);
    if (!found) {
        found = { byId: new Map(), users: new Map() };
        for (const n of current.nodes) {
            found.byId.set(n.id, n);
        }
        for (const n of current.nodes) {
            for (const input of new Set(inputsOf(n))) {
                const list = found.users.get(input);
                if (list) {
                    list.push(n);
                } else {
                    found.users.set(input, [n]);
                }
            }
        }
        indexes.set(current, found);
    }
    return found;
}

export function nodeById(id: string): ClockNode | undefined {
    return index().byId.get(id);
}

export function sheets(): Sheet[] {
    const list = chip().sheets;
    return list && list.length ? list : [{ id: 'main', title: 'Main' }];
}

export function sheetOf(node: ClockNode): string {
    return node.sheet || sheets()[0].id;
}

export function inputsOf(node: ClockNode): string[] {
    if (node.type === 'mux') {
        return node.inputs!;
    }
    return node.in ? [node.in] : [];
}

export function consumersOf(id: string): ClockNode[] {
    return index().users.get(id) ?? [];
}

/**
 * A port node is not wired up: every user shows a tag with its name instead. Oscillators are
 * ports by default; "port" in the chip file or the toggle in the detail panel changes that.
 */
export function isPort(node: ClockNode): boolean {
    return app.positions[node.id]?.port ?? node.port ?? node.type === 'source';
}

/** Clock limits of a node (Hz). Adjustable sources and PLLs show their allowed range instead. */
export function limitOf(node: ClockNode): Limit | null {
    if (node.limit) {
        return node.limit;
    }
    if ((node.type === 'source' || node.type === 'pll') && node.range) {
        return { min: node.range[0], max: node.range[1] };
    }
    return null;
}
