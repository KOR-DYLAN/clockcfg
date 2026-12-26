/*
 * Text of a node in the diagram when it is zoomed out: as large as it fits into the box.
 */

/** Width of a bold character, relative to the size of the font: a little more than usual. */
const CHAR = 0.62;
const WIDE_CHAR = 1;

/** A name longer than this is easier to read in two lines. */
const ONE_LINE = 12;

/** Size of the font at which `text` is not wider than `width`. */
export function fittingSize(text: string, width: number, most: number): number {
    const wide = text.replace(/[^mwMW]/g, '').length;
    const length = wide * WIDE_CHAR + (text.length - wide) * CHAR;
    return length ? Math.min(most, Math.floor((width / length) * 10) / 10) : most;
}

/** One line, or two that are about equally long, divided between the words of the name. */
export function twoLines(name: string): string[] {
    if (name.length <= ONE_LINE) {
        return [name];
    }
    const longest = (at: number): number => Math.max(at, name.length - at);
    let best = Math.ceil(name.length / 2);
    let least = Infinity;
    for (let at = 1; at < name.length; at++) {
        // the separator stays at the end of the first line
        if (/[_\-. /]/.test(name[at - 1]) && longest(at) < least) {
            least = longest(at);
            best = at;
        }
    }
    // a short word in front would leave the rest as long as before
    if (least > name.length * 0.85) {
        best = Math.ceil(name.length / 2);
    }
    return [name.slice(0, best).trimEnd(), name.slice(best).trimStart()];
}
