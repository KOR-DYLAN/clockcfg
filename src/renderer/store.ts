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
import { isBypassed } from '../shared/rate-formula.js';
import { inputsOf } from '../shared/structure.js';

export { inputsOf };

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
    /** What the main area shows. */
    view: 'diagram' as 'diagram' | 'tree',
    /** Name of the open project, null if unsaved. */
    project: null as string | null,
    /** Settings as last saved to that project. */
    savedSnapshot: null as string | null,
    /** Name for the settings of an opened file, offered by "Save as". */
    suggestedName: '',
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

export function consumersOf(id: string): ClockNode[] {
    return index().users.get(id) ?? [];
}

/** To put behind the rate of a node: a PLL that is off can pass its input on. */
export function bypassNote(node: ClockNode | undefined): string {
    const freq = app.result?.freq;
    return node && freq && isBypassed(node, app.state, freq) ? ' (bypass)' : '';
}

/**
 * A port node is not wired up: every user shows a tag with its name instead. Oscillators are
 * ports by default; "port" in the chip file or the toggle in the detail panel changes that.
 */
export function isPort(node: ClockNode): boolean {
    return app.positions[node.id]?.port ?? node.port ?? node.type === 'source';
}

/**
 * Clock limits of a node (Hz); an end that is not known is left out. The range of a setting is
 * only what can be entered; it stands for the limits if no library is there to tell them.
 */
export function limitOf(node: ClockNode): Limit {
    if (node.limit) {
        return node.limit;
    }
    const { limits } = chip();
    if (limits) {
        return limits[node.id] ?? {};
    }
    if ((node.type === 'source' || node.type === 'pll') && node.range) {
        const [min, max] = node.range;
        // 0 turns the clock off
        return { ...(min > 0 && { min }), max };
    }
    return {};
}
