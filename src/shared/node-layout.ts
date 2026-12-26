/**
 * Node box metrics shared by chipgen (layout.xml) and the diagram renderer.
 */
export const NODE_WIDTH = 180;
export const NODE_HEIGHT = 76;
export const PIN_Y = 42;

/** Room left of an input pin for its port tag. */
export const TAG_ROOM = 130;

/** The dividers of a PLL are drawn below it, indented by this much. */
export const CELL_INDENT = 44;
/** Where the line to the dividers leaves the bottom of the PLL. */
export const CELL_TRUNK_X = 20;
export const CELL_GAP = 16;

/**
 * A mux with more inputs than this shows only the selected one, in a drop-down list: chips have
 * muxes with dozens of inputs, nearly all of them clocks that are ports anyway.
 */
export const MUX_LIST_MAX = 4;

export const MUX_ROW = 20;
/** Title sits above the trapezoid, not on its top edge. */
const MUX_TITLE_BAND = 20;
/** Padding between the trapezoid and the first and last input row. */
const MUX_PAD = 6;
/** Band below the trapezoid for the frequency line. */
const MUX_FOOTER = 28;

interface Box {
    type: string;
    inputs?: string[];
}

/** Input rows of a mux drawn as a list; 0 for every other node. */
export function muxRowCount(node: Box): number {
    const count = node.type === 'mux' ? (node.inputs?.length ?? 0) : 0;
    return count <= MUX_LIST_MAX ? count : 0;
}

export const isCompactMux = (node: Box): boolean => node.type === 'mux' && !muxRowCount(node);

export const muxTrapTop = (): number => MUX_TITLE_BAND;

/** Bottom edge of the trapezoid (the footer band is below this). */
export const muxBodyBottom = (rows: number): number =>
    MUX_TITLE_BAND + 2 * MUX_PAD + rows * MUX_ROW;

export function nodeHeight(node: Box): number {
    const rows = muxRowCount(node);
    return rows > 0 ? muxBodyBottom(rows) + MUX_FOOTER : NODE_HEIGHT;
}

/** y of the i-th input pin. */
export function inputPinY(node: Box, i: number): number {
    return muxRowCount(node) > 0 ? MUX_TITLE_BAND + MUX_PAD + i * MUX_ROW + MUX_ROW / 2 : PIN_Y;
}

/** y of the output pin: the middle of the input list of a mux. */
export function outputPinY(node: Box): number {
    const rows = muxRowCount(node);
    return rows > 0 ? (inputPinY(node, 0) + inputPinY(node, rows - 1)) / 2 : PIN_Y;
}
