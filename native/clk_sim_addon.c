/*
 * Node-API bridge to clk_sim chipset simulator libraries (prebuilt/include/clk_sim.h).
 * Loads libclk_sim_<target>.so / clk_sim_<target>.dll and exposes clk_sim_api_t to JavaScript.
 * Every status-returning operation returns [status, value].
 *
 * A clk_sim library keeps one global clock tree per process. The addon is loaded once per
 * process even when several threads (Electron main, backend worker) require it, so lock() and
 * unlock() serialise a whole configure-and-read sequence across those threads.
 */
#define NAPI_VERSION 8
#include <node_api.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "clk_sim.h"

#ifdef _WIN32
#include <windows.h>
static SRWLOCK sim_lock = SRWLOCK_INIT;
#define SIM_LOCK() AcquireSRWLockExclusive(&sim_lock)
#define SIM_UNLOCK() ReleaseSRWLockExclusive(&sim_lock)
#else
#include <dlfcn.h>
#include <pthread.h>
static pthread_mutex_t sim_lock = PTHREAD_MUTEX_INITIALIZER;
#define SIM_LOCK() pthread_mutex_lock(&sim_lock)
#define SIM_UNLOCK() pthread_mutex_unlock(&sim_lock)
#endif

#define NAME_MAX_LEN 256
#define MAX_PARENTS  64u
#define MAX_REG_WRITES 256u
#define REG_DETAIL_BUF 512u

#define THROW(env, msg)                                                                            \
    do {                                                                                           \
        napi_throw_error(env, 0, msg);                                                             \
        return NULL;                                                                               \
    } while (0)

static napi_value str_val(napi_env env, const char *s) {
    napi_value v;
    napi_create_string_utf8(env, s ? s : "", NAPI_AUTO_LENGTH, &v);
    return v;
}

static void set_u32(napi_env env, napi_value obj, const char *key, uint32_t v) {
    napi_value x;
    napi_create_uint32(env, v, &x);
    napi_set_named_property(env, obj, key, x);
}

static void set_i64(napi_env env, napi_value obj, const char *key, int64_t v) {
    napi_value x;
    napi_create_double(env, (double)v, &x);
    napi_set_named_property(env, obj, key, x);
}

static void set_str(napi_env env, napi_value obj, const char *key, const char *s) {
    napi_set_named_property(env, obj, key, str_val(env, s));
}

static void set_nullable_str(napi_env env, napi_value obj, const char *key, const char *s) {
    napi_value v;
    if (s) {
        v = str_val(env, s);
    } else {
        napi_get_null(env, &v);
    }
    napi_set_named_property(env, obj, key, v);
}

static napi_value result(napi_env env, int32_t status, napi_value value) {
    napi_value arr, s;
    napi_create_array_with_length(env, 2, &arr);
    napi_create_int32(env, status, &s);
    napi_set_element(env, arr, 0, s);
    if (!value) {
        napi_get_null(env, &value);
    }
    napi_set_element(env, arr, 1, value);
    return arr;
}

static double get_double(napi_env env, napi_value v) {
    double d = 0;
    napi_get_value_double(env, v, &d);
    return d;
}

static uint32_t get_u32(napi_env env, napi_value v) {
    uint32_t u = 0;
    napi_get_value_uint32(env, v, &u);
    return u;
}

static int64_t get_i64(napi_env env, napi_value v) {
    return (int64_t)get_double(env, v);
}

static double prop_double(napi_env env, napi_value obj, const char *key) {
    napi_value v;
    if (napi_get_named_property(env, obj, key, &v) != napi_ok) {
        return 0;
    }
    return get_double(env, v);
}

static uint32_t prop_u32(napi_env env, napi_value obj, const char *key) {
    napi_value v;
    if (napi_get_named_property(env, obj, key, &v) != napi_ok) {
        return 0;
    }
    return get_u32(env, v);
}

static const clk_sim_api_t *get_api(napi_env env, napi_value v) {
    void *p = 0;
    if (napi_get_value_external(env, v, &p) != napi_ok || !p) {
        return 0;
    }
    return (const clk_sim_api_t *)p;
}

#define NEED(api, fn)                                                                              \
    if (!(api)->fn)                                                                                \
    return result(env, CLK_SIM_NOTSUP, 0)

/* load(filePath, target, prefix) -> { handle, abi, expected, chipsetName } */
static napi_value load(napi_env env, napi_callback_info info) {
    size_t argc = 3, len = 0;
    napi_value argv[3], out, handle;
    char target[128];
    char prefix[64];
    char sym[208];
    const clk_sim_api_t *api;
    clk_sim_get_api_fn_t entry = 0;

    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    if (argc < 3) {
        THROW(env, "load(filePath, target, prefix) expects 3 arguments");
    }
    if (napi_get_value_string_utf8(env, argv[1], target, sizeof target, &len) != napi_ok || len == 0) {
        THROW(env, "target name expected");
    }
    if (napi_get_value_string_utf8(env, argv[2], prefix, sizeof prefix, &len) != napi_ok || len == 0) {
        THROW(env, "prefix expected");
    }
    snprintf(sym, sizeof sym, "%s_%s_get_api", prefix, target);

#ifdef _WIN32
    {
        char16_t file[4096];
        HMODULE lib;
        if (napi_get_value_string_utf16(env, argv[0], file, 4096, &len) != napi_ok) {
            THROW(env, "path expected");
        }
        lib = LoadLibraryW((const wchar_t *)file);
        if (!lib) {
            THROW(env, "cannot load library");
        }
        entry = (clk_sim_get_api_fn_t)(void *)GetProcAddress(lib, sym);
    }
#else
    {
        char file[4096];
        void *lib;
        if (napi_get_value_string_utf8(env, argv[0], file, sizeof file, &len) != napi_ok) {
            THROW(env, "path expected");
        }
        lib = dlopen(file, RTLD_NOW | RTLD_LOCAL);
        if (!lib) {
            const char *e = dlerror();
            THROW(env, e ? e : "cannot load library");
        }
        *(void **)&entry = dlsym(lib, sym);
    }
#endif
    if (!entry) {
        THROW(env, "entry point symbol not found");
    }
    api = entry();
    if (!api) {
        THROW(env, "get_api() returned NULL");
    }

    napi_create_object(env, &out);
    set_u32(env, out, "abi", api->abi_version);
    set_u32(env, out, "expected", CLK_SIM_ABI_VERSION);
    if (api->abi_version == CLK_SIM_ABI_VERSION) {
        set_str(env, out, "chipsetName", api->chipset_name);
        napi_create_external(env, (void *)api, 0, 0, &handle);
        napi_set_named_property(env, out, "handle", handle);
    }
    return out;
}

static napi_value sim_lock_fn(napi_env env, napi_callback_info info) {
    napi_value undef;
    (void)info;
    SIM_LOCK();
    napi_get_undefined(env, &undef);
    return undef;
}

static napi_value sim_unlock_fn(napi_env env, napi_callback_info info) {
    napi_value undef;
    (void)info;
    SIM_UNLOCK();
    napi_get_undefined(env, &undef);
    return undef;
}

static napi_value sim_init(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1], undef;
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 1 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "api handle expected");
    }
    if (api->init) {
        api->init();
    }
    napi_get_undefined(env, &undef);
    return undef;
}

static napi_value sim_deinit(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1], undef;
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 1 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "api handle expected");
    }
    if (api->deinit) {
        api->deinit();
    }
    napi_get_undefined(env, &undef);
    return undef;
}

static napi_value get_version(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1], obj;
    const clk_sim_api_t *api;
    clk_sim_version_t ver;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 1 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "api handle expected");
    }
    NEED(api, get_version);
    memset(&ver, 0, sizeof ver);
    rc = api->get_version(&ver);
    napi_create_object(env, &obj);
    set_u32(env, obj, "vendorId", ver.vendor_id);
    set_u32(env, obj, "moduleId", ver.module_id);
    set_u32(env, obj, "swMajor", ver.sw_major);
    set_u32(env, obj, "swMinor", ver.sw_minor);
    set_u32(env, obj, "swPatch", ver.sw_patch);
    return result(env, rc, obj);
}

static napi_value get_num_nodes(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1], v;
    const clk_sim_api_t *api;
    uint32_t count = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 1 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "api handle expected");
    }
    NEED(api, get_num_nodes);
    rc = api->get_num_nodes(&count);
    napi_create_uint32(env, count, &v);
    return result(env, rc, v);
}

static napi_value get_node_info(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], obj;
    const clk_sim_api_t *api;
    clk_sim_node_info_t ni;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, get_node_info);
    memset(&ni, 0, sizeof ni);
    rc = api->get_node_info(get_u32(env, argv[1]), &ni);
    napi_create_object(env, &obj);
    set_str(env, obj, "name", ni.name);
    set_u32(env, obj, "kind", ni.kind);
    set_u32(env, obj, "blockId", ni.block_id);
    set_u32(env, obj, "numParents", ni.num_parents);
    set_u32(env, obj, "pllFormat", ni.pll_format);
    set_u32(env, obj, "isReserved", ni.is_reserved);
    return result(env, rc, obj);
}

static napi_value find_node(napi_env env, napi_callback_info info) {
    size_t argc = 2, len = 0;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    char name[NAME_MAX_LEN];
    uint32_t node_id = CLK_SIM_NO_NODE;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api || napi_get_value_string_utf8(env, argv[1], name, sizeof name, &len) != napi_ok) {
        THROW(env, "bad call");
    }
    NEED(api, find_node);
    rc = api->find_node(name, &node_id);
    napi_create_uint32(env, node_id, &v);
    return result(env, rc, v);
}

static napi_value determine_rate(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4], obj;
    const clk_sim_api_t *api;
    clk_sim_rate_req_t req;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 4 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, determine_rate);
    memset(&req, 0, sizeof req);
    req.rate = (int64_t)prop_double(env, argv[3], "rate");
    req.min_rate = (int64_t)prop_double(env, argv[3], "minRate");
    req.max_rate = (int64_t)prop_double(env, argv[3], "maxRate");
    req.best_parent_id = CLK_SIM_NO_NODE;
    rc = api->determine_rate(get_u32(env, argv[1]), get_u32(env, argv[2]), &req);
    napi_create_object(env, &obj);
    set_i64(env, obj, "rate", req.rate);
    set_i64(env, obj, "minRate", req.min_rate);
    set_i64(env, obj, "maxRate", req.max_rate);
    set_u32(env, obj, "bestParentId", req.best_parent_id);
    set_i64(env, obj, "bestParentRate", req.best_parent_rate);
    return result(env, rc, obj);
}

static napi_value set_rate(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 4 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, set_rate);
    return result(env, api->set_rate(get_u32(env, argv[1]), get_i64(env, argv[2]), get_u32(env, argv[3])), 0);
}

static napi_value parent_to_rate_flags(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3], v;
    const clk_sim_api_t *api;
    uint32_t flags = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, parent_to_rate_flags);
    rc = api->parent_to_rate_flags(get_u32(env, argv[1]), get_u32(env, argv[2]), &flags);
    napi_create_uint32(env, flags, &v);
    return result(env, rc, v);
}

static napi_value get_rate(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    int64_t hz = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, get_rate);
    rc = api->get_rate(get_u32(env, argv[1]), &hz);
    napi_create_double(env, (double)hz, &v);
    return result(env, rc, v);
}

static napi_value set_parent(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, set_parent);
    return result(env, api->set_parent(get_u32(env, argv[1]), get_u32(env, argv[2])), 0);
}

static napi_value get_parent(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    uint32_t parent_id = CLK_SIM_NO_NODE;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, get_parent);
    rc = api->get_parent(get_u32(env, argv[1]), &parent_id);
    napi_create_uint32(env, parent_id, &v);
    return result(env, rc, v);
}

static napi_value get_possible_parents(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], arr, elem;
    const clk_sim_api_t *api;
    uint32_t ids[MAX_PARENTS];
    uint32_t count = 0, i;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, get_possible_parents);
    rc = api->get_possible_parents(get_u32(env, argv[1]), ids, MAX_PARENTS, &count);
    if (count > MAX_PARENTS) {
        count = MAX_PARENTS;
    }
    napi_create_array_with_length(env, count, &arr);
    for (i = 0; i < count; ++i) {
        napi_create_uint32(env, ids[i], &elem);
        napi_set_element(env, arr, i, elem);
    }
    return result(env, rc, arr);
}

static napi_value set_enable(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    const clk_sim_api_t *api;
    bool en = false;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, set_enable);
    napi_get_value_bool(env, argv[2], &en);
    return result(env, api->set_enable(get_u32(env, argv[1]), en ? 1u : 0u), 0);
}

static napi_value get_enable(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    uint8_t en = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, get_enable);
    rc = api->get_enable(get_u32(env, argv[1]), &en);
    napi_get_boolean(env, en != 0, &v);
    return result(env, rc, v);
}

static napi_value pll_set_config(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    const clk_sim_api_t *api;
    clk_sim_pll_config_t cfg;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, pll_set_config);
    memset(&cfg, 0, sizeof cfg);
    cfg.format = prop_u32(env, argv[2], "format");
    if (cfg.format == CLK_SIM_PLL_TYPE_A) {
        cfg.u.type_a.mult = (int64_t)prop_double(env, argv[2], "mult");
        cfg.u.type_a.indiv = (int64_t)prop_double(env, argv[2], "indiv");
        cfg.u.type_a.outshift = (int64_t)prop_double(env, argv[2], "outshift");
        cfg.u.type_a.bypass = (uint8_t)prop_u32(env, argv[2], "bypass");
        cfg.u.type_a.select = (uint8_t)prop_u32(env, argv[2], "select");
    } else if (cfg.format == CLK_SIM_PLL_TYPE_B) {
        cfg.u.type_b.mult = (int64_t)prop_double(env, argv[2], "mult");
        cfg.u.type_b.indiv = (int64_t)prop_double(env, argv[2], "indiv");
        cfg.u.type_b.outshift = (int64_t)prop_double(env, argv[2], "outshift");
        cfg.u.type_b.fine = (int64_t)prop_double(env, argv[2], "fine");
        cfg.u.type_b.bypass = (uint8_t)prop_u32(env, argv[2], "bypass");
        cfg.u.type_b.select = (uint8_t)prop_u32(env, argv[2], "select");
        cfg.u.type_b.spread_en = (uint8_t)prop_u32(env, argv[2], "spreadEn");
        cfg.u.type_b.spread_mode = (uint8_t)prop_u32(env, argv[2], "spreadMode");
        cfg.u.type_b.spread_freq = (uint8_t)prop_u32(env, argv[2], "spreadFreq");
        cfg.u.type_b.spread_rate = (uint8_t)prop_u32(env, argv[2], "spreadRate");
    } else if (cfg.format == CLK_SIM_PLL_TYPE_C) {
        cfg.u.type_c.mult = (int64_t)prop_double(env, argv[2], "mult");
        cfg.u.type_c.indiv = (int64_t)prop_double(env, argv[2], "indiv");
        cfg.u.type_c.outdiv1 = (int64_t)prop_double(env, argv[2], "outdiv1");
        cfg.u.type_c.outdiv2 = (int64_t)prop_double(env, argv[2], "outdiv2");
        cfg.u.type_c.frac = (int64_t)prop_double(env, argv[2], "frac");
        cfg.u.type_c.bypass = (uint8_t)prop_u32(env, argv[2], "bypass");
        cfg.u.type_c.select = (uint8_t)prop_u32(env, argv[2], "select");
        cfg.u.type_c.spread_en = (uint8_t)prop_u32(env, argv[2], "spreadEn");
        cfg.u.type_c.spread_mode = (uint8_t)prop_u32(env, argv[2], "spreadMode");
        cfg.u.type_c.spread_freq = (uint8_t)prop_u32(env, argv[2], "spreadFreq");
        cfg.u.type_c.spread_rate = (uint8_t)prop_u32(env, argv[2], "spreadRate");
    }
    return result(env, api->pll_set_config(get_u32(env, argv[1]), &cfg), 0);
}

static napi_value pll_get_config(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], obj;
    const clk_sim_api_t *api;
    clk_sim_pll_config_t cfg;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, pll_get_config);
    memset(&cfg, 0, sizeof cfg);
    rc = api->pll_get_config(get_u32(env, argv[1]), &cfg);
    napi_create_object(env, &obj);
    set_u32(env, obj, "format", cfg.format);
    if (cfg.format == CLK_SIM_PLL_TYPE_A) {
        set_i64(env, obj, "mult", cfg.u.type_a.mult);
        set_i64(env, obj, "indiv", cfg.u.type_a.indiv);
        set_i64(env, obj, "outshift", cfg.u.type_a.outshift);
        set_u32(env, obj, "bypass", cfg.u.type_a.bypass);
        set_u32(env, obj, "select", cfg.u.type_a.select);
    } else if (cfg.format == CLK_SIM_PLL_TYPE_B) {
        set_i64(env, obj, "mult", cfg.u.type_b.mult);
        set_i64(env, obj, "indiv", cfg.u.type_b.indiv);
        set_i64(env, obj, "outshift", cfg.u.type_b.outshift);
        set_i64(env, obj, "fine", cfg.u.type_b.fine);
        set_u32(env, obj, "bypass", cfg.u.type_b.bypass);
        set_u32(env, obj, "select", cfg.u.type_b.select);
        set_u32(env, obj, "spreadEn", cfg.u.type_b.spread_en);
        set_u32(env, obj, "spreadMode", cfg.u.type_b.spread_mode);
        set_u32(env, obj, "spreadFreq", cfg.u.type_b.spread_freq);
        set_u32(env, obj, "spreadRate", cfg.u.type_b.spread_rate);
    } else if (cfg.format == CLK_SIM_PLL_TYPE_C) {
        set_i64(env, obj, "mult", cfg.u.type_c.mult);
        set_i64(env, obj, "indiv", cfg.u.type_c.indiv);
        set_i64(env, obj, "outdiv1", cfg.u.type_c.outdiv1);
        set_i64(env, obj, "outdiv2", cfg.u.type_c.outdiv2);
        set_i64(env, obj, "frac", cfg.u.type_c.frac);
        set_u32(env, obj, "bypass", cfg.u.type_c.bypass);
        set_u32(env, obj, "select", cfg.u.type_c.select);
        set_u32(env, obj, "spreadEn", cfg.u.type_c.spread_en);
        set_u32(env, obj, "spreadMode", cfg.u.type_c.spread_mode);
        set_u32(env, obj, "spreadFreq", cfg.u.type_c.spread_freq);
        set_u32(env, obj, "spreadRate", cfg.u.type_c.spread_rate);
    }
    return result(env, rc, obj);
}

static napi_value pll_set_spread(napi_env env, napi_callback_info info) {
    size_t argc = 5;
    napi_value argv[5];
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 5 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, pll_set_spread);
    return result(env,
                  api->pll_set_spread(get_u32(env, argv[1]), get_u32(env, argv[2]),
                                    get_u32(env, argv[3]), get_u32(env, argv[4])),
                  0);
}

static napi_value pll_get_min_rate(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    int64_t hz = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, pll_get_min_rate);
    rc = api->pll_get_min_rate(get_u32(env, argv[1]), &hz);
    napi_create_double(env, (double)hz, &v);
    return result(env, rc, v);
}

static napi_value pll_get_max_rate(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    int64_t hz = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, pll_get_max_rate);
    rc = api->pll_get_max_rate(get_u32(env, argv[1]), &hz);
    napi_create_double(env, (double)hz, &v);
    return result(env, rc, v);
}

static napi_value mux_set_value(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, mux_set_value);
    return result(env, api->mux_set_value(get_u32(env, argv[1]), get_u32(env, argv[2])), 0);
}

static napi_value mux_get_value(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    uint32_t val = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, mux_get_value);
    rc = api->mux_get_value(get_u32(env, argv[1]), &val);
    napi_create_uint32(env, val, &v);
    return result(env, rc, v);
}

static napi_value div_set_value(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, div_set_value);
    return result(env, api->div_set_value(get_u32(env, argv[1]), get_u32(env, argv[2])), 0);
}

static napi_value div_get_value(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    uint32_t val = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, div_get_value);
    rc = api->div_get_value(get_u32(env, argv[1]), &val);
    napi_create_uint32(env, val, &v);
    return result(env, rc, v);
}

static napi_value gate_set_enable(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    const clk_sim_api_t *api;
    bool en = false;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, gate_set_enable);
    napi_get_value_bool(env, argv[2], &en);
    return result(env, api->gate_set_enable(get_u32(env, argv[1]), en ? 1u : 0u), 0);
}

static napi_value gate_get_enable(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    uint8_t en = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, gate_get_enable);
    rc = api->gate_get_enable(get_u32(env, argv[1]), &en);
    napi_get_boolean(env, en != 0, &v);
    return result(env, rc, v);
}

static napi_value get_sfr_block_info(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], obj;
    const clk_sim_api_t *api;
    clk_sim_sfr_block_info_t bi;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, get_sfr_block_info);
    memset(&bi, 0, sizeof bi);
    rc = api->get_sfr_block_info(get_u32(env, argv[1]), &bi);
    napi_create_object(env, &obj);
    set_str(env, obj, "alias", bi.alias);
    set_str(env, obj, "title", bi.title);
    set_str(env, obj, "regMapName", bi.reg_map_name);
    return result(env, rc, obj);
}

static napi_value get_mmio_path_info(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], obj;
    const clk_sim_api_t *api;
    clk_sim_mmio_path_info_t pi;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, get_mmio_path_info);
    memset(&pi, 0, sizeof pi);
    rc = api->get_mmio_path_info(get_u32(env, argv[1]), &pi);
    napi_create_object(env, &obj);
    set_str(env, obj, "name", pi.name);
    set_nullable_str(env, obj, "alias", pi.alias);
    return result(env, rc, obj);
}

static napi_value get_sfr_size(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2], v;
    const clk_sim_api_t *api;
    uint32_t sz = 0;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, get_sfr_size);
    rc = api->get_sfr_size(get_u32(env, argv[1]), &sz);
    napi_create_uint32(env, sz, &v);
    return result(env, rc, v);
}

static napi_value write_sfr(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 4 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, write_sfr);
    return result(env,
                  api->write_sfr(get_u32(env, argv[1]), get_u32(env, argv[2]), get_u32(env, argv[3])),
                  0);
}

static napi_value setup_clock(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3], v;
    const clk_sim_api_t *api;
    uint32_t pll_id = CLK_SIM_NO_NODE;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, setup_clock);
    rc = api->setup_clock(get_u32(env, argv[1]), get_i64(env, argv[2]), &pll_id);
    napi_create_uint32(env, pll_id, &v);
    return result(env, rc, v);
}

static napi_value setup_pll_then_leaf(napi_env env, napi_callback_info info) {
    size_t argc = 5;
    napi_value argv[5];
    const clk_sim_api_t *api;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 5 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, setup_pll_then_leaf);
    return result(env,
                  api->setup_pll_then_leaf(get_u32(env, argv[1]), get_i64(env, argv[2]),
                                           get_u32(env, argv[3]), get_i64(env, argv[4])),
                  0);
}

static napi_value dump_node_regs(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3], arr, item;
    const clk_sim_api_t *api;
    clk_sim_reg_write_t writes[MAX_REG_WRITES];
    uint32_t count = 0, i;
    int32_t rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 3 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    NEED(api, dump_node_regs);
    memset(writes, 0, sizeof writes);
    rc = api->dump_node_regs(get_u32(env, argv[1]), get_u32(env, argv[2]), writes, MAX_REG_WRITES,
                             &count);
    if (count > MAX_REG_WRITES) {
        count = MAX_REG_WRITES;
    }
    napi_create_array_with_length(env, count, &arr);
    for (i = 0; i < count; ++i) {
        char detail[REG_DETAIL_BUF] = {0};
        napi_create_object(env, &item);
        set_u32(env, item, "nodeId", writes[i].node_id);
        set_u32(env, item, "blockId", writes[i].block_id);
        set_u32(env, item, "physAddr", writes[i].phys_addr);
        set_u32(env, item, "offset", writes[i].offset);
        set_u32(env, item, "value", writes[i].value);
        set_str(env, item, "clockName", writes[i].clock_name);
        set_str(env, item, "regName", writes[i].reg_name);
        if (api->format_reg_detail &&
            api->format_reg_detail(&writes[i], detail, sizeof detail) == CLK_SIM_OK) {
            set_str(env, item, "detail", detail);
        } else {
            set_str(env, item, "detail", "");
        }
        napi_set_element(env, arr, i, item);
    }
    return result(env, rc, arr);
}

static napi_value status_string(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    const clk_sim_api_t *api;
    int32_t st = 0;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    api = argc >= 2 ? get_api(env, argv[0]) : 0;
    if (!api) {
        THROW(env, "bad call");
    }
    napi_get_value_int32(env, argv[1], &st);
    return str_val(env, api->status_string ? api->status_string(st) : "");
}

static napi_value init(napi_env env, napi_value exports) {
    static const struct {
        const char *name;
        napi_callback fn;
    } fns[] = {{"load", load},
               {"lock", sim_lock_fn},
               {"unlock", sim_unlock_fn},
               {"init", sim_init},
               {"deinit", sim_deinit},
               {"getVersion", get_version},
               {"getNumNodes", get_num_nodes},
               {"getNodeInfo", get_node_info},
               {"findNode", find_node},
               {"determineRate", determine_rate},
               {"setRate", set_rate},
               {"parentToRateFlags", parent_to_rate_flags},
               {"getRate", get_rate},
               {"setParent", set_parent},
               {"getParent", get_parent},
               {"getPossibleParents", get_possible_parents},
               {"setEnable", set_enable},
               {"getEnable", get_enable},
               {"pllSetConfig", pll_set_config},
               {"pllGetConfig", pll_get_config},
               {"pllSetSpread", pll_set_spread},
               {"pllGetMinRate", pll_get_min_rate},
               {"pllGetMaxRate", pll_get_max_rate},
               {"muxSetValue", mux_set_value},
               {"muxGetValue", mux_get_value},
               {"divSetValue", div_set_value},
               {"divGetValue", div_get_value},
               {"gateSetEnable", gate_set_enable},
               {"gateGetEnable", gate_get_enable},
               {"getSfrBlockInfo", get_sfr_block_info},
               {"getMmioPathInfo", get_mmio_path_info},
               {"getSfrSize", get_sfr_size},
               {"writeSfr", write_sfr},
               {"setupClock", setup_clock},
               {"setupPllThenLeaf", setup_pll_then_leaf},
               {"dumpNodeRegs", dump_node_regs},
               {"statusString", status_string}};

    size_t i;
    for (i = 0; i < sizeof fns / sizeof fns[0]; ++i) {
        napi_value f;
        napi_create_function(env, fns[i].name, NAPI_AUTO_LENGTH, fns[i].fn, 0, &f);
        napi_set_named_property(env, exports, fns[i].name, f);
    }
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
