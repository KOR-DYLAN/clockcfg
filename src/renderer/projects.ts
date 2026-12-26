/*
 * Projects: save and open settings, and the autosave of the last session.
 */
import type { Project, ProjectInfo, SaveResult, State } from '../shared/types';
import { api } from './api.js';
import { applyStateWithHighlight } from './controller.js';
import { button, byId, html, saveFile, setStatus } from './dom.js';
import { loadChip } from './loader.js';
import { closeModal, openModal } from './modal.js';
import { app, chip } from './store.js';

const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const AUTOSAVE_DELAY = 400;
/** A project has some 100 kB; anything far bigger is not one. */
const MAX_FILE = 20e6;

/* ---- changed or not ------------------------------------------------------------------------- */

/** A string that is equal exactly when the settings are. */
function snapshot(state: State): string {
    return JSON.stringify(
        Object.keys(state)
            .sort()
            .map((key) => [key, state[key]]),
    );
}

function isDirty(): boolean {
    if (!app.chip) {
        return false;
    }
    const saved = app.project ? app.savedSnapshot : snapshot(chip().default_state);
    return snapshot(app.state) !== saved;
}

export function renderProjectName(): void {
    if (!app.chip) {
        return;
    }
    const name = byId('projName');
    name.textContent = app.project || 'Untitled';
    name.title = `Current project: ${name.textContent}`;
    name.classList.toggle('dirty', isDirty());
}

export function stateChanged(): void {
    renderProjectName();
    scheduleAutosave();
}

/* ---- autosave ------------------------------------------------------------------------------- */

interface Autosave {
    chip: string;
    body: { state: State; project: string | null };
}

let timer = 0;
/** What still has to be written; captured when scheduled. */
let pending: Autosave | null = null;

function scheduleAutosave(): void {
    clearTimeout(timer);
    // snapshot now: the chip may change before the timer fires
    pending = { chip: app.chipName, body: { state: { ...app.state }, project: app.project } };
    timer = window.setTimeout(() => {
        const save = pending!;
        pending = null;
        api('autosave/' + save.chip, 'PUT', save.body).catch(() => {
            // the next change tries again
        });
    }, AUTOSAVE_DELAY);
}

/* ---- restore, open, save -------------------------------------------------------------------- */

const warningText = (warnings: { id: string; msg: string }[]): string =>
    warnings.length
        ? ' (' + warnings.map((w) => (w.id ? `${w.id}: ${w.msg}` : w.msg)).join('; ') + ')'
        : '';

/** Called while loading a chip: use the given project, else the last session, else defaults. */
export async function restoreSettings(preset?: Project): Promise<void> {
    app.project = null;
    app.savedSnapshot = null;
    app.suggestedName = '';

    let source = preset;
    const restored = !preset;
    if (!source) {
        try {
            source = await api<Project>('autosave/' + app.chipName);
        } catch {
            return; // no earlier session
        }
    }

    // the API returns a full normalized state (not a delta)
    app.state = { ...source.state };
    app.project = source.project || null;

    if (app.project && !restored) {
        app.savedSnapshot = snapshot(app.state);
    } else if (app.project) {
        // autosave: compare with the project file on disk
        try {
            const project = await api<Project>('project/' + app.project);
            app.savedSnapshot = snapshot({ ...project.state });
        } catch {
            app.project = null;
        }
    }
    const warnings = warningText(source.warnings || []);
    setStatus(restored ? 'restored last session' + warnings : `opened ${app.project}${warnings}`);
}

/** Same chip: swap the values in place. */
function applySettings(name: string | null, state: State): void {
    app.project = name;
    app.suggestedName = '';
    app.savedSnapshot = name ? snapshot(state) : null;
    applyStateWithHighlight(state);
}

/** Ask before throwing away unsaved settings. */
export function guardDirty(next: () => void, cancel?: () => void): void {
    if (!isDirty()) {
        next();
        return;
    }
    openModal('Unsaved changes', (body) => {
        const name = app.project || 'Untitled';
        const question = `"${name}" has changes that are not saved to a project.`;
        body.appendChild(html('p', 'msg', question + ' Continue and discard them?'));

        const actions = html('div', 'acts');
        actions.append(
            button('Cancel', () => {
                closeModal();
                cancel?.();
            }),
            button(
                'Discard changes',
                () => {
                    closeModal();
                    next();
                },
                'danger',
            ),
        );
        body.appendChild(actions);
    });
}

async function saveProject(name: string): Promise<void> {
    const result = await api<SaveResult>('project/' + name, 'PUT', {
        chip: app.chipName,
        state: app.state,
    });
    app.project = name;
    app.savedSnapshot = snapshot(app.state);
    stateChanged();
    setStatus(`saved ${name}${warningText(result.warnings || [])}`);
}

async function openProject(name: string): Promise<void> {
    try {
        const project = await api<Project>('project/' + name);
        if (project.chip === app.chipName) {
            applySettings(project.name || null, project.state);
        } else {
            byId<HTMLSelectElement>('chipSel').value = project.chip;
            await loadChip(project.chip, { ...project, project: project.name });
        }
        setStatus(`opened ${name}${warningText(project.warnings || [])}`);
    } catch (e) {
        setStatus('open failed: ' + (e as Error).message, true);
    }
}

/* ---- files to give to others ---------------------------------------------------------------- */

/** The settings as they are now, saved or not. */
async function exportFile(): Promise<void> {
    const { text } = await api<{ text: string }>('project-export', 'POST', {
        chip: app.chipName,
        state: app.state,
    });
    saveFile(`${app.project || app.suggestedName || app.chipName}.json`, text);
}

/** A project name out of a file name; empty if nothing usable is left. */
function nameFrom(file: string): string {
    const name = file
        .replace(/\.[^.]*$/, '')
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/^[_-]+|_+$/g, '');
    return name.slice(0, 64);
}

/** What could not be taken from the file as it is. */
function showDifferences(file: string, warnings: Project['warnings']): void {
    openModal('Not everything fits', (body) => {
        const intro = `"${file}" was made for another version of this chip description. Check these:`;
        const list = html('ul', 'difflist');
        list.append(...warnings.map((w) => html('li', '', w.id ? `${w.id}: ${w.msg}` : w.msg)));
        const actions = html('div', 'acts');
        actions.append(button('Close', closeModal));
        body.append(html('p', 'msg', intro), list, actions);
    });
}

/** The settings of a file, without a name yet: no project here is overwritten by it. */
async function importFile(file: File): Promise<void> {
    if (file.size > MAX_FILE) {
        throw new Error('not a clockcfg project file');
    }
    const project = await api<Project>('project-import', 'POST', { text: await file.text() });
    closeModal();
    if (project.chip === app.chipName) {
        applySettings(null, project.state);
    } else {
        byId<HTMLSelectElement>('chipSel').value = project.chip;
        await loadChip(project.chip, project);
    }
    app.suggestedName = nameFrom(file.name);
    // the file may be gone the next time: keep the settings with the session
    stateChanged();
    setStatus(`opened ${file.name}: "Save as" keeps it as a project`);
    if (project.warnings.length) {
        showDifferences(file.name, project.warnings);
    }
}

/* ---- dialogs -------------------------------------------------------------------------------- */

function projectRow(project: ProjectInfo): HTMLElement {
    const row = html('div', 'row');
    const name = html('div', 'nm', project.name);
    const when = new Date(project.modified * 1000).toLocaleString();
    name.appendChild(html('small', '', `${project.chip} \u00b7 ${when}`));

    const open = button('Open', () => {
        closeModal();
        openProject(project.name);
    });

    // delete needs a second click
    let armed = false;
    const remove = button(
        'Delete',
        async () => {
            if (!armed) {
                armed = true;
                remove.textContent = 'Really?';
                setTimeout(() => {
                    armed = false;
                    remove.textContent = 'Delete';
                }, 3000);
                return;
            }
            try {
                await api('project/' + project.name, 'DELETE');
                if (app.project === project.name) {
                    app.project = null;
                    app.savedSnapshot = null;
                    stateChanged();
                }
                showOpenList();
            } catch (e) {
                setStatus('delete failed: ' + (e as Error).message, true);
            }
        },
        'danger',
    );

    row.append(name, open, remove);
    return row;
}

async function showOpenList(): Promise<void> {
    let list: ProjectInfo[];
    try {
        list = await api<ProjectInfo[]>('projects');
    } catch (e) {
        setStatus('list failed: ' + (e as Error).message, true);
        return;
    }
    list.sort((a, b) => b.modified - a.modified);

    openModal('Open project', (body) => {
        if (!list.length) {
            body.appendChild(html('p', 'msg', 'No saved projects yet. Use "Save as" first.'));
        }
        body.append(...list.map(projectRow));
        const message = html('p', 'msg bad');
        message.setAttribute('role', 'alert');
        const take = (files: FileList | null): void => {
            const file = files?.[0];
            if (file) {
                importFile(file).catch((e: Error) => {
                    message.textContent = `${file.name}: ${e.message}`;
                });
            }
        };
        const picker = html('input');
        picker.type = 'file';
        picker.accept = '.json';
        picker.hidden = true;
        picker.onchange = () => {
            take(picker.files);
            // the same file can be chosen again
            picker.value = '';
        };
        body.ondragover = (event) => event.preventDefault();
        body.ondrop = (event) => {
            event.preventDefault();
            take(event.dataTransfer?.files ?? null);
        };

        const actions = html('div', 'acts');
        const file = button('Open file\u2026', () => picker.click(), 'first');
        file.title = 'A project file from someone else; it can also be dropped here';
        actions.append(file, button('Close', closeModal));
        body.append(message, picker, actions);
    });
}

async function showSaveAs(): Promise<void> {
    let names: string[] = [];
    try {
        names = (await api<ProjectInfo[]>('projects')).map((p) => p.name);
    } catch {
        // without the list there is just no overwrite warning
    }

    openModal('Save project as', (body) => {
        const input = html('input');
        input.type = 'text';
        input.value = app.project || app.suggestedName;
        input.placeholder = 'name (letters, digits, _ -)';
        input.spellcheck = false;
        const message = html('p', 'msg', '');
        let confirmed = false;

        const complain = (text: string): void => {
            message.textContent = text;
            message.className = 'msg bad';
        };

        const save = button('Save', async () => {
            const name = input.value.trim();
            if (!PROJECT_NAME.test(name)) {
                complain('Use letters, digits, _ and - (max 64), starting with a letter or digit.');
                return;
            }
            if (names.includes(name) && name !== app.project && !confirmed) {
                confirmed = true;
                save.textContent = 'Overwrite';
                save.classList.add('danger');
                complain(`"${name}" already exists. Click again to overwrite.`);
                return;
            }
            try {
                await saveProject(name);
                closeModal();
            } catch (e) {
                complain('Save failed: ' + (e as Error).message);
            }
        });

        input.oninput = () => {
            confirmed = false;
            save.textContent = 'Save';
            save.classList.remove('danger');
            message.textContent = '';
            message.className = 'msg';
        };
        input.onkeydown = (event) => {
            if (event.key === 'Enter') {
                save.click();
            }
        };

        const actions = html('div', 'acts');
        const file = button(
            'Export file\u2026',
            () => {
                exportFile()
                    .then(closeModal)
                    .catch((e: Error) => complain('Export failed: ' + e.message));
            },
            'first',
        );
        file.title = 'Give these settings to someone else; "Open" reads the file';
        actions.append(file, button('Cancel', closeModal), save);
        body.append(input, message, actions);
    });
}

export function initProjects(): void {
    byId('openBtn').onclick = () => guardDirty(showOpenList);
    byId('saveAsBtn').onclick = showSaveAs;

    byId('saveProjBtn').onclick = async () => {
        if (!app.project) {
            showSaveAs();
            return;
        }
        try {
            await saveProject(app.project);
        } catch (e) {
            setStatus('save failed: ' + (e as Error).message, true);
        }
    };

    addEventListener('keydown', (event) => {
        if (event.ctrlKey && event.key === 's') {
            event.preventDefault();
            byId('saveProjBtn').click();
        }
    });
    // keep a change made just before closing: the window is going away, so wait for the write
    addEventListener('beforeunload', () => {
        if (pending) {
            window.clk.requestSync('PUT', 'autosave/' + pending.chip, pending.body);
        }
    });
}
