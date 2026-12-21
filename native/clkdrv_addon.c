/*
 * Node-API bridge to chipset drivers (include/clkdrv/clkdrv.h): loads a driver library and
 * exposes its clkdrv_ops to JavaScript one to one. All logic lives in src/lib/driver.ts.
 * Every operation returns [status, value].
 */
#define NAPI_VERSION 8
#include <node_api.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "clkdrv/clkdrv.h"

#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#endif

#define ID_MAX 256
#define THROW(env, msg)                                                                            \
    do {                                                                                           \
        napi_throw_error(env, 0, msg);                                                             \
        return NULL;                                                                               \
    } while (0)

typedef struct {
    const clkdrv_ops *ops;
    clkdrv_ctx *ctx;
} session;

static void set_u32(napi_env env, napi_value obj, const char *key, uint32_t v) {
    napi_value x;
    napi_create_uint32(env, v, &x);
    napi_set_named_property(env, obj, key, x);
}

static napi_value str(napi_env env, const char *s) {
    napi_value v;
    napi_create_string_utf8(env, s ? s : "", NAPI_AUTO_LENGTH, &v);
    return v;
}

static napi_value result(napi_env env, int status, napi_value value) {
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

static double prop_double(napi_env env, napi_value obj, const char *key) {
    napi_value v;
    if (napi_get_named_property(env, obj, key, &v) != napi_ok) {
        return 0;
    }
    return get_double(env, v);
}

static uint32_t to_u32(double d) {
    return d > 0 && d <= 4294967295.0 ? (uint32_t)d : 0;
}

static uint64_t to_u64(double d) {
    return d > 0 && d < 1.8e19 ? (uint64_t)d : 0;
}

/* load(path) -> { handle, abi, name }. Libraries stay loaded until the process ends. */
static napi_value load(napi_env env, napi_callback_info info) {
    size_t argc = 1, len = 0;
    napi_value argv[1], out, handle;
    const clkdrv_ops *ops;
    clkdrv_get_ops_fn entry;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
#ifdef _WIN32
    {
        static char16_t file[4096];
        HMODULE lib;
        if (napi_get_value_string_utf16(env, argv[0], file, 4096, &len) != napi_ok) {
            THROW(env, "path expected");
        }
        lib = LoadLibraryW((const wchar_t *)file);
        if (!lib) {
            THROW(env, "cannot load library");
        }
        entry = (clkdrv_get_ops_fn)(void *)GetProcAddress(lib, "clkdrv_get_ops");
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
        *(void **)&entry = dlsym(lib, "clkdrv_get_ops");
    }
#endif
    if (!entry) {
        THROW(env, "no clkdrv_get_ops() entry point");
    }
    ops = entry();
    if (!ops) {
        THROW(env, "clkdrv_get_ops() returned NULL");
    }
    napi_create_object(env, &out);
    set_u32(env, out, "abi", ops->abi_version);
    set_u32(env, out, "expected", CLKDRV_ABI_VERSION);
    if (ops->abi_version == CLKDRV_ABI_VERSION) { /* the other fields are only valid for our ABI */
        napi_set_named_property(env, out, "name", str(env, ops->name));
        napi_create_external(env, (void *)ops, 0, 0, &handle);
        napi_set_named_property(env, out, "handle", handle);
    }
    return out;
}

static void destroy_session(napi_env env, void *data, void *hint) {
    session *s = (session *)data;
    (void)env;
    (void)hint;
    if (s->ctx) {
        s->ops->destroy(s->ctx);
    }
    free(s);
}

/* create(handle) -> [status, session] */
static napi_value create(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1], out;
    void *p = 0;
    session *s;
    int rc;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    if (napi_get_value_external(env, argv[0], &p) != napi_ok || !p) {
        THROW(env, "driver handle expected");
    }
    s = (session *)calloc(1, sizeof *s);
    if (!s) {
        THROW(env, "out of memory");
    }
    s->ops = (const clkdrv_ops *)p;
    if (!s->ops->create || !s->ops->destroy) {
        free(s);
        THROW(env, "create() and destroy() are required");
    }
    rc = s->ops->create(0, &s->ctx);
    if (rc != CLKDRV_OK || !s->ctx) {
        free(s);
        return result(env, rc ? rc : CLKDRV_EIO, 0);
    }
    napi_create_external(env, s, destroy_session, 0, &out);
    return result(env, CLKDRV_OK, out);
}

/* Common head of every operation: (session, id, [argument]). */
static session *args(napi_env env, napi_callback_info info, char *id, napi_value *arg) {
    size_t argc = 3, len = 0;
    napi_value argv[3];
    void *p = 0;
    napi_get_cb_info(env, info, &argc, argv, 0, 0);
    if (argc < 1 || napi_get_value_external(env, argv[0], &p) != napi_ok || !p) {
        return 0;
    }
    if (id && (argc < 2 || napi_get_value_string_utf8(env, argv[1], id, ID_MAX, &len) != napi_ok)) {
        return 0;
    }
    if (arg) {
        *arg = argv[2];
    }
    return (session *)p;
}

#define HEAD(arg)                                                                                  \
    char id[ID_MAX];                                                                               \
    session *s = args(env, info, id, arg);                                                         \
    if (!s)                                                                                        \
    THROW(env, "bad driver call")
#define NEED(fn)                                                                                   \
    if (!s->ops->fn)                                                                               \
    return result(env, CLKDRV_ENOTSUP, 0)

static napi_value set_rate(napi_env env, napi_callback_info info) {
    napi_value a;
    HEAD(&a);
    NEED(set_rate);
    return result(env, s->ops->set_rate(s->ctx, id, to_u64(get_double(env, a))), 0);
}

static napi_value get_rate(napi_env env, napi_callback_info info) {
    uint64_t hz = 0;
    napi_value v;
    int rc;
    HEAD(0);
    NEED(get_rate);
    rc = s->ops->get_rate(s->ctx, id, &hz);
    napi_create_double(env, (double)hz, &v);
    return result(env, rc, v);
}

static napi_value determine_rate(napi_env env, napi_callback_info info) {
    clkdrv_rate_req req;
    napi_value a, v;
    int rc;
    HEAD(&a);
    NEED(determine_rate);
    req.rate = to_u64(prop_double(env, a, "rate"));
    req.min_rate = to_u64(prop_double(env, a, "min"));
    req.max_rate = to_u64(prop_double(env, a, "max"));
    rc = s->ops->determine_rate(s->ctx, id, &req);
    napi_create_double(env, (double)req.rate, &v);
    return result(env, rc, v);
}

static napi_value gate_enable(napi_env env, napi_callback_info info) {
    HEAD(0);
    NEED(gate_enable);
    return result(env, s->ops->gate_enable(s->ctx, id), 0);
}

static napi_value gate_disable(napi_env env, napi_callback_info info) {
    HEAD(0);
    NEED(gate_disable);
    return result(env, s->ops->gate_disable(s->ctx, id), 0);
}

static napi_value set_mux(napi_env env, napi_callback_info info) {
    char parent[ID_MAX];
    size_t len = 0;
    napi_value a;
    HEAD(&a);
    NEED(set_mux);
    if (napi_get_value_string_utf8(env, a, parent, sizeof parent, &len) != napi_ok) {
        THROW(env, "parent id expected");
    }
    return result(env, s->ops->set_mux(s->ctx, id, parent), 0);
}

static napi_value get_mux(napi_env env, napi_callback_info info) {
    char buf[ID_MAX] = {0};
    int rc;
    HEAD(0);
    NEED(get_mux);
    rc = s->ops->get_mux(s->ctx, id, buf, sizeof buf);
    buf[sizeof buf - 1] = 0;
    return result(env, rc, rc == CLKDRV_OK ? str(env, buf) : 0);
}

static napi_value set_div(napi_env env, napi_callback_info info) {
    napi_value a;
    HEAD(&a);
    NEED(set_div);
    return result(env, s->ops->set_div(s->ctx, id, to_u32(get_double(env, a))), 0);
}

static napi_value get_div(napi_env env, napi_callback_info info) {
    uint32_t d = 0;
    napi_value v;
    int rc;
    HEAD(0);
    NEED(get_div);
    rc = s->ops->get_div(s->ctx, id, &d);
    napi_create_uint32(env, d, &v);
    return result(env, rc, v);
}

static napi_value set_pll(napi_env env, napi_callback_info info) {
    clkdrv_pll_cfg c;
    napi_value a, outs, e;
    uint32_t i, n = 0;
    HEAD(&a);
    NEED(set_pll);
    memset(&c, 0, sizeof c);
    c.m = to_u32(prop_double(env, a, "m"));
    c.n = to_u32(prop_double(env, a, "n"));
    c.frac = to_u32(prop_double(env, a, "frac"));
    c.frac_div = to_u32(prop_double(env, a, "fracDiv"));
    if (napi_get_named_property(env, a, "outDiv", &outs) != napi_ok ||
        napi_get_array_length(env, outs, &n) != napi_ok) {
        THROW(env, "outDiv array expected");
    }
    c.n_out = n > CLKDRV_PLL_MAX_OUT ? CLKDRV_PLL_MAX_OUT : n;
    for (i = 0; i < c.n_out; ++i) {
        napi_get_element(env, outs, i, &e);
        c.out_div[i] = to_u32(get_double(env, e));
    }
    return result(env, s->ops->set_pll(s->ctx, id, &c), 0);
}

static napi_value get_pll(napi_env env, napi_callback_info info) {
    clkdrv_pll_cfg c;
    napi_value obj, outs, e;
    uint32_t i, n;
    int rc;
    HEAD(0);
    NEED(get_pll);
    memset(&c, 0, sizeof c);
    rc = s->ops->get_pll(s->ctx, id, &c);
    n = c.n_out > CLKDRV_PLL_MAX_OUT ? CLKDRV_PLL_MAX_OUT : c.n_out;
    napi_create_object(env, &obj);
    set_u32(env, obj, "m", c.m);
    set_u32(env, obj, "n", c.n);
    set_u32(env, obj, "frac", c.frac);
    set_u32(env, obj, "fracDiv", c.frac_div);
    napi_create_array_with_length(env, n, &outs);
    for (i = 0; i < n; ++i) {
        napi_create_uint32(env, c.out_div[i], &e);
        napi_set_element(env, outs, i, e);
    }
    napi_set_named_property(env, obj, "outDiv", outs);
    return result(env, rc, obj);
}

static napi_value last_error(napi_env env, napi_callback_info info) {
    session *s = args(env, info, 0, 0);
    if (!s) {
        THROW(env, "bad driver call");
    }
    return str(env, s->ops->last_error ? s->ops->last_error(s->ctx) : "");
}

static napi_value init(napi_env env, napi_value exports) {
    static const struct {
        const char *name;
        napi_callback fn;
    } fns[] = {{"load", load},
               {"create", create},
               {"setRate", set_rate},
               {"getRate", get_rate},
               {"determineRate", determine_rate},
               {"gateEnable", gate_enable},
               {"gateDisable", gate_disable},
               {"setMux", set_mux},
               {"getMux", get_mux},
               {"setDiv", set_div},
               {"getDiv", get_div},
               {"setPll", set_pll},
               {"getPll", get_pll},
               {"lastError", last_error}};

    size_t i;
    for (i = 0; i < sizeof fns / sizeof fns[0]; ++i) {
        napi_value f;
        napi_create_function(env, fns[i].name, NAPI_AUTO_LENGTH, fns[i].fn, 0, &f);
        napi_set_named_property(env, exports, fns[i].name, f);
    }
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
