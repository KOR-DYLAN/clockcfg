/*
 * npm run build:addon [x64] [arm64] [linux-x64] [linux-arm64] [win32-x64] [win32-arm64] [all]
 *
 * The addon for each given system, or for the one of this Node, in native/build-<platform>-<arch>/.
 * A CPU alone stands for this system. Linux can make all of them, with cross compilers in the PATH.
 * node-gyp always works in native/build/ and empties it first, so the result is moved away.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const NATIVE = fileURLToPath(new URL('../native', import.meta.url));
/** The compiler for each CPU, as the installer of Visual Studio names it. */
const COMPONENTS = {
    x64: 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    arm64: 'Microsoft.VisualStudio.Component.VC.Tools.ARM64',
};

/** Prefixes of the cross compilers for Linux, by CPU, and the package of Debian with the first. */
const CROSS = {
    x64: { prefixes: ['x86_64-linux-gnu-'], from: 'g++-x86-64-linux-gnu' },
    arm64: {
        prefixes: ['aarch64-linux-gnu-', 'aarch64-none-linux-gnu-'],
        from: 'g++-aarch64-linux-gnu',
    },
};

/** Variables that make node-gyp use a cross compiler; it would silently take the one of this CPU. */
function crossCompiler(arch) {
    const { prefixes, from } = CROSS[arch];
    const inPath = (name) =>
        process.env.PATH.split(path.delimiter).some((dir) => fs.existsSync(path.join(dir, name)));
    const prefix = prefixes.find((p) => inPath(`${p}g++`));
    if (!prefix) {
        throw new Error(
            `no compiler for ${arch} in the PATH (${prefixes.map((p) => `${p}g++`).join(', ')}): ` +
                `sudo apt install ${from}`,
        );
    }
    return { CC: `${prefix}gcc`, CXX: `${prefix}g++`, AR: `${prefix}ar` };
}

/**
 * A Visual Studio that can compile for `arch`. node-gyp takes the first one with any C++ compiler,
 * also if that one is only for other CPUs.
 */
function findVisualStudio(arch) {
    const programs = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const vswhere = path.join(programs, 'Microsoft Visual Studio/Installer/vswhere.exe');
    if (!fs.existsSync(vswhere)) {
        return '';
    }
    const query = ['-latest', '-products', '*', '-requires', COMPONENTS[arch]];
    const args = [...query, '-property', 'installationPath', '-utf8'];
    const found = execFileSync(vswhere, args, { encoding: 'utf8' }).trim();
    if (!found) {
        throw new Error(
            `no Visual Studio with the C++ compiler for ${arch}: ` +
                `add ${COMPONENTS[arch]} in the Visual Studio Installer`,
        );
    }
    return found;
}

function build(arch) {
    const nodeGyp = process.env.npm_config_node_gyp;
    if (!nodeGyp) {
        throw new Error('run this with "npm run build:addon"');
    }
    const env = { ...process.env };
    // a choice of the user, or the command prompt of a Visual Studio, comes first
    if (process.platform === 'win32' && !env.npm_config_msvs_version && !env.VCINSTALLDIR) {
        const found = findVisualStudio(arch);
        if (found) {
            env.npm_config_msvs_version = found;
        }
    }
    if (process.platform === 'linux' && arch !== process.arch) {
        Object.assign(env, crossCompiler(arch));
    }
    const args = [nodeGyp, 'rebuild', '--directory', NATIVE, `--arch=${arch}`];
    execFileSync(process.execPath, args, { stdio: 'inherit', env });

    const name = `build-${process.platform}-${arch}`;
    const to = path.join(NATIVE, name);
    // a virus scanner may still have the new files open
    const patient = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
    fs.rmSync(to, patient);
    fs.cpSync(path.join(NATIVE, 'build'), to, { recursive: true });
    fs.rmSync(path.join(NATIVE, 'build'), patient);
    console.log(`native/${name}/Release/clk_sim_addon.node`);
}

/** What a word of the command line stands for, like "linux-x64". */
function platformsOf(word) {
    if (word === 'all') {
        const systems = process.platform === 'linux' ? ['linux', 'win32'] : [process.platform];
        return systems.flatMap((system) => Object.keys(COMPONENTS).map((a) => `${system}-${a}`));
    }
    return [word.includes('-') ? word : `${process.platform}-${word}`];
}

try {
    const words = process.argv.slice(2);
    for (const platform of new Set((words.length ? words : [process.arch]).flatMap(platformsOf))) {
        const [system, arch] = platform.split('-');
        if (!Object.hasOwn(COMPONENTS, arch) || !['linux', 'win32', 'darwin'].includes(system)) {
            throw new Error('usage: npm run build:addon [<cpu>] [<system>-<cpu>] [all]');
        }
        if (system === process.platform) {
            build(arch);
        } else if (system === 'win32') {
            const script = fileURLToPath(new URL('build-addon-win.sh', import.meta.url));
            execFileSync('sh', [script, arch], { stdio: 'inherit' });
        } else {
            throw new Error(`the addon for ${system} cannot be made on ${process.platform}`);
        }
    }
} catch (e) {
    console.error(e.message);
    process.exitCode = 1;
}
