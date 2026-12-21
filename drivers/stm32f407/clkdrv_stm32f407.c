/*
 * clkdrv_stm32f407.c - example chipset driver for clockcfg: STM32F407 clock tree.
 *
 * Plain C99, no dependencies besides clkdrv.h. It is both the reference implementation for the
 * driver interface and the template for a new chipset: copy this directory, rename the node ids
 * to those of your chip description and replace the model in "the chip" below.
 *
 * The driver is a model of the registers that matter (RCC_PLLCFGR, RCC_CFGR, the enable bits).
 * set_*() store a value after checking it against what the hardware can hold; get_rate() computes
 * a rate from the stored configuration. set_rate()/determine_rate() search the settings that come
 * closest to a requested rate.
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "clkdrv/clkdrv.h"

/* ---- the chip ------------------------------------------------------------------------------ */

#define HSI_HZ 16000000.0
#define HSE_MIN 4000000u
#define HSE_MAX 26000000u
#define SYSCLK_MAX 168000000.0
#define VCO_IN_MIN 1000000.0
#define VCO_IN_MAX 2000000.0
#define VCO_OUT_MIN 100000000.0
#define VCO_OUT_MAX 432000000.0

enum { SW_HSI = 0, SW_HSE = 1, SW_PLL = 2 };

static const uint32_t HPRE_VALUES[] = {1, 2, 4, 8, 16, 64, 128, 256, 512};
static const uint32_t PPRE_VALUES[] = {1, 2, 4, 8, 16};
static const uint32_t P_VALUES[] = {2, 4, 6, 8};
#define COUNT(a) (sizeof(a) / sizeof((a)[0]))

struct clkdrv_ctx {
    uint32_t hse_hz;
    int pllsrc_hse; /* PLLSRC: 0 = HSI, 1 = HSE */
    uint32_t m, n, p, q;
    int sw; /* SYSCLK source */
    uint32_t hpre, ppre1, ppre2;
    int tim1_en, tim2_en;
    char err[160];
};

static void reset(struct clkdrv_ctx *c) {
    c->hse_hz = 8000000u;
    c->pllsrc_hse = 1;
    c->m = 8;
    c->n = 336;
    c->p = 2;
    c->q = 7;
    c->sw = SW_PLL;
    c->hpre = 1;
    c->ppre1 = 4;
    c->ppre2 = 2;
    c->tim1_en = c->tim2_en = 0;
    c->err[0] = 0;
}

static int in_set(uint32_t v, const uint32_t *set, size_t n) {
    size_t i;
    for (i = 0; i < n; ++i) {
        if (set[i] == v) {
            return 1;
        }
    }
    return 0;
}

static double dabs(double x) {
    return x < 0 ? -x : x;
}

static uint64_t to_hz(double x) {
    return x <= 0 ? 0 : (uint64_t)(x + 0.5);
}

static int fail(struct clkdrv_ctx *c, int status, const char *what, const char *id) {
    snprintf(c->err, sizeof c->err, "%s (%s)", what, id ? id : "");
    return status;
}

/* ---- rates, computed from the configuration ----------------------------------------------------
 */

enum node {
    N_NONE = -1,
    N_HSI,
    N_HSE,
    N_PLLSRC,
    N_PLLM,
    N_VCO,
    N_PLLP,
    N_PLLQ,
    N_SYSCLK,
    N_HCLK,
    N_PCLK1,
    N_PCLK2,
    N_TIM_APB1,
    N_TIM_APB2,
    N_TIM1_EN,
    N_TIM2_EN
};

static const char *const NODE_NAMES[] = {"HSI",   "HSE",      "PLLSRC",   "PLLM",    "VCO",
                                         "PLLP",  "PLLQ",     "SYSCLK",   "HCLK",    "PCLK1",
                                         "PCLK2", "TIM_APB1", "TIM_APB2", "TIM1_EN", "TIM2_EN"};

static int node_of(const char *id) {
    size_t i;
    if (!id) {
        return N_NONE;
    }
    for (i = 0; i < COUNT(NODE_NAMES); ++i) {
        if (strcmp(id, NODE_NAMES[i]) == 0) {
            return (int)i;
        }
    }
    return N_NONE;
}

static double rate_of(const struct clkdrv_ctx *c, int node) {
    double src = c->pllsrc_hse ? (double)c->hse_hz : HSI_HZ;
    double vco = src / (double)c->m * (double)c->n;
    double sys = c->sw == SW_PLL   ? vco / (double)c->p
                 : c->sw == SW_HSE ? (double)c->hse_hz
                                   : HSI_HZ;
    double hclk = sys / (double)c->hpre, p1 = hclk / (double)c->ppre1, p2 = hclk / (double)c->ppre2;
    double t1 = c->ppre1 != 1 ? p1 * 2 : p1, t2 = c->ppre2 != 1 ? p2 * 2 : p2;
    switch (node) {
        case N_HSI:
            return HSI_HZ;
        case N_HSE:
            return (double)c->hse_hz;
        case N_PLLSRC:
            return src;
        case N_PLLM:
            return src / (double)c->m;
        case N_VCO:
            return vco;
        case N_PLLP:
            return vco / (double)c->p;
        case N_PLLQ:
            return vco / (double)c->q;
        case N_SYSCLK:
            return sys;
        case N_HCLK:
            return hclk;
        case N_PCLK1:
            return p1;
        case N_PCLK2:
            return p2;
        case N_TIM_APB1:
            return t1;
        case N_TIM_APB2:
            return t2;
        case N_TIM1_EN:
            return c->tim1_en ? t2 : 0.0;
        case N_TIM2_EN:
            return c->tim2_en ? t1 : 0.0;
    }
    return 0;
}

/* ---- searching settings for a rate -------------------------------------------------------------
 */

/* Best (M, N, P) for `target` at the PLL output P, within the PLL and SYSCLK limits.
 * Among equally good ones, the one that changes the fewest of the current M, N, P wins.
 * Returns 0, or -1 if the PLL cannot make any output at all. */
static int plan_pll(const struct clkdrv_ctx *c, double target, uint32_t *bm, uint32_t *bn,
                    uint32_t *bp) {
    double src = c->pllsrc_hse ? (double)c->hse_hz : HSI_HZ, best_err = -1;
    int best_changes = 0;
    uint32_t m, n;
    size_t pi;
    for (m = 2; m <= 63; ++m) {
        double fin = src / (double)m;
        if (fin < VCO_IN_MIN || fin > VCO_IN_MAX) {
            continue;
        }
        for (n = 50; n <= 432; ++n) {
            double vco = fin * (double)n;
            if (vco < VCO_OUT_MIN || vco > VCO_OUT_MAX) {
                continue;
            }
            for (pi = 0; pi < COUNT(P_VALUES); ++pi) {
                double out = vco / (double)P_VALUES[pi], err = dabs(out - target);
                int changes = (m != c->m) + (n != c->n) + (P_VALUES[pi] != c->p);
                if (out > SYSCLK_MAX + 1e-6) {
                    continue;
                }
                if (best_err < 0 || err < best_err - 1e-9 ||
                    (dabs(err - best_err) <= 1e-9 && changes < best_changes)) {
                    best_err = err;
                    best_changes = changes;
                    *bm = m;
                    *bn = n;
                    *bp = P_VALUES[pi];
                }
            }
        }
    }
    return best_err < 0 ? -1 : 0;
}

/* Closest value of `set` for parent/target; ties keep the current value, then the smaller one. */
static uint32_t plan_div(double parent, double target, const uint32_t *set, size_t n,
                         uint32_t current) {
    size_t i;
    uint32_t best = set[0];
    double best_err = -1;
    for (i = 0; i < n; ++i) {
        double err = dabs(parent / (double)set[i] - target);
        if (best_err < 0 || err < best_err - 1e-9 ||
            (dabs(err - best_err) <= 1e-9 && set[i] == current)) {
            best = set[i];
            best_err = err;
        }
    }
    return best;
}

/* "too far from the request" cut-off: the nearest setting is accepted up to 50 % off. */
static int too_far(double got, double want) {
    return dabs(got - want) > 0.5 * want;
}

static int do_set_rate(struct clkdrv_ctx *c, int node, uint64_t rate) {
    double target = (double)rate;
    uint32_t m = 0, n = 0, p = 0;
    if (rate == 0) {
        return fail(c, CLKDRV_EINVAL, "rate must be > 0", NODE_NAMES[node]);
    }
    switch (node) {
        case N_HSE:
            if (rate < HSE_MIN || rate > HSE_MAX) {
                return fail(c, CLKDRV_ERANGE, "crystal must be 4..26 MHz", "HSE");
            }
            c->hse_hz = (uint32_t)rate;
            return CLKDRV_OK;
        case N_PLLP:
        case N_SYSCLK: {
            double pll_out, pll_err, hsi_err = dabs(HSI_HZ - target),
                                     hse_err = dabs((double)c->hse_hz - target);
            if (plan_pll(c, target, &m, &n, &p) < 0) {
                return fail(c, CLKDRV_ERANGE, "no PLL setting", NODE_NAMES[node]);
            }
            pll_out =
                (c->pllsrc_hse ? (double)c->hse_hz : HSI_HZ) / (double)m * (double)n / (double)p;
            pll_err = dabs(pll_out - target);
            if (node == N_SYSCLK) {
                /* SYSCLK can also come straight from an oscillator: take it when it is closer, or
                 * equally close and already selected. */
                int sw = SW_PLL;
                double e = pll_err;
                if (hse_err < e - 1e-9 || (dabs(hse_err - e) <= 1e-9 && c->sw == SW_HSE)) {
                    sw = SW_HSE;
                    e = hse_err;
                }
                if (hsi_err < e - 1e-9 || (dabs(hsi_err - e) <= 1e-9 && c->sw == SW_HSI)) {
                    sw = SW_HSI;
                    e = hsi_err;
                }
                if (too_far(sw == SW_PLL   ? pll_out
                            : sw == SW_HSE ? (double)c->hse_hz
                                           : HSI_HZ,
                            target)) {
                    return fail(c, CLKDRV_ERANGE, "nothing close to the requested rate", "SYSCLK");
                }
                c->sw = sw;
                if (sw != SW_PLL) {
                    return CLKDRV_OK;
                }
            } else if (too_far(pll_out, target)) {
                return fail(c, CLKDRV_ERANGE, "nothing close to the requested rate", "PLLP");
            }
            c->m = m;
            c->n = n;
            c->p = p;
            return CLKDRV_OK;
        }
        case N_PLLQ: {
            double vco = rate_of(c, N_VCO);
            uint32_t q, best = c->q;
            double best_err = dabs(vco / (double)c->q - target);
            for (q = 2; q <= 15; ++q) {
                double err = dabs(vco / (double)q - target);
                if (err < best_err - 1e-9) {
                    best = q;
                    best_err = err;
                }
            }
            if (too_far(vco / (double)best, target)) {
                return fail(c, CLKDRV_ERANGE, "nothing close to the requested rate", "PLLQ");
            }
            c->q = best;
            return CLKDRV_OK;
        }
        case N_HCLK: {
            uint32_t h =
                plan_div(rate_of(c, N_SYSCLK), target, HPRE_VALUES, COUNT(HPRE_VALUES), c->hpre);
            if (too_far(rate_of(c, N_SYSCLK) / (double)h, target)) {
                return fail(c, CLKDRV_ERANGE, "nothing close to the requested rate", "HCLK");
            }
            c->hpre = h;
            return CLKDRV_OK;
        }
        case N_PCLK1:
        case N_PCLK2: {
            uint32_t d = plan_div(rate_of(c, N_HCLK), target, PPRE_VALUES, COUNT(PPRE_VALUES),
                                  node == N_PCLK1 ? c->ppre1 : c->ppre2);
            if (too_far(rate_of(c, N_HCLK) / (double)d, target)) {
                return fail(c, CLKDRV_ERANGE, "nothing close to the requested rate",
                            NODE_NAMES[node]);
            }
            if (node == N_PCLK1) {
                c->ppre1 = d;
            } else {
                c->ppre2 = d;
            }
            return CLKDRV_OK;
        }
        default:
            return fail(c, CLKDRV_ENOTSUP, "set_rate is not available for this clock",
                        NODE_NAMES[node]);
    }
}

/* ---- the driver interface ----------------------------------------------------------------------
 */

static int drv_create(const char *options, clkdrv_ctx **out) {
    struct clkdrv_ctx *c;
    (void)options;
    if (!out) {
        return CLKDRV_EINVAL;
    }
    c = (struct clkdrv_ctx *)malloc(sizeof *c);
    if (!c) {
        return CLKDRV_ENOMEM;
    }
    reset(c);
    *out = c;
    return CLKDRV_OK;
}

static void drv_destroy(clkdrv_ctx *c) {
    free(c);
}

static const char *drv_last_error(clkdrv_ctx *c) {
    return c && c->err[0] ? c->err : NULL;
}

static int known(clkdrv_ctx *c, const char *id, int *node) {
    *node = node_of(id);
    if (*node == N_NONE) {
        return fail(c, CLKDRV_ENOENT, "unknown clock", id);
    }
    return CLKDRV_OK;
}

static int drv_set_rate(clkdrv_ctx *c, const char *id, uint64_t rate_hz) {
    int node, rc = known(c, id, &node);
    return rc ? rc : do_set_rate(c, node, rate_hz);
}

static int drv_get_rate(clkdrv_ctx *c, const char *id, uint64_t *rate_hz) {
    int node, rc = known(c, id, &node);
    if (rc) {
        return rc;
    }
    if (!rate_hz) {
        return CLKDRV_EINVAL;
    }
    *rate_hz = to_hz(rate_of(c, node));
    return CLKDRV_OK;
}

static int drv_determine_rate(clkdrv_ctx *c, const char *id, clkdrv_rate_req *req) {
    struct clkdrv_ctx scratch;
    int node, rc = known(c, id, &node);
    if (rc) {
        return rc;
    }
    if (!req) {
        return CLKDRV_EINVAL;
    }
    scratch = *c; /* try the request on a copy: nothing changes in c */
    rc = do_set_rate(&scratch, node, req->rate);
    if (rc) {
        memcpy(c->err, scratch.err, sizeof c->err);
        return rc;
    }
    req->rate = to_hz(rate_of(&scratch, node));
    if ((req->min_rate && req->rate < req->min_rate) ||
        (req->max_rate && req->rate > req->max_rate)) {
        return fail(c, CLKDRV_ERANGE, "closest rate is outside the allowed window", id);
    }
    return CLKDRV_OK;
}

static int set_gate(clkdrv_ctx *c, const char *id, int on) {
    int node, rc = known(c, id, &node);
    if (rc) {
        return rc;
    }
    if (node == N_TIM1_EN) {
        c->tim1_en = on;
    } else if (node == N_TIM2_EN) {
        c->tim2_en = on;
    } else {
        return fail(c, CLKDRV_ENOTSUP, "not a clock gate", id);
    }
    return CLKDRV_OK;
}

static int drv_gate_enable(clkdrv_ctx *c, const char *id) {
    return set_gate(c, id, 1);
}

static int drv_gate_disable(clkdrv_ctx *c, const char *id) {
    return set_gate(c, id, 0);
}

static int drv_set_mux(clkdrv_ctx *c, const char *id, const char *parent) {
    int node, rc = known(c, id, &node);
    if (rc) {
        return rc;
    }
    if (!parent) {
        return CLKDRV_EINVAL;
    }
    if (node == N_PLLSRC) {
        if (strcmp(parent, "HSI") == 0) {
            c->pllsrc_hse = 0;
        } else if (strcmp(parent, "HSE") == 0) {
            c->pllsrc_hse = 1;
        } else {
            return fail(c, CLKDRV_EINVAL, "PLLSRC input must be HSI or HSE", parent);
        }
        return CLKDRV_OK;
    }
    if (node == N_SYSCLK) {
        if (strcmp(parent, "HSI") == 0) {
            c->sw = SW_HSI;
        } else if (strcmp(parent, "HSE") == 0) {
            c->sw = SW_HSE;
        } else if (strcmp(parent, "PLLP") == 0) {
            c->sw = SW_PLL;
        } else {
            return fail(c, CLKDRV_EINVAL, "SYSCLK input must be HSI, HSE or PLLP", parent);
        }
        return CLKDRV_OK;
    }
    return fail(c, CLKDRV_ENOTSUP, "not a mux", id);
}

static int drv_get_mux(clkdrv_ctx *c, const char *id, char *parent, size_t size) {
    const char *name;
    int node, rc = known(c, id, &node);
    if (rc) {
        return rc;
    }
    if (!parent || size == 0) {
        return CLKDRV_EINVAL;
    }
    if (node == N_PLLSRC) {
        name = c->pllsrc_hse ? "HSE" : "HSI";
    } else if (node == N_SYSCLK) {
        name = c->sw == SW_HSI ? "HSI" : c->sw == SW_HSE ? "HSE" : "PLLP";
    } else {
        return fail(c, CLKDRV_ENOTSUP, "not a mux", id);
    }
    if (strlen(name) + 1 > size) {
        return CLKDRV_ENOMEM;
    }
    strcpy(parent, name);
    return CLKDRV_OK;
}

/* PLLM, PLLP, PLLQ and VCO belong to the "PLL" group: only set_pll()/get_pll() configure them. */
static int div_slot(clkdrv_ctx *c, const char *id, uint32_t **slot, const uint32_t **set,
                    size_t *n) {
    int node, rc = known(c, id, &node);
    if (rc) {
        return rc;
    }
    switch (node) {
        case N_HCLK:
            *slot = &c->hpre;
            *set = HPRE_VALUES;
            *n = COUNT(HPRE_VALUES);
            return CLKDRV_OK;
        case N_PCLK1:
            *slot = &c->ppre1;
            *set = PPRE_VALUES;
            *n = COUNT(PPRE_VALUES);
            return CLKDRV_OK;
        case N_PCLK2:
            *slot = &c->ppre2;
            *set = PPRE_VALUES;
            *n = COUNT(PPRE_VALUES);
            return CLKDRV_OK;
        default:
            return fail(c, CLKDRV_ENOTSUP, "not a stand-alone divider (PLL dividers use set_pll)",
                        id);
    }
}

static int drv_set_div(clkdrv_ctx *c, const char *id, uint32_t div) {
    uint32_t *slot;
    const uint32_t *set;
    size_t n;
    int rc = div_slot(c, id, &slot, &set, &n);
    if (rc) {
        return rc;
    }
    if (!in_set(div, set, n)) {
        return fail(c, CLKDRV_EINVAL, "divider value not available", id);
    }
    *slot = div;
    return CLKDRV_OK;
}

static int drv_get_div(clkdrv_ctx *c, const char *id, uint32_t *div) {
    uint32_t *slot;
    const uint32_t *set;
    size_t n;
    int rc = div_slot(c, id, &slot, &set, &n);
    if (rc) {
        return rc;
    }
    if (!div) {
        return CLKDRV_EINVAL;
    }
    *div = *slot;
    return CLKDRV_OK;
}

static int drv_set_pll(clkdrv_ctx *c, const char *id, const clkdrv_pll_cfg *cfg) {
    if (!id || strcmp(id, "PLL") != 0) {
        return fail(c, CLKDRV_ENOENT, "unknown PLL", id);
    }
    if (!cfg) {
        return CLKDRV_EINVAL;
    }
    if (cfg->m < 2 || cfg->m > 63) {
        return fail(c, CLKDRV_EINVAL, "PLLM must be 2..63", "PLL");
    }
    if (cfg->n < 50 || cfg->n > 432) {
        return fail(c, CLKDRV_EINVAL, "PLLN must be 50..432", "PLL");
    }
    if (cfg->frac || cfg->frac_div) {
        return fail(c, CLKDRV_EINVAL, "this PLL has no fractional mode", "PLL");
    }
    if (cfg->n_out < 2) {
        return fail(c, CLKDRV_EINVAL, "expected the outputs PLLP and PLLQ", "PLL");
    }
    if (cfg->out_div[0] && !in_set(cfg->out_div[0], P_VALUES, COUNT(P_VALUES))) {
        return fail(c, CLKDRV_EINVAL, "PLLP must be 2, 4, 6 or 8", "PLL");
    }
    if (cfg->out_div[1] && (cfg->out_div[1] < 2 || cfg->out_div[1] > 15)) {
        return fail(c, CLKDRV_EINVAL, "PLLQ must be 2..15", "PLL");
    }
    c->m = cfg->m;
    c->n = cfg->n;
    if (cfg->out_div[0]) {
        c->p = cfg->out_div[0];
    }
    if (cfg->out_div[1]) {
        c->q = cfg->out_div[1];
    }
    return CLKDRV_OK;
}

static int drv_get_pll(clkdrv_ctx *c, const char *id, clkdrv_pll_cfg *cfg) {
    if (!id || strcmp(id, "PLL") != 0) {
        return fail(c, CLKDRV_ENOENT, "unknown PLL", id);
    }
    if (!cfg) {
        return CLKDRV_EINVAL;
    }
    memset(cfg, 0, sizeof *cfg);
    cfg->m = c->m;
    cfg->n = c->n;
    cfg->n_out = 2;
    cfg->out_div[0] = c->p;
    cfg->out_div[1] = c->q;
    return CLKDRV_OK;
}

static const clkdrv_ops OPS = {
    CLKDRV_ABI_VERSION, "stm32f407",  drv_create,         drv_destroy,
    drv_set_rate,       drv_get_rate, drv_determine_rate, drv_gate_enable,
    drv_gate_disable,   drv_set_mux,  drv_get_mux,        drv_set_div,
    drv_get_div,        drv_set_pll,  drv_get_pll,        drv_last_error};

CLKDRV_EXPORT const clkdrv_ops *clkdrv_get_ops(void) {
    return &OPS;
}
