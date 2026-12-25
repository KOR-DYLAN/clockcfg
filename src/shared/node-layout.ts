/**
 * Node box metrics shared by chipgen (layout.xml) and the diagram renderer.
 */
export const NODE_WIDTH = 150;
export const NODE_HEIGHT = 76;
export const PIN_Y = 42;

/** Estimated px per character for mux labels (11px font). */
export const MUX_CHAR_PX = 6.6;
export const MUX_WIDTH_MIN = NODE_WIDTH;
export const MUX_WIDTH_MAX = 248;
/** Room for radio button and horizontal padding inside a mux row. */
export const MUX_ROW_GUTTER = 44;

export const MUX_ROW = 20;
/** Title sits above the trapezoid, not on its top edge. */
export const MUX_TITLE_BAND = 20;
/** Padding between trapezoid top and the first input row. */
export const MUX_PAD_TOP = 6;
/** Padding between the last input row and the trapezoid bottom. */
export const MUX_PAD_BOTTOM = 6;
/** Band below the trapezoid for the frequency line. */
export const MUX_FOOTER = 28;
/** @deprecated Use MUX_TITLE_BAND; kept for callers that meant “list starts after title”. */
export const MUX_TOP = MUX_TITLE_BAND + MUX_PAD_TOP;
/** Inputs at or above this count: div/gate stack below the mux instead of on its side. */
export const MUX_TALL_INPUTS = 12;

export function muxRowCount(node: { type: string; inputs?: string[] }): number {
    return node.type === 'mux' ? (node.inputs?.length ?? 0) : 0;
}

export function muxTrapTop(): number {
    return MUX_TITLE_BAND;
}

export function muxHeight(rows: number): number {
    return MUX_TITLE_BAND + MUX_PAD_TOP + rows * MUX_ROW + MUX_PAD_BOTTOM + MUX_FOOTER;
}

export function muxInputY(i: number): number {
    return MUX_TITLE_BAND + MUX_PAD_TOP + i * MUX_ROW + MUX_ROW / 2;
}

export function muxOutputY(rows: number): number {
    if (rows <= 0) {
        return MUX_TITLE_BAND + MUX_PAD_TOP + MUX_ROW / 2;
    }
    return (muxInputY(0) + muxInputY(rows - 1)) / 2;
}

/** Output pin: vertically centered on the input list (sidecar div/gate align to the same y). */
export function muxOutputPinY(rows: number): number {
    return rows > 0 ? muxOutputY(rows) : PIN_Y;
}

/** Bottom edge of the trapezoid (footer band is below this). */
export function muxBodyBottom(rows: number): number {
    return MUX_TITLE_BAND + MUX_PAD_TOP + rows * MUX_ROW + MUX_PAD_BOTTOM;
}

/** Baseline y of the mux frequency label in the footer band. */
export function muxHzY(height: number): number {
    return height - 9;
}

/** Baseline y of the mux title above the trapezoid. */
export function muxLabelY(): number {
    return 14;
}

export function nodeHeight(node: { type: string; inputs?: string[] }): number {
    const rows = muxRowCount(node);
    return rows > 0 ? muxHeight(rows) : NODE_HEIGHT;
}

export function muxLabelCapacity(width: number): number {
    return Math.max(8, Math.floor((width - MUX_ROW_GUTTER) / MUX_CHAR_PX));
}

/** Wider mux when input or title names are long (chipgen + renderer). */
export function muxNodeWidth(node: { label: string; inputs?: string[] }): number {
    const names = [node.label, ...(node.inputs ?? [])];
    const longest = names.reduce((max, s) => Math.max(max, s.length), 0);
    const inner = Math.ceil(longest * MUX_CHAR_PX) + MUX_ROW_GUTTER;
    return Math.min(MUX_WIDTH_MAX, Math.max(MUX_WIDTH_MIN, inner));
}

export function nodeWidth(node: { type: string; label: string; inputs?: string[] }): number {
    return node.type === 'mux' ? muxNodeWidth(node) : NODE_WIDTH;
}
