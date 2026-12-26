/*
 * Zooming the diagram: buttons, Ctrl + wheel and Ctrl + plus / minus / 0.
 * The diagram keeps its own coordinates; the SVG viewBox scales them by app.zoom.
 */
import { byId, isTyping, svgRoot } from './dom.js';
import { app } from './store.js';

const MIN_ZOOM = 0.05;
/** Opening a sheet does not zoom out further than this: the nodes would be unreadable. */
const MIN_OPEN_ZOOM = 0.5;
/** Below this the nodes show only their name and rate, in large letters. */
const BRIEF_ZOOM = 0.5;
const MAX_ZOOM = 2;
const STEP = 1.25;
/** Size of the background dot grid at 100% (style.css). */
const GRID = 20;
const MIN_GRID = 8;
/** Extra room so the view can be panned past the last node (like an unbounded canvas). */
const ROOM = { width: 400, height: 300 };
/** Margin around the diagram. */
const PAD = 24;

/** Diagram bounds of the current sheet (nodes, frames, tag margin). */
let extent = { minX: 0, minY: 0, maxX: 0, maxY: 0 };

const clamp = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

/** The nodes have no controls now: the panel changes them. */
export const isBrief = (): boolean => app.zoom < BRIEF_ZOOM;

/** Unchanged size: nothing to do (this runs on every frame while a node is dragged). */
let applied = '';

function apply(): void {
    const vx = extent.minX - PAD;
    const vy = extent.minY - PAD;
    const width = extent.maxX - extent.minX + PAD * 2 + ROOM.width;
    const height = extent.maxY - extent.minY + PAD * 2 + ROOM.height;
    const key = `${vx} ${vy} ${width} ${height} ${app.zoom}`;
    if (key === applied) {
        return;
    }
    applied = key;

    const canvas = svgRoot();
    canvas.setAttribute('viewBox', `${vx} ${vy} ${width} ${height}`);
    canvas.setAttribute('width', String(width * app.zoom));
    canvas.setAttribute('height', String(height * app.zoom));

    canvas.classList.toggle('brief', isBrief());

    const wrap = byId('canvasWrap');
    const grid = GRID * app.zoom;
    wrap.style.backgroundSize = `${grid}px ${grid}px`;
    wrap.style.backgroundPosition = `${-grid / 2}px ${-grid / 2}px`;
    // dots closer than this are a grey haze
    wrap.classList.toggle('no-grid', grid < MIN_GRID);
    byId('zoomLabel').textContent = Math.round(app.zoom * 100) + '%';
}

/** The sheet was laid out again; includes frames and left tag margin. */
export function setDiagramBounds(minX: number, minY: number, maxX: number, maxY: number): void {
    extent = { minX, minY, maxX, maxY };
    apply();
}

/** Diagram coordinates of a point on the screen. */
export function toDiagram(clientX: number, clientY: number): { x: number; y: number } {
    const bounds = svgRoot().getBoundingClientRect();
    return { x: (clientX - bounds.left) / app.zoom, y: (clientY - bounds.top) / app.zoom };
}

/** Scroll so that a node at the diagram point (x, y) is in the middle of the view. */
export function scrollToPoint(x: number, y: number): void {
    // the middle of the view, at about the middle of a node at (x, y)
    const wrap = byId('canvasWrap');
    wrap.scrollTo({
        left: Math.max(0, (x - extent.minX + PAD + 75) * app.zoom - wrap.clientWidth / 2),
        top: Math.max(0, (y - extent.minY + PAD + 40) * app.zoom - wrap.clientHeight / 2),
    });
}

/** Zoom, keeping the point under the cursor (or the middle of the view) where it is. */
export function zoomTo(value: number, clientX?: number, clientY?: number): void {
    const zoom = clamp(value);
    if (zoom === app.zoom) {
        return;
    }
    const wrap = byId('canvasWrap');
    const bounds = wrap.getBoundingClientRect();
    const px = clientX === undefined ? wrap.clientWidth / 2 : clientX - bounds.left;
    const py = clientY === undefined ? wrap.clientHeight / 2 : clientY - bounds.top;
    const x = (wrap.scrollLeft + px) / app.zoom;
    const y = (wrap.scrollTop + py) / app.zoom;

    app.zoom = zoom;
    apply();
    wrap.scrollLeft = x * zoom - px;
    wrap.scrollTop = y * zoom - py;
}

/** First view of a sheet: all of it if that is still readable, else its top left part. */
export function openSheetView(): void {
    fitSheet(MIN_OPEN_ZOOM);
}

/** Zoom so that the whole sheet is visible (never above 100% or below `min`). */
export function fitSheet(min = MIN_ZOOM): void {
    const wrap = byId('canvasWrap');
    // the room for panning stays outside of the view, so there can be scroll bars
    const margin = 20;
    const diagW = extent.maxX - extent.minX + PAD * 2;
    const diagH = extent.maxY - extent.minY + PAD * 2;
    const zoom = Math.min(
        1,
        (wrap.clientWidth - margin) / Math.max(1, diagW),
        (wrap.clientHeight - margin) / Math.max(1, diagH),
    );
    app.zoom = clamp(Math.max(min, zoom));
    apply();
    wrap.scrollTo({ left: 0, top: 0 });
}

export function initZoom(): void {
    byId('zoomInBtn').onclick = () => zoomTo(app.zoom * STEP);
    byId('zoomOutBtn').onclick = () => zoomTo(app.zoom / STEP);
    byId('zoomLabel').onclick = () => zoomTo(1);
    byId('fitBtn').onclick = () => fitSheet();

    // Ctrl + wheel, and the pinch gesture of a touchpad (which arrives as Ctrl + wheel)
    byId('canvasWrap').addEventListener(
        'wheel',
        (event) => {
            if (!event.ctrlKey) {
                return;
            }
            event.preventDefault();
            zoomTo(app.zoom * Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY);
        },
        { passive: false },
    );

    addEventListener('keydown', (event) => {
        if (!event.ctrlKey || event.altKey || isTyping(event.target)) {
            return;
        }
        if (event.key === '+' || event.key === '=') {
            zoomTo(app.zoom * STEP);
        } else if (event.key === '-') {
            zoomTo(app.zoom / STEP);
        } else if (event.key === '0') {
            zoomTo(1);
        } else {
            return;
        }
        event.preventDefault();
    });
}
