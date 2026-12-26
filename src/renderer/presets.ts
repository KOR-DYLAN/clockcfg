/*
 * Runtime chip default presets (`chips/defaults/<driver>/<preset>/`).
 */
import type { PresetApplyResult } from '../shared/types';
import { api } from './api.js';
import { applyStateWithHighlight } from './controller.js';
import { byId, option, setStatus } from './dom.js';
import { stateChanged } from './projects.js';
import { app, chip } from './store.js';

type DirtyGuard = (next: () => void, cancel?: () => void) => void;

function presetLabel(id: string, title?: string): string {
    return title && title !== id ? `${title} (${id})` : id;
}

export function syncPresetSelector(): void {
    const select = byId<HTMLSelectElement>('presetSel');
    const presets = chip().presets ?? [];
    select.replaceChildren(...presets.map((p) => option(p.id, presetLabel(p.id, p.title))));
    const active = app.presetId ?? chip().defaults_preset ?? presets[0]?.id ?? '';
    select.value = presets.some((p) => p.id === active) ? active : (presets[0]?.id ?? '');
    select.disabled = presets.length === 0;
    app.presetId = select.value || null;
}

/** Returns false (and says why) if the preset could not be applied; nothing changes then. */
async function applyPreset(id: string): Promise<boolean> {
    let result: PresetApplyResult;
    try {
        result = await api<PresetApplyResult>('preset', 'POST', {
            chip: app.chipName,
            preset: id,
            state: app.state,
        });
    } catch (e) {
        setStatus(`preset "${id}" failed: ${(e as Error).message}`, true);
        return false;
    }
    app.presetId = result.preset;
    applyStateWithHighlight(
        result.state,
        result.changes.map((c) => c.id),
    );
    const n = result.changes.length;
    setStatus(
        n
            ? `preset "${result.preset}": ${n} setting${n > 1 ? 's' : ''} updated`
            : `preset "${result.preset}" (no changes)`,
    );
    return true;
}

export function initPresets(guardDirty: DirtyGuard): void {
    const select = byId<HTMLSelectElement>('presetSel');
    select.onchange = () => {
        const id = select.value;
        if (!id || id === app.presetId) {
            return;
        }
        const revert = (): void => {
            select.value = app.presetId ?? chip().defaults_preset ?? select.value;
        };
        guardDirty(async () => {
            if (!(await applyPreset(id))) {
                revert();
            }
        }, revert);
    };

    byId('newBtn').onclick = () => {
        guardDirty(async () => {
            if (await applySelectedPreset()) {
                app.project = null;
                app.savedSnapshot = null;
                app.suggestedName = '';
                stateChanged();
            }
        });
    };
}

/** Apply the selected (or chip default) preset — used by New. */
async function applySelectedPreset(): Promise<boolean> {
    const select = byId<HTMLSelectElement>('presetSel');
    const id = select.value || chip().defaults_preset;
    if (!id || !(chip().presets ?? []).some((p) => p.id === id)) {
        applyStateWithHighlight({ ...chip().default_state }, []);
        setStatus('default settings');
        return true;
    }
    return applyPreset(id);
}
