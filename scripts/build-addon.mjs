/*
 * npm run build:addon [x64] [arm64] [linux-x64] [linux-arm64] [win32-x64] [win32-arm64] [all]
 *                     [msvc | clang-sdk | mingw]
 *
 * The addon for each given system, or for the one of this Node, in native/build-<platform>-<arch>/.
 * A CPU alone stands for this system. Linux can make all of them, with cross compilers in the PATH.
 * node-gyp always works in native/build/ and empties it first, so the result is moved away.
 *
 * Windows has three toolchains; without a word for one, the first that is installed is taken:
 *   msvc       Visual Studio or its Build Tools, with node-gyp
 *   clang-sdk  LLVM and the Windows SDK
 *   mingw      GCC or clang of MSYS2 or llvm-mingw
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

const TOOLCHAINS = ['msvc', 'clang-sdk', 'mingw'];
const WITHOUT_MSVC = 'clk_sim_addon.c mingw_host.c'.split(' ');
/** Names of the CPUs for compilers, and the environments of MSYS2 for them. */
const CPUS = {
    x64: { cpu: 'x86_64', msys2: ['ucrt64', 'clang64', 'mingw64'], pkg: 'ucrt-x86_64-gcc' },
    arm64: { cpu: 'aarch64', msys2: ['clangarm64'], pkg: 'clang-aarch64-clang' },
};

/** Prefixes of the cross compilers for Linux, by CPU, and the package of Debian with the first. */
const CROSS = {
    x64: { prefixes: ['x86_64-linux-gnu-'], from: 'g++-x86-64-linux-gnu' },
    arm64: {
        prefixes: ['aarch64-linux-gnu-', 'aarch64-none-linux-gnu-'],
        from: 'g++-aarch64-linux-gnu',
    },
};

/** The first of these programs, in the PATH or then in `dirs`. */
function findProgram(names, dirs = []) {
    return [...process.env.PATH.split(path.delimiter), ...dirs]
        .flatMap((dir) => names.map((name) => path.join(dir, name)))
        .find((file) => fs.existsSync(file));
}

/** Variables that make node-gyp use a cross compiler; it would silently take the one of this CPU. */
function crossCompiler(arch) {
    const { prefixes, from } = CROSS[arch];
    const prefix = prefixes.find((p) => findProgram([`${p}g++`]));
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
    return execFileSync(vswhere, args, { encoding: 'utf8' }).trim();
}

/** The newest Windows SDK for `arch`: its directories of headers and of libraries. */
function findWindowsSdk(arch) {
    const key = 'HKLM\\SOFTWARE\\Microsoft\\Windows Kits\\Installed Roots';
    let root;
    try {
        const args = ['query', key, '/v', 'KitsRoot10', '/reg:32'];
        const text = execFileSync('reg', args, { encoding: 'utf8', stdio: 'pipe' });
        root = /REG_SZ\s+(.+)/.exec(text)?.[1].trim();
    } catch {
        // no SDK was ever installed
    }
    if (!root || !fs.existsSync(path.join(root, 'Lib'))) {
        return undefined;
    }
    const numeric = new Intl.Collator('en', { numeric: true }).compare;
    const version = fs
        .readdirSync(path.join(root, 'Lib'))
        .filter(
            (v) =>
                fs.existsSync(path.join(root, 'Lib', v, 'um', arch, 'kernel32.lib')) &&
                fs.existsSync(path.join(root, 'Lib', v, 'ucrt', arch, 'ucrt.lib')) &&
                fs.existsSync(path.join(root, 'Include', v, 'um', 'windows.h')),
        )
        .sort(numeric)
        .at(-1);
    return (
        version && {
            include: ['ucrt', 'shared', 'um'].map((d) => path.join(root, 'Include', version, d)),
            lib: ['ucrt', 'um'].map((d) => path.join(root, 'Lib', version, d, arch)),
        }
    );
}

/** clang of LLVM with the Windows SDK. native/winsdk/ has what else the SDK takes from MSVC. */
function findClangSdk(arch) {
    const llvm = path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'LLVM', 'bin');
    // clang.exe of MSYS2 in the PATH is another one, without lld-link beside it
    const linker = findProgram(['lld-link.exe'], [llvm]);
    const clang = linker && path.join(path.dirname(linker), 'clang.exe');
    const sdk = findWindowsSdk(arch);
    if (!clang || !fs.existsSync(clang) || !sdk) {
        return undefined;
    }
    const system = [path.join(NATIVE, 'winsdk'), ...sdk.include];
    return {
        compiler: clang,
        args: [
            `--target=${CPUS[arch].cpu}-pc-windows-msvc`,
            ...['-nostdlibinc', '-ffreestanding', '-D_CRT_SECURE_NO_WARNINGS'],
            ...system.flatMap((dir) => ['-isystem', dir]),
            ...['-fuse-ld=lld', '-nostdlib', '-nostartfiles'],
            ...['-Xlinker', '/nodefaultlib', '-Xlinker', '/entry:DllMain', '-Xlinker', '/noimplib'],
            ...sdk.lib.map((dir) => `-L${dir}`),
        ],
        sources: ['winsdk/winsdk_rt.c'],
        libraries: ['-lucrt', '-lkernel32'],
    };
}

/** GCC or clang of MinGW-w64: in the PATH, or in MSYS2. */
function findMinGw(arch) {
    const { cpu, msys2 } = CPUS[arch];
    const roots = [process.env.MSYS2_ROOT, 'C:\\msys64', 'C:\\tools\\msys64'].filter(Boolean);
    const dirs = roots.flatMap((root) => msys2.map((name) => path.join(root, name, 'bin')));
    const names = ['gcc', 'clang'].map((name) => `${cpu}-w64-mingw32-${name}.exe`);
    const compiler = findProgram(names, dirs);
    return compiler && { compiler, args: ['-static', '-s'], sources: [], libraries: [] };
}

/** The directory of node_api.h; node-gyp downloads it once, which needs no compiler. */
function nodeHeaders(nodeGyp) {
    const cache = path.join(process.env.LOCALAPPDATA ?? NATIVE, 'node-gyp', 'Cache');
    const devdir = process.env.npm_config_devdir ?? cache;
    const args = [nodeGyp, 'install', '--ensure', `--devdir=${devdir}`];
    execFileSync(process.execPath, args, { stdio: 'inherit' });
    return path.join(devdir, process.version.slice(1), 'include', 'node');
}

/** The addon for Windows without Visual Studio, and so without node-gyp. */
function buildWithoutMsvc(nodeGyp, arch, { compiler, args, sources, libraries }) {
    const out = path.join(NATIVE, `build-win32-${arch}`, 'Release');
    fs.rmSync(path.dirname(out), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.mkdirSync(out, { recursive: true });
    // see mingw_host.c
    const code = fs.readFileSync(path.join(NATIVE, 'clk_sim_addon.c'), 'utf8');
    const functions = [...new Set(code.match(/\bnapi_[a-z0-9_]+(?=\()/g))].sort();
    const list = functions.map((name) => `HOST_FUNCTION(${name})\n`).join('');
    fs.writeFileSync(path.join(out, 'host_functions.h'), list);

    console.log(`Compiler: ${compiler}`);
    const all = [
        ...['-shared', '-O2', '-Wall', '-Wextra', ...args],
        ...['-DBUILDING_NODE_EXTENSION', '-DNODE_GYP_MODULE_NAME=clk_sim_addon'],
        ...['-isystem', nodeHeaders(nodeGyp), '-I../prebuilt/include', `-I${out}`],
        ...['-o', path.join(out, 'clk_sim_addon.node'), ...WITHOUT_MSVC, ...sources, ...libraries],
    ];
    // a compiler of MSYS2 loads DLLs from its own directory
    const PATH = path.dirname(compiler) + path.delimiter + process.env.PATH;
    execFileSync(compiler, all, { cwd: NATIVE, stdio: 'inherit', env: { ...process.env, PATH } });
    console.log(`native/build-win32-${arch}/Release/clk_sim_addon.node`);
}

/** Finds the toolchain for Windows and builds with it; `wanted` is empty for any. */
function buildOnWindows(nodeGyp, arch, wanted) {
    const isWanted = (name) => !wanted || wanted === name;
    if (isWanted('msvc')) {
        // a choice of the user, or the command prompt of a Visual Studio, comes first
        const isChosen = process.env.npm_config_msvs_version || process.env.VCINSTALLDIR;
        const found = isChosen ? '' : findVisualStudio(arch);
        if (isChosen || found) {
            buildWithNodeGyp(nodeGyp, arch, found && { npm_config_msvs_version: found });
            return;
        }
    }
    const tools =
        (isWanted('clang-sdk') && findClangSdk(arch)) || (isWanted('mingw') && findMinGw(arch));
    if (tools) {
        buildWithoutMsvc(nodeGyp, arch, tools);
        return;
    }
    const ways = {
        msvc: `Visual Studio or its Build Tools with ${COMPONENTS[arch]}`,
        'clang-sdk': 'winget install LLVM.LLVM Microsoft.WindowsSDK.10.0.26100',
        mingw:
            `in MSYS2 "pacman -S mingw-w64-${CPUS[arch].pkg}" (MSYS2_ROOT tells where it is), ` +
            'or winget install MartinStorsjo.LLVM-MinGW.UCRT',
    };
    const lines = TOOLCHAINS.filter(isWanted).map((name) => `  ${name}: ${ways[name]}`);
    throw new Error(`no C compiler for Windows on ${arch} found. Install:\n${lines.join('\n')}`);
}

function buildWithNodeGyp(nodeGyp, arch, variables) {
    const env = { ...process.env, ...variables };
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

function build(arch, toolchain) {
    const nodeGyp = process.env.npm_config_node_gyp;
    if (!nodeGyp) {
        throw new Error('run this with "npm run build:addon"');
    }
    if (process.platform === 'win32') {
        buildOnWindows(nodeGyp, arch, toolchain);
    } else {
        buildWithNodeGyp(nodeGyp, arch);
    }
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
    const args = process.argv.slice(2);
    const toolchains = args.filter((word) => TOOLCHAINS.includes(word));
    if (toolchains.length > 1 || (toolchains.length && process.platform !== 'win32')) {
        throw new Error(`one of ${TOOLCHAINS.join(', ')} can be chosen, and only on Windows`);
    }
    const words = args.filter((word) => !TOOLCHAINS.includes(word));
    for (const platform of new Set((words.length ? words : [process.arch]).flatMap(platformsOf))) {
        const [system, arch] = platform.split('-');
        if (!Object.hasOwn(COMPONENTS, arch) || !['linux', 'win32', 'darwin'].includes(system)) {
            throw new Error(
                'usage: npm run build:addon [<cpu>] [<system>-<cpu>] [all] ' +
                    `[${TOOLCHAINS.join(' | ')}]`,
            );
        }
        if (system === process.platform) {
            build(arch, toolchains[0]);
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
