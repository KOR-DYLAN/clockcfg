/*
 * Small helpers to create and find elements.
 */
const SVG_NS = 'http://www.w3.org/2000/svg';

/** Element with a known id (they are all in index.html). */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

export function svgRoot(): SVGSVGElement {
    return document.getElementById('canvas') as unknown as SVGSVGElement;
}

/** New SVG element with attributes, optionally appended to a parent. */
export function svg<K extends keyof SVGElementTagNameMap>(
    tag: K,
    attributes: Record<string, string | number> = {},
    parent?: Element,
): SVGElementTagNameMap[K] {
    const element = document.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K];
    for (const [name, value] of Object.entries(attributes)) {
        element.setAttribute(name, String(value));
    }
    parent?.appendChild(element);
    return element;
}

/** New HTML element with a class and a text. */
export function html<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className = '',
    text?: string,
): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    if (className) {
        element.className = className;
    }
    if (text !== undefined) {
        element.textContent = text;
    }
    return element;
}

export function button(text: string, onClick: () => void, className = ''): HTMLButtonElement {
    const element = html('button', className, text);
    element.onclick = onClick;
    return element;
}

export function option(value: string | number, text = String(value)): HTMLOptionElement {
    const element = html('option', '', text);
    element.value = String(value);
    return element;
}

/** The system asks where to put the file. */
export function saveFile(name: string, content: BlobPart): void {
    const link = html('a');
    link.href = URL.createObjectURL(new Blob([content]));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** The line at the bottom of the window. */
export function setStatus(text: string, isError = false): void {
    const status = byId('status');
    status.textContent = text;
    // a long one is cut off at the end of the line
    status.title = text;
    status.className = isError ? 'bad' : '';
}

/** True while the keyboard belongs to a form control. */
export function isTyping(target: EventTarget | null): boolean {
    return (
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement
    );
}
