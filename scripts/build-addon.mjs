/*
 * npm run build:addon [x64] [arm64]
 *
 * The addon for each given CPU, or for the one of this Node, in native/build-<platform>-<arch>/.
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

try {
    const wanted = process.argv.slice(2);
    if (wanted.some((arch) => !Object.hasOwn(COMPONENTS, arch))) {
        throw new Error('usage: npm run build:addon [x64] [arm64]');
    }
    new Set(wanted.length ? wanted : [process.arch]).forEach(build);
} catch (e) {
    console.error(e.message);
    process.exitCode = 1;
}
