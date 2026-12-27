import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Windows takes c:\ and C:\ for the same drive; Chromium always writes it in upper case. */
const withUpperCaseDrive = (file: string): string =>
    file.replace(/^[a-z]:/, (drive) => drive.toUpperCase());

/** Whether a page of this URL was loaded from the file. */
export function isPageOf(url: string | undefined, file: string): boolean {
    if (!url?.startsWith('file:')) {
        return false;
    }
    try {
        return withUpperCaseDrive(fileURLToPath(url)) === withUpperCaseDrive(path.resolve(file));
    } catch {
        return false; // not the URL of a file on this computer
    }
}
