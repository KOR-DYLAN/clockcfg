/*
 * clkdrv.h - chipset driver interface of clockcfg (C ABI, version 1)
 *
 * A chipset driver is a shared library (clkdrv_<name>.so / .dylib / .dll) that knows how the
 * clock tree of ONE chipset behaves: which dividers a PLL has, how a request for "168 MHz" is
 * turned into register-level settings, what a mux selection really does. clockcfg loads it at
 * run time and only calls the functions in clkdrv_ops. The chip description (the YAML files in
 * chips/<chip>/) still provides the diagram: nodes, wiring, layout and the limits that are drawn on
 * the nodes.
 *
 * Write a driver in C or C++. This header is plain C99 and has no dependencies besides the
 * standard headers below. A driver exports exactly one function:
 *
 *     CLKDRV_EXPORT const clkdrv_ops *clkdrv_get_ops(void);
 *
 * and returns a pointer to a static clkdrv_ops table. See drivers/stm32f407/ for a complete
 * example.
 *
 * Naming
 *   Clocks are named by the string ids of the chip description (e.g. "SYSCLK", "PLLP", "HCLK").
 *   A PLL is addressed by the id of its entry in the "plls" list of the chip description, which
 *   names the input divider, the multiplier and the output dividers that belong to it. Strings are
 *   UTF-8, NUL terminated and only valid during the call.
 *
 * The model
 *   A driver holds a configuration (mux selections, divider values, PLL parameters, gates).
 *   It is a model, not a live chip: the set_* functions only change that configuration and check
 *   their own arguments. They must not reject a value because of what other clocks are set to,
 *   and clockcfg may call them in any order. Rates always come from get_rate(), which computes them
 *   from the current configuration. Whether a rate is inside the limits of a node is checked by
 *   clockcfg from the chip description.
 *
 * Contexts
 *   create() makes an independent configuration, destroy() frees it. clockcfg creates a fresh one
 *   for each request, so create() has to be cheap. Functions on different contexts may be called
 *   at the same time from different threads; one context is never used by two threads at once.
 *
 * Return values
 *   0 on success, a negative clkdrv_status on failure. A function that a chipset does not need
 *   may be left NULL in the table; clockcfg then treats it as CLKDRV_ENOTSUP.
 */
#ifndef CLKDRV_H
#define CLKDRV_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#if defined(_WIN32)
#define CLKDRV_EXPORT __declspec(dllexport)
#elif defined(__GNUC__) || defined(__clang__)
#define CLKDRV_EXPORT __attribute__((visibility("default")))
#else
#define CLKDRV_EXPORT
#endif

/* Bumped when the layout of the structures or the meaning of a function changes. */
#define CLKDRV_ABI_VERSION 1u

/* Most output dividers a PLL description can carry (P, Q, R, ...). */
#define CLKDRV_PLL_MAX_OUT 8u

typedef enum clkdrv_status {
    CLKDRV_OK = 0,
    CLKDRV_EINVAL = -1,  /* bad argument: value not allowed for this node, NULL pointer, ... */
    CLKDRV_ENOENT = -2,  /* the driver does not know this clock id */
    CLKDRV_ENOTSUP = -3, /* the operation does not exist for this node (e.g. set_div on a mux) */
    CLKDRV_ERANGE = -4,  /* no setting can give the requested rate / the value is out of range */
    CLKDRV_ENOMEM = -5,  /* allocation failed, or the output buffer is too small */
    CLKDRV_EIO = -6      /* anything else; describe it through last_error() */
} clkdrv_status;

/* Opaque, defined by the driver. */
typedef struct clkdrv_ctx clkdrv_ctx;

/*
 * determine_rate request. `rate` is in/out: the wanted rate on entry, the closest rate the clock
 * can really produce on return. min_rate / max_rate bound what is acceptable (0 = no bound); if
 * the closest rate lies outside them the call fails with CLKDRV_ERANGE.
 */
typedef struct clkdrv_rate_req {
    uint64_t rate;
    uint64_t min_rate;
    uint64_t max_rate;
} clkdrv_rate_req;

/*
 * PLL parameters:  f_out[i] = f_in / m * (n + frac / frac_div) / out_div[i]
 * out_div[i] follows the order of "outputs" in the chip description; 0 means "this output is not
 * used" (get_pll returns 0 for it, set_pll leaves it alone). For a PLL without a fractional mode
 * frac and frac_div are 0.
 */
typedef struct clkdrv_pll_cfg {
    uint32_t m;
    uint32_t n;
    uint32_t frac;
    uint32_t frac_div;
    uint32_t n_out;
    uint32_t out_div[CLKDRV_PLL_MAX_OUT];
} clkdrv_pll_cfg;

typedef struct clkdrv_ops {
    uint32_t abi_version; /* CLKDRV_ABI_VERSION: clockcfg refuses a driver built for another one */
    const char *name;     /* e.g. "stm32f407" */

    int (*create)(const char *options,
                  clkdrv_ctx **out); /* options: NULL or a chipset specific string */
    void (*destroy)(clkdrv_ctx *ctx);

    /*
     * set-rate: configure the clock `id` to run as close to `rate_hz` as possible, choosing the
     * dividers / PLL settings / mux selections it depends on. For a root oscillator (a node without
     * input, such as the external crystal) it sets the oscillator frequency instead.
     * Fails with CLKDRV_ERANGE if no setting gets there. Read the result back with get_rate().
     */
    int (*set_rate)(clkdrv_ctx *ctx, const char *id, uint64_t rate_hz);

    /* get-rate: the current rate of `id` in Hz, 0 if the clock is stopped (gated off). */
    int (*get_rate)(clkdrv_ctx *ctx, const char *id, uint64_t *rate_hz);

    /*
     * determine-rate: what set_rate() would give, without changing anything. Used to preview a
     * request and to round it.
     */
    int (*determine_rate)(clkdrv_ctx *ctx, const char *id, clkdrv_rate_req *req);

    /* gate enable / disable: let the clock `id` run / stop it. */
    int (*gate_enable)(clkdrv_ctx *ctx, const char *id);
    int (*gate_disable)(clkdrv_ctx *ctx, const char *id);

    /* set mux / get mux: choose the input of mux `id` by the id of that input clock. */
    int (*set_mux)(clkdrv_ctx *ctx, const char *id, const char *parent);
    int (*get_mux)(clkdrv_ctx *ctx, const char *id, char *parent, size_t parent_size);

    /* set div / get div: the divider value (the real divisor, not a register encoding). */
    int (*set_div)(clkdrv_ctx *ctx, const char *id, uint32_t div);
    int (*get_div)(clkdrv_ctx *ctx, const char *id, uint32_t *div);

    /* set pll / get pll: all parameters of the PLL `id` at once. */
    int (*set_pll)(clkdrv_ctx *ctx, const char *id, const clkdrv_pll_cfg *cfg);
    int (*get_pll)(clkdrv_ctx *ctx, const char *id, clkdrv_pll_cfg *cfg);

    /* Optional: text for the last failure on this context (valid until the next call), or NULL. */
    const char *(*last_error)(clkdrv_ctx *ctx);
} clkdrv_ops;

/* The only symbol a driver must export. */
CLKDRV_EXPORT const clkdrv_ops *clkdrv_get_ops(void);
typedef const clkdrv_ops *(*clkdrv_get_ops_fn)(void);

#ifdef __cplusplus
}
#endif

#endif /* CLKDRV_H */
