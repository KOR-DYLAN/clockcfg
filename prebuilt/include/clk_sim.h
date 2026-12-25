/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * clk_sim.h - Public C ABI for the Clk simulator shared library.
 *
 * Each chipset is built as its own shared library:
 *   Linux:   libclk_sim_<target>.so
 *   Windows: clk_sim_<target>.dll
 *
 * Every library exports one entry point named after its chipset:
 *   CLK_SIM_EXPORT const clk_sim_api_t *clk_sim_<target>_get_api(void);
 *
 * This header is plain C99 and exposes no Clk-internal types.
 */

#ifndef CLK_SIM_H
#define CLK_SIM_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#if defined(_WIN32)
#define CLK_SIM_EXPORT __declspec(dllexport)
#elif defined(__GNUC__) || defined(__clang__)
#define CLK_SIM_EXPORT __attribute__((visibility("default")))
#else
#define CLK_SIM_EXPORT
#endif

#define CLK_SIM_ABI_VERSION         (1u)

/* Rate flags for determine_rate / set_rate / parent_to_rate_flags. */
#define CLK_SIM_RATE_F_AUTO         (0u)
#define CLK_SIM_RATE_F_SRC_MASK     (0x3Fu)
#define CLK_SIM_RATE_F_FIXED        (1u << 29)
#define CLK_SIM_RATE_F_SRC(src)     ((((uint32_t)(src)) & CLK_SIM_RATE_F_SRC_MASK) | CLK_SIM_RATE_F_FIXED)
#define CLK_SIM_RATE_F_GET_SRC(flg) (((uint32_t)(flg)) & CLK_SIM_RATE_F_SRC_MASK)

/* Special node id for "no parent" or invalid node. */
#define CLK_SIM_NO_NODE             (0xFFFFFFFFu)

typedef enum clk_sim_status {
    CLK_SIM_OK = 0,
    CLK_SIM_ERR = -1,
    CLK_SIM_INVAL = -2,
    CLK_SIM_RANGE = -3,
    CLK_SIM_NODE = -4,
    CLK_SIM_PARENT = -5,
    CLK_SIM_NOMATCH = -6,
    CLK_SIM_MMIO = -7,
    CLK_SIM_TIMEOUT = -8,
    CLK_SIM_PLL_RANGE = -9,
    CLK_SIM_PLL_RATE = -10,
    CLK_SIM_PLL_SPREAD = -11,
    CLK_SIM_PLL_LOCK = -12,
    CLK_SIM_INTERNAL = -13,
    CLK_SIM_NOTSUP = -14,
    CLK_SIM_MMIO_READBACK = -15
} clk_sim_status_t;

typedef enum clk_sim_node_kind {
    CLK_SIM_KIND_FIXED = 0,
    CLK_SIM_KIND_EXTERNAL,
    CLK_SIM_KIND_PLL,
    CLK_SIM_KIND_MUX,
    CLK_SIM_KIND_DIV,
    CLK_SIM_KIND_GATE,
    CLK_SIM_KIND_OTHER
} clk_sim_node_kind_t;

typedef enum clk_sim_pll_format {
    CLK_SIM_PLL_NONE = 0,
    CLK_SIM_PLL_TYPE_A,
    CLK_SIM_PLL_TYPE_B,
    CLK_SIM_PLL_TYPE_C
} clk_sim_pll_format_t;

typedef struct clk_sim_version {
    uint16_t vendor_id;
    uint16_t module_id;
    uint8_t  sw_major;
    uint8_t  sw_minor;
    uint8_t  sw_patch;
} clk_sim_version_t;

typedef struct clk_sim_node_info {
    const char *name;           /* static string owned by the library */
    uint32_t    kind;           /* clk_sim_node_kind_t */
    uint32_t    block_id;
    uint32_t    num_parents;
    uint32_t    pll_format;     /* clk_sim_pll_format_t */
    uint8_t     is_reserved;    /* 1 if reserved, 0 otherwise */
} clk_sim_node_info_t;

typedef struct clk_sim_sfr_block_info {
    const char *alias;          /* e.g. "periph" */
    const char *title;          /* e.g. "Peripheral Subsystem" */
    const char *reg_map_name;   /* e.g. "CMU_PERIPH" */
} clk_sim_sfr_block_info_t;

typedef struct clk_sim_mmio_path_info {
    const char *name;           /* e.g. "system" */
    const char *alias;          /* NULL if none */
} clk_sim_mmio_path_info_t;

typedef struct clk_sim_pll_a_config {
    int64_t mult;
    int64_t indiv;
    int64_t outshift;
    uint8_t bypass;
    uint8_t select;
} clk_sim_pll_a_config_t;

typedef struct clk_sim_pll_b_config {
    int64_t mult;
    int64_t indiv;
    int64_t outshift;
    int64_t fine;
    uint8_t bypass;
    uint8_t select;
    uint8_t spread_en;
    uint8_t spread_mode;
    uint8_t spread_freq;
    uint8_t spread_rate;
} clk_sim_pll_b_config_t;

typedef struct clk_sim_pll_c_config {
    int64_t mult;
    int64_t indiv;
    int64_t outdiv1;
    int64_t outdiv2;
    int64_t frac;
    uint8_t bypass;
    uint8_t select;
    uint8_t spread_en;
    uint8_t spread_mode;
    uint8_t spread_freq;
    uint8_t spread_rate;
} clk_sim_pll_c_config_t;

typedef struct clk_sim_pll_config {
    uint32_t format;            /* clk_sim_pll_format_t */
    union {
        clk_sim_pll_a_config_t type_a;
        clk_sim_pll_b_config_t type_b;
        clk_sim_pll_c_config_t type_c;
    } u;
} clk_sim_pll_config_t;

typedef struct clk_sim_rate_req {
    int64_t  rate;
    int64_t  min_rate;
    int64_t  max_rate;
    uint32_t best_parent_id;
    int64_t  best_parent_rate;
} clk_sim_rate_req_t;

typedef struct clk_sim_reg_write {
    uint32_t    node_id;
    uint32_t    block_id;
    uint32_t    phys_addr;
    uint16_t    offset;
    uint32_t    value;
    const char *clock_name;     /* static string owned by the library */
    const char *reg_name;       /* static string owned by the library */
} clk_sim_reg_write_t;

typedef void (*clk_sim_log_fn_t)(const char *str, void *user_data);

typedef struct clk_sim_api {
    uint32_t    abi_version;    /* CLK_SIM_ABI_VERSION */
    const char *chipset_name;

    /* Lifecycle and version */
    void    (*init)(void);
    void    (*deinit)(void);
    int32_t (*get_version)(clk_sim_version_t *out);

    /* Clock tree discovery */
    int32_t (*get_num_nodes)(uint32_t *out_count);
    int32_t (*get_node_info)(uint32_t node_id, clk_sim_node_info_t *out_info);
    int32_t (*find_node)(const char *name, uint32_t *out_node_id);

    /* Rate control */
    int32_t (*determine_rate)(uint32_t node_id, uint32_t flags, clk_sim_rate_req_t *req);
    int32_t (*set_rate)(uint32_t node_id, int64_t rate, uint32_t flags);
    int32_t (*parent_to_rate_flags)(uint32_t node_id, uint32_t parent_id, uint32_t *out_flags);
    int32_t (*get_rate)(uint32_t node_id, int64_t *out_rate);

    /* Parent control */
    int32_t (*set_parent)(uint32_t node_id, uint32_t parent_id);
    int32_t (*get_parent)(uint32_t node_id, uint32_t *out_parent_id);
    int32_t (*get_possible_parents)(uint32_t node_id, uint32_t *out_parent_ids, uint32_t capacity,
                                    uint32_t *out_count);

    /* Enable control */
    int32_t (*set_enable)(uint32_t node_id, uint8_t enable);
    int32_t (*get_enable)(uint32_t node_id, uint8_t *out_enable);

    /* PLL low-level control */
    int32_t (*pll_set_config)(uint32_t node_id, const clk_sim_pll_config_t *cfg);
    int32_t (*pll_get_config)(uint32_t node_id, clk_sim_pll_config_t *out_cfg);
    int32_t (*pll_set_spread)(uint32_t node_id, uint32_t mod_freq, uint32_t mod_rate, uint32_t spread_mode);
    int32_t (*pll_get_min_rate)(uint32_t node_id, int64_t *out_rate);
    int32_t (*pll_get_max_rate)(uint32_t node_id, int64_t *out_rate);

    /* MUX / DIV / GATE low-level control */
    int32_t (*mux_set_value)(uint32_t node_id, uint32_t value);
    int32_t (*mux_get_value)(uint32_t node_id, uint32_t *out_value);
    int32_t (*div_set_value)(uint32_t node_id, uint32_t value);
    int32_t (*div_get_value)(uint32_t node_id, uint32_t *out_value);
    int32_t (*gate_set_enable)(uint32_t node_id, uint8_t enable);
    int32_t (*gate_get_enable)(uint32_t node_id, uint8_t *out_enable);

    /* SFR block and MMIO path info */
    int32_t (*get_sfr_block_info)(uint32_t block_id, clk_sim_sfr_block_info_t *out_info);
    int32_t (*get_mmio_path_info)(uint32_t path_id, clk_sim_mmio_path_info_t *out_info);

    /* SFR image access */
    int32_t (*get_sfr_size)(uint32_t block_id, uint32_t *out_size);
    int32_t (*load_sfr_image)(uint32_t block_id, const uint8_t *data, uint32_t size);
    int32_t (*write_sfr)(uint32_t block_id, uint32_t offset, uint32_t value);

    /* Setup helper and register dump */
    int32_t (*setup_clock)(uint32_t node_id, int64_t rate, uint32_t *out_pll_id);
    int32_t (*setup_pll_then_leaf)(uint32_t pll_id, int64_t pll_rate, uint32_t leaf_id, int64_t leaf_rate);
    int32_t (*dump_node_regs)(uint32_t node_id, uint32_t path_id, clk_sim_reg_write_t *writes,
                              uint32_t capacity, uint32_t *out_count);
    int32_t (*format_reg_detail)(const clk_sim_reg_write_t *write, char *buf, uint32_t buf_size);

    /* Summary and log callback */
    void    (*set_log_callback)(clk_sim_log_fn_t cb, void *user_data);
    int32_t (*show_clock_summary)(const char *name, uint32_t block_id);

    /* Diagnostics */
    const char *(*status_string)(int32_t status);
} clk_sim_api_t;

/* Entry point function pointer type: symbol is "clk_sim_<target_lower>_get_api". */
typedef const clk_sim_api_t *(*clk_sim_get_api_fn_t)(void);

#ifdef __cplusplus
}
#endif

#endif /* CLK_SIM_H */
