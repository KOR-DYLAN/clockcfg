/*
 * Tables as files for a spreadsheet.
 */

/** Excel takes a file without this mark for one in the local encoding. */
const UTF8_MARK = '\ufeff';

const cell = (text: string): string =>
    /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;

/** Comma separated values (RFC 4180). */
export function toCsv(rows: string[][]): string {
    return UTF8_MARK + rows.map((row) => row.map(cell).join(',') + '\r\n').join('');
}

/** `text` as a part of a file name that every system takes. */
export function fileNamePart(text: string): string {
    return text
        .replace(/[^\p{L}\p{N}.-]+/gu, '_')
        .replace(/^[_.]+|[_.]+$/g, '')
        .slice(0, 60);
}
