/*
 * npm run package [<system>-<cpu>]... [all] [-- --no-chips]
 *
 * Makes a package that runs without Node or the sources for each given system: a .deb for linux-x64
 * and linux-arm64, a .zip to unpack anywhere for win32-x64 and win32-arm64. Linux makes all of them,
 * Windows only the .zip. A CPU alone stands for this system, or for Windows with --windows. In the
 * package are Electron, the compiled application, and the chips and libraries of this machine. With
 * --no-chips only the example chip is in it: the other one is not for everybody.
 */
import * as path from 'node:path';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { clkSimAddon, clkSimFileName, listClkSimTargets } from '../lib/clk-sim';
import { listChips, loadChip } from '../lib/chip-loader';
import { ROOT } from '../lib/paths';
import { listChipPresets, loadPresetMeta, presetPath } from '../lib/sim-defaults';

const NAME = 'clockcfg';
const TITLE = 'Clock Configuration';
const OUT = path.join(ROOT, 'release');
const ELECTRON = path.join(ROOT, 'node_modules/electron');
const EXAMPLE = 'src/test/fixtures/model-chip';
/** Names of the architecture for Debian. */
const ARCHITECTURES: Record<string, string> = { x64: 'amd64', arm64: 'arm64' };
const WINDOWS = ['win32-x64', 'win32-arm64'];
const PLATFORMS = ['linux-x64', 'linux-arm64', ...WINDOWS];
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

interface Contents {
    /** Names of chips; the example if there are none. */
    chips: string[];
    /** Targets with a library. */
    targets: string[];
    /** Node's names of the system the package is for, e.g. "linux-x64". */
    platform: string;
}

const libraryOf = (target: string, platform: string): string =>
    `prebuilt/lib/${platform}/${clkSimFileName(target, platform.split('-')[0])}`;

function contentsFor(platform: string, withChips: boolean): Contents {
    const chips = withChips ? listChips(path.join(ROOT, 'chips')) : [];
    const libraries = path.join(ROOT, 'prebuilt/lib', platform);
    const targets = withChips ? listClkSimTargets(libraries, platform.split('-')[0]) : [];
    if (withChips && !chips.length) {
        stop('no chips in chips/: use --no-chips for a package with the example only');
    }
    return { chips, targets, platform };
}

/** The application as Electron expects it in resources/app. */
function copyApplication(app: string, { chips, targets, platform }: Contents): void {
    const copy = (from: string, to = from): void => {
        fs.cpSync(path.join(ROOT, from), path.join(app, to), { recursive: true });
    };
    ['dist/node/main', 'dist/node/lib', 'dist/node/shared', 'dist/web', 'renderer'].forEach(
        (part) => copy(part),
    );
    copy(clkSimAddon(platform));
    runtimePackages().forEach((dir) => copy(dir));

    chips.forEach((name) => copy(`chips/${name}`));
    if (!chips.length) {
        copy(EXAMPLE, 'chips/' + path.basename(EXAMPLE));
    }
    for (const target of targets) {
        copy(libraryOf(target, platform));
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

    const { version, description, main } = about();
    const own = { name: NAME, version, description, main };
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify(own, null, 4) + '\n');
}

/** Runs `body` with a new directory beside the packages, and removes it afterwards. */
async function withStage<T>(body: (stage: string) => T | Promise<T>): Promise<T> {
    fs.mkdirSync(OUT, { recursive: true });
    const stage = fs.mkdtempSync(path.join(OUT, '.stage-'));
    try {
        return await body(stage);
    } finally {
        fs.rmSync(stage, { recursive: true, force: true });
    }
}

/** Electron in `home` becomes the application. */
function fillHome(home: string, contents: Contents, ending: string): string {
    fs.renameSync(path.join(home, 'electron' + ending), path.join(home, NAME + ending));
    // the start page of a bare Electron
    fs.rmSync(path.join(home, 'resources/default_app.asar'), { force: true });
    for (const file of fs.readdirSync(path.join(home, 'locales'))) {
        if (!LOCALES.includes(file)) {
            fs.rmSync(path.join(home, 'locales', file));
        }
    }
    const app = path.join(home, 'resources/app');
    copyApplication(app, contents);
    return app;
}

const about = (): Record<string, string> =>
    JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as Record<string, string>;

const fileFor = (system: string, { chips }: Contents, ending: string): string => {
    const kind = chips.length ? 'with-chips' : 'example-only';
    return path.join(OUT, `${NAME}_${about().version}_${system}_${kind}${ending}`);
};

/** `electron` is a .zip; without one it is the Electron in node_modules. */
function buildDeb(
    stage: string,
    contents: Contents,
    electron: string,
    architecture: string,
): string {
    const home = path.join(stage, 'opt', NAME);
    if (electron) {
        unpackZip(electron, home);
    } else {
        fs.cpSync(path.join(ELECTRON, 'dist'), home, { recursive: true });
    }
    const app = fillHome(home, contents, '');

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

    const { version, description } = about();
    const natives = [
        path.join(home, NAME),
        path.join(app, clkSimAddon(contents.platform)),
        ...contents.targets.map((t) => path.join(app, libraryOf(t, contents.platform))),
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

    const file = fileFor(architecture, contents, '.deb');
    execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '--build', stage, file], {
        stdio: ['ignore', 'ignore', 'inherit'],
    });
    return file;
}

/** The Electron for another system, of the version in node_modules; it is downloaded once. */
async function electronFor(platform: string): Promise<string> {
    const read = (name: string): Record<string, string> =>
        JSON.parse(fs.readFileSync(path.join(ELECTRON, name), 'utf8')) as Record<string, string>;
    const { version } = read('package.json');
    const name = `electron-v${version}-${platform}.zip`;
    const wanted = read('checksums.json')[name] ?? stop(`no checksum for ${name}`);
    const isWanted = (data: Buffer): boolean =>
        createHash('sha256').update(data).digest('hex') === wanted;

    const file = path.join(ROOT, 'node_modules/.cache', NAME, name);
    if (fs.existsSync(file) && isWanted(fs.readFileSync(file))) {
        return file;
    }
    const url = `https://github.com/electron/electron/releases/download/v${version}/${name}`;
    console.log(`Downloading ${url}`);
    const answer = await fetch(url);
    if (!answer.ok) {
        stop(`download failed: ${answer.status} ${answer.statusText}`);
    }
    const data = Buffer.from(await answer.arrayBuffer());
    if (!isWanted(data)) {
        stop(`${name}: wrong checksum`);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    return file;
}

/** Icon and names in the file, as Windows shows them, in place of the ones of Electron. */
async function brandProgram(file: string): Promise<void> {
    // an ES module; the types are only found by its main name
    const { load } = require('resedit/cjs') as { load(): Promise<typeof import('resedit')> };
    const { NtExecutable, NtExecutableResource, Data, Resource } = await load();
    const program = NtExecutable.from(fs.readFileSync(file));
    const resources = NtExecutableResource.from(program);

    const icon = Data.IconFile.from(fs.readFileSync(path.join(ROOT, 'packaging/clockcfg.ico')));
    const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
    if (!groups.length) {
        stop(`${path.basename(file)} has no icon to replace`);
    }
    // Windows takes the first one
    const { id, lang } = groups[0];
    const pictures = icon.icons.map((item) => item.data);
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, pictures);

    const { version } = about();
    const [info] = Resource.VersionInfo.fromEntries(resources.entries);
    const [language] = info?.getAllLanguagesForStringValues() ?? [];
    if (!language) {
        stop(`${path.basename(file)} has no version information to replace`);
    }
    info.setFileVersion(version, language.lang);
    info.setProductVersion(version, language.lang);
    info.setStringValues(language, {
        FileDescription: TITLE,
        ProductName: TITLE,
        CompanyName: NAME,
        InternalName: NAME,
        OriginalFilename: `${NAME}.exe`,
    });
    info.outputToResourceEntries(resources.entries);

    resources.outputResource(program);
    fs.writeFileSync(file, Buffer.from(program.generate()));
}

/** The tar of Windows, which also knows .zip; the one of Git may come first in the PATH. */
const windowsTar = (): string =>
    path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');

function unpackZip(file: string, to: string): void {
    fs.mkdirSync(to, { recursive: true });
    if (process.platform === 'win32') {
        execFileSync(windowsTar(), ['-xf', file, '-C', to]);
    } else {
        execFileSync('unzip', ['-q', file, '-d', to]);
    }
}

/** Packs the directory `name` in `parent`. */
function packZip(file: string, parent: string, name: string): void {
    if (process.platform === 'win32') {
        execFileSync(windowsTar(), ['--format=zip', '-cf', file, name], { cwd: parent });
    } else {
        execFileSync('zip', ['-q', '-r', '-X', file, name], { cwd: parent });
    }
}

async function buildZip(
    stage: string,
    contents: Contents,
    electron: string,
    arch: string,
): Promise<string> {
    const home = path.join(stage, NAME);
    unpackZip(electron, home);
    fillHome(home, contents, '.exe');
    await brandProgram(path.join(home, `${NAME}.exe`));
    const file = fileFor(`win-${arch}`, contents, '.zip');
    fs.rmSync(file, { force: true });
    packZip(file, stage, NAME);
    return file;
}

/** An addon that is older than its sources has other functions than the application expects. */
function checkAddon(addon: string, hint: string): void {
    const time = (file: string): number => fs.statSync(path.join(ROOT, file)).mtimeMs;
    if (!fs.existsSync(path.join(ROOT, addon))) {
        stop(`${addon} is missing: ${hint} first`);
    }
    if (time(addon) < time('native/clk_sim_addon.c')) {
        stop(`${addon} is older than its source: ${hint} first`);
    }
}

/** Names of chips whose library is not there for the system. */
function withoutLibrary({ chips, targets }: Contents): string[] {
    return chips.filter((name) => {
        const { driver } = loadChip(path.join(ROOT, 'chips'), name);
        return driver && !targets.includes(driver);
    });
}

async function build(platform: string, withChips: boolean): Promise<void> {
    const [system, arch] = platform.split('-');
    const contents = contentsFor(platform, withChips);
    const own = platform === `${process.platform}-${process.arch}` && system === 'linux';
    const electron = own ? '' : await electronFor(platform);
    const file = await withStage((stage) =>
        system === 'win32'
            ? buildZip(stage, contents, electron, arch)
            : buildDeb(stage, contents, electron, ARCHITECTURES[arch]),
    );

    const size = Math.round(fs.statSync(file).size / 1e6);
    console.log(`${path.relative(process.cwd(), file)} (${size} MB)`);
    if (withChips) {
        const libraries = contents.targets.join(', ') || 'none';
        console.log(`Contains chips: ${contents.chips.join(', ')}; libraries: ${libraries}.`);
        const missing = withoutLibrary(contents);
        if (missing.length) {
            console.log(
                `No library for ${platform}: ${missing.join(', ')}; the built-in model is used.`,
            );
        }
        console.log('Give it only to people who may have these.');
    } else {
        console.log('Contains the example chip only.');
    }
}

/** The systems the command line asks for. */
function platformsOf(words: string[], windows: boolean): string[] {
    const here = process.platform === 'win32' ? WINDOWS : PLATFORMS;
    const system = windows ? 'win32' : process.platform;
    // from Linux, Windows is x64 unless something else is asked for
    const usual = windows && process.platform !== 'win32' ? 'x64' : process.arch;
    const found = (words.length ? words : [usual]).flatMap((word) =>
        word === 'all' ? here : [word.includes('-') ? word : `${system}-${word}`],
    );
    for (const platform of found) {
        if (!PLATFORMS.includes(platform)) {
            stop(
                `no package for ${platform}\n` +
                    `usage: npm run package [${PLATFORMS.join('] [')}] [all] [-- --no-chips]`,
            );
        }
        if (platform.startsWith('linux-') && process.platform !== 'linux') {
            stop('a .deb can only be made on Linux');
        }
    }
    return [...new Set(found)];
}

async function main(args: string[]): Promise<void> {
    const flags = args.filter((a) => a.startsWith('--'));
    const unknown = flags.find((a) => a !== '--no-chips' && a !== '--windows');
    if (unknown) {
        stop(`unknown option ${unknown}`);
    }
    const words = args.filter((a) => !a.startsWith('--'));
    const platforms = platformsOf(words, flags.includes('--windows'));
    // all of them first: a package takes a while
    platforms.forEach((p) => checkAddon(clkSimAddon(p), `run "npm run build:addon ${p}"`));
    for (const platform of platforms) {
        await build(platform, !flags.includes('--no-chips'));
    }
}

main(process.argv.slice(2)).catch((e: Error) => {
    console.error(e.message);
    process.exitCode = 1;
});
