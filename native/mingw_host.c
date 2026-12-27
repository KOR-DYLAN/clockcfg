/*
 * Only for the builds without Visual Studio: MinGW, and clang with the Windows SDK. See
 * scripts/build-addon.mjs and build-addon-win.sh; node-gyp does this its own way.
 *
 * The functions of Node-API are in the program that loads the addon: clockcfg.exe, electron.exe or
 * node.exe. An import table would have to name one of them, so the pointers that calls of imported
 * functions go through (__imp_<name>) are defined here and filled when the addon is loaded.
 */
#include <windows.h>

/* generated: HOST_FUNCTION(name) for every function the addon calls */
#define HOST_FUNCTION(name) FARPROC __imp_##name;
#include "host_functions.h"
#undef HOST_FUNCTION

BOOL WINAPI DllMain(HINSTANCE self, DWORD reason, LPVOID reserved) {
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        HMODULE host = GetModuleHandleW(NULL);
        DisableThreadLibraryCalls(self);
        /* without one of them the addon is not loaded, instead of crashing later */
#define HOST_FUNCTION(name)                                                                        \
    if (!(__imp_##name = GetProcAddress(host, #name))) {                                           \
        return FALSE;                                                                              \
    }
#include "host_functions.h"
#undef HOST_FUNCTION
    }
    return TRUE;
}
