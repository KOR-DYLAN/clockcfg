/*
 * npm run package [-- --no-chips]
 *
 * Makes an installable package (.deb) for Linux out of the Electron in node_modules, the compiled
 * application, and the chips and libraries of this machine. It runs without Node or the sources.
 * With --no-chips only the example chip is in it: the other one is not for everybody.
 */
import * as path from 'node:path';
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { CLK_SIM_PLATFORM, listClkSimTargets } from '../lib/clk-sim';
import { listChips } from '../lib/chip-loader';
import { ROOT } from '../lib/paths';
import { listChipPresets, loadPresetMeta, presetPath } from '../lib/sim-defaults';

const NAME = 'clockcfg';
const OUT = path.join(ROOT, 'release');
const ADDON = 'native/build/Release/clk_sim_addon.node';
const EXAMPLE = 'src/test/fixtures/model-chip';
/** Names of the architecture for Debian. */
const ARCHITECTURES: Record<string, string> = { x64: 'amd64', arm64: 'arm64' };
/** Texts of Chromium; the page itself is in English. */
const LOCALES = ['en-US.pak', 'ko.pak'];
/**
 * What Electron needs. The names of releases with a 64 bit time_t come first: there the old name of
 * libasound2 also stands for a replacement that Electron does not start with.
 */
const DEPENDS = [
    'libasound2t64 | libasound2',
    'libatspi2.0-0t64 | libatspi2.0-0',
    'libgbm1',
    'libgtk-3-0t64 | libgtk-3-0',
    'libnss3',
    'libxss1',
    'libxtst6',
    'xdg-utils',
];

function stop(message: string): never {
    throw new Error(message);
}

const versionOf = (text: string): number[] => text.split('.').map(Number);

/** The newest glibc a binary asks for. */
function glibcOf(files: string[]): string {
    const found = files.flatMap((file) =>
        [...fs.readFileSync(file, 'latin1').matchAll(/GLIBC_(\d+\.\d+)/g)].map((m) => m[1]),
    );
    const later = (a: string, b: string): number => {
        const [x, y] = [versionOf(a), versionOf(b)];
        return x[0] - y[0] || x[1] - y[1];
    };
    return found.sort(later).at(-1) ?? '2.0';
}

/** Packages in node_modules that the application needs when it runs. */
function runtimePackages(): string[] {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as {
        packages: Record<string, { dev?: boolean }>;
    };
    return Object.entries(lock.packages)
        .filter(([dir, { dev }]) => dir && !dev)
        .map(([dir]) => dir);
}

function sizeOf(dir: string): number {
    return fs
        .readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .map((name) => fs.lstatSync(path.join(dir, name)))
        .reduce((sum, entry) => sum + (entry.isFile() ? entry.size : 0), 0);
}

/** The application as Electron expects it in resources/app. */
function copyApplication(app: string, chips: string[], targets: string[]): void {
    const copy = (from: string, to = from): void => {
        fs.cpSync(path.join(ROOT, from), path.join(app, to), { recursive: true });
    };
    ['dist/node/main', 'dist/node/lib', 'dist/node/shared', 'dist/web', 'renderer', ADDON].forEach(
        (part) => copy(part),
    );
    runtimePackages().forEach((dir) => copy(dir));

    chips.forEach((name) => copy(`chips/${name}`));
    if (!chips.length) {
        copy(EXAMPLE, 'chips/' + path.basename(EXAMPLE));
    }
    for (const target of targets) {
        copy(`prebuilt/lib/${CLK_SIM_PLATFORM}/libclk_sim_${target}.so`);
        // its presets
        if (fs.existsSync(path.join(ROOT, 'chips/defaults', target))) {
            copy(`chips/defaults/${target}`);
            // and the logs they start from, which are elsewhere
            for (const preset of listChipPresets(ROOT, target)) {
                const log = loadPresetMeta(presetPath(ROOT, target, preset))?.summary_log;
                if (log && !fs.existsSync(path.join(ROOT, log))) {
                    stop(`preset "${preset}" of ${target}: ${log} is missing`);
                }
                if (log) {
                    copy(log);
                }
            }
        }
    }

    const { version, description, main } = JSON.parse(
        fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'),
    ) as Record<string, string>;
    const about = { name: NAME, version, description, main };
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(about, null, 4) + '\n');
}

function build(withChips: boolean): void {
    const architecture = ARCHITECTURES[process.arch];
    if (process.platform !== 'linux' || !architecture) {
        stop('packages can only be made on Linux (x64 or arm64)');
    }
    if (!fs.existsSync(path.join(ROOT, ADDON))) {
        stop(`${ADDON} is missing: run "npm run build" first`);
    }
    const chips = withChips ? listChips(path.join(ROOT, 'chips')) : [];
    const targets = withChips ? listClkSimTargets() : [];
    if (withChips && !chips.length) {
        stop('no chips in chips/: use --no-chips for a package with the example only');
    }

    fs.mkdirSync(OUT, { recursive: true });
    const stage = fs.mkdtempSync(path.join(OUT, '.stage-'));
    try {
        const home = path.join(stage, 'opt', NAME);
        const electron = path.join(ROOT, 'node_modules/electron/dist');
        fs.cpSync(electron, home, { recursive: true });
        fs.renameSync(path.join(home, 'electron'), path.join(home, NAME));
        // the start page of a bare Electron
        fs.rmSync(path.join(home, 'resources/default_app.asar'), { force: true });
        for (const file of fs.readdirSync(path.join(home, 'locales'))) {
            if (!LOCALES.includes(file)) {
                fs.rmSync(path.join(home, 'locales', file));
            }
        }
        const app = path.join(home, 'resources/app');
        copyApplication(app, chips, targets);

        const put = (from: string, to: string): void => {
            fs.mkdirSync(path.dirname(path.join(stage, to)), { recursive: true });
            fs.copyFileSync(path.join(ROOT, 'packaging', from), path.join(stage, to));
        };
        put('clockcfg.desktop', `usr/share/applications/${NAME}.desktop`);
        put('clockcfg.svg', `usr/share/icons/hicolor/scalable/apps/${NAME}.svg`);
        fs.mkdirSync(path.join(stage, 'usr/bin'));
        fs.symlinkSync(`/opt/${NAME}/${NAME}`, path.join(stage, 'usr/bin', NAME));

        // readable for every user whatever the umask of this one is
        execFileSync('chmod', ['-R', 'u=rwX,go=rX', stage]);
        // the sandbox of Chromium where users cannot make their own name spaces
        fs.chmodSync(path.join(home, 'chrome-sandbox'), 0o4755);

        const { version, description } = JSON.parse(
            fs.readFileSync(path.join(app, 'package.json'), 'utf8'),
        ) as Record<string, string>;
        const natives = [
            path.join(home, NAME),
            path.join(ROOT, ADDON),
            ...targets.map((t) =>
                path.join(app, `prebuilt/lib/${CLK_SIM_PLATFORM}/libclk_sim_${t}.so`),
            ),
        ];
        const control = [
            `Package: ${NAME}`,
            `Version: ${version}`,
            `Architecture: ${architecture}`,
            `Maintainer: ${NAME}`,
            `Installed-Size: ${Math.ceil(sizeOf(stage) / 1024)}`,
            `Depends: ${[`libc6 (>= ${glibcOf(natives)})`, ...DEPENDS].join(', ')}`,
            'Section: devel',
            'Priority: optional',
            `Description: ${description}`,
            '',
        ];
        fs.mkdirSync(path.join(stage, 'DEBIAN'), { mode: 0o755 });
        fs.writeFileSync(path.join(stage, 'DEBIAN/control'), control.join('\n'));

        const kind = withChips ? 'with-chips' : 'example-only';
        const file = path.join(OUT, `${NAME}_${version}_${architecture}_${kind}.deb`);
        execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '--build', stage, file], {
            stdio: ['ignore', 'ignore', 'inherit'],
        });
        const size = Math.round(fs.statSync(file).size / 1e6);
        console.log(`${path.relative(process.cwd(), file)} (${size} MB)`);
        if (withChips) {
            console.log(`Contains chips: ${chips.join(', ')}; libraries: ${targets.join(', ')}.`);
            console.log('Give it only to people who may have these.');
        } else {
            console.log('Contains the example chip only.');
        }
    } finally {
        fs.rmSync(stage, { recursive: true, force: true });
    }
}

try {
    const args = process.argv.slice(2);
    if (args.some((a) => a !== '--no-chips')) {
        stop('usage: npm run package [-- --no-chips]');
    }
    build(!args.length);
} catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
}
