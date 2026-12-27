/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * clk_sim.h - C ABI of the clock simulator libraries.
 *
 * Each chipset is a shared library of its own:
 *   Linux:   libclk_sim_<target>.so
 *   Windows: clk_sim_<target>.dll
 *
 * with one entry point named after it:
 *   CLK_SIM_EXPORT const clk_sim_api_t *clk_sim_<target>_get_api(void);
 *
 * Nothing in this header depends on a chipset. What a clock is made of is asked from the library:
 * get_node_info() tells which controls a node has, get_param_info() the names of its own settings
 * (such as the ratio of a PLL), status_string() the meaning of a status. A new chipset, or a new
 * kind of PLL, needs a new library and no new header.
 *
 * Compatibility: functions are only ever appended to clk_sim_api_t and structs never change, so
 * CLK_SIM_ABI_VERSION stays the same; struct_size tells which functions a library has. A function
 * may also be NULL. This header is plain C99.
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

#define CLK_SIM_ABI_VERSION         (2u)

/* Rate flags for determine_rate / set_rate / parent_to_rate_flags. */
#define CLK_SIM_RATE_F_AUTO         (0u)
#define CLK_SIM_RATE_F_SRC_MASK     (0x3Fu)
#define CLK_SIM_RATE_F_FIXED        (1u << 29)
#define CLK_SIM_RATE_F_SRC(src)     ((((uint32_t)(src)) & CLK_SIM_RATE_F_SRC_MASK) | CLK_SIM_RATE_F_FIXED)
#define CLK_SIM_RATE_F_GET_SRC(flg) (((uint32_t)(flg)) & CLK_SIM_RATE_F_SRC_MASK)

/* Special node id for "no parent" or invalid node. */
#define CLK_SIM_NO_NODE             (0xFFFFFFFFu)

/*
 * Status of a call. A library may return other negative values for problems of its own;
 * status_string() names them all.
 */
typedef enum clk_sim_status {
    CLK_SIM_OK = 0,
    CLK_SIM_ERR = -1,
    CLK_SIM_INVAL = -2,         /* bad argument */
    CLK_SIM_RANGE = -3,         /* value out of range */
    CLK_SIM_NODE = -4,          /* no such node, or the node does not have this control */
    CLK_SIM_PARENT = -5,        /* not possible with this input */
    CLK_SIM_NOTSUP = -14        /* not supported by the library */
} clk_sim_status_t;

/*
 * Controls of a node (clk_sim_node_info_t.caps). A node may have several; its clock then passes
 * the selected input, the divider and the gate, in this order. A node without any control and
 * without inputs is a fixed source, one with an input passes it on.
 */
#define CLK_SIM_CAP_RATE            (1u << 0)   /* makes its rate itself: set_rate() (may be refused) */
#define CLK_SIM_CAP_PARENT          (1u << 1)   /* selects its input: set_parent(), mux_*_value() */
#define CLK_SIM_CAP_DIV             (1u << 2)   /* divides: div_*_value(), by value + 1 */
#define CLK_SIM_CAP_ENABLE          (1u << 3)   /* can be switched off: set_enable() */

/* Flags of a parameter (clk_sim_param_info_t.flags). */
#define CLK_SIM_PARAM_F_RATIO       (1u << 0)   /* takes part in the ratio of output to input */
#define CLK_SIM_PARAM_F_SPREAD      (1u << 1)   /* belongs to the spread spectrum modulation */

typedef struct clk_sim_version {
    uint16_t vendor_id;
    uint16_t module_id;
    uint8_t  sw_major;
    uint8_t  sw_minor;
    uint8_t  sw_patch;
} clk_sim_version_t;

typedef struct clk_sim_node_info {
    const char *name;           /* static string owned by the library */
    uint32_t    caps;           /* CLK_SIM_CAP_*, known after init() */
    uint32_t    block_id;
    uint32_t    num_parents;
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

/* A setting only this kind of node has, e.g. a divider inside a PLL. */
typedef struct clk_sim_param_info {
    const char *name;           /* static string owned by the library */
    uint32_t    flags;          /* CLK_SIM_PARAM_F_* */
} clk_sim_param_info_t;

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
    uint32_t    struct_size;    /* sizeof(clk_sim_api_t) the library was built with */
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

    /* Rates a node with CLK_SIM_CAP_RATE can make; a limit that is not known is 0. */
    int32_t (*get_rate_range)(uint32_t node_id, int64_t *out_min, int64_t *out_max);

    /*
     * Parameters of a node, numbered from 0; a node without any has the count 0. Values are read
     * and written all at once and in this order, because single ones may not make sense: `count`
     * must be the number of parameters.
     */
    int32_t (*get_num_params)(uint32_t node_id, uint32_t *out_count);
    int32_t (*get_param_info)(uint32_t node_id, uint32_t index, clk_sim_param_info_t *out_info);
    int32_t (*get_params)(uint32_t node_id, int64_t *out_values, uint32_t count);
    int32_t (*set_params)(uint32_t node_id, const int64_t *values, uint32_t count);

    /* Time (us) the clock of a node needs to become stable after its registers were written. */
    int32_t (*get_settle_time)(uint32_t node_id, uint32_t *out_us);

    /* Raw register values */
    int32_t (*mux_set_value)(uint32_t node_id, uint32_t value);
    int32_t (*mux_get_value)(uint32_t node_id, uint32_t *out_value);
    int32_t (*div_set_value)(uint32_t node_id, uint32_t value);
    int32_t (*div_get_value)(uint32_t node_id, uint32_t *out_value);

    /* SFR block and MMIO path info */
    int32_t (*get_sfr_block_info)(uint32_t block_id, clk_sim_sfr_block_info_t *out_info);
    int32_t (*get_mmio_path_info)(uint32_t path_id, clk_sim_mmio_path_info_t *out_info);

    /* SFR image access */
    int32_t (*get_sfr_size)(uint32_t block_id, uint32_t *out_size);
    int32_t (*load_sfr_image)(uint32_t block_id, const uint8_t *data, uint32_t size);
    int32_t (*write_sfr)(uint32_t block_id, uint32_t offset, uint32_t value);

    /* Setup helper and register dump */
    int32_t (*setup_clock)(uint32_t node_id, int64_t rate, uint32_t *out_source_id);
    int32_t (*setup_source_then_leaf)(uint32_t source_id, int64_t source_rate, uint32_t leaf_id,
                                      int64_t leaf_rate);
    int32_t (*dump_node_regs)(uint32_t node_id, uint32_t path_id, clk_sim_reg_write_t *writes,
                              uint32_t capacity, uint32_t *out_count);
    int32_t (*format_reg_detail)(const clk_sim_reg_write_t *write, char *buf, uint32_t buf_size);

    /* Summary and log callback */
    void    (*set_log_callback)(clk_sim_log_fn_t cb, void *user_data);
    int32_t (*show_clock_summary)(const char *name, uint32_t block_id);

    /* Diagnostics */
    const char *(*status_string)(int32_t status);

    /* ---- Functions below were added later: check struct_size before using them. ---- */

    /* Values a parameter can hold. Not every combination is possible: set_params() decides. */
    int32_t (*get_param_range)(uint32_t node_id, uint32_t index, int64_t *out_min, int64_t *out_max);

    /*
     * Spread spectrum modulation in physical units, for nodes with CLK_SIM_PARAM_F_SPREAD
     * parameters: modulation frequency (Hz) and depth (ppm of the rate). 0: not set.
     * set_spread() writes the nearest possible values and leaves the modulation on or off as it
     * is; with a frequency of 0 the library chooses one.
     */
    int32_t (*get_spread)(uint32_t node_id, uint8_t *out_on, uint32_t *out_freq, uint32_t *out_depth);
    int32_t (*set_spread)(uint32_t node_id, uint32_t freq, uint32_t depth);

    /*
     * How a node with parameters makes its rate while it runs, e.g. "fin * m / (p * 2^s)": `fin`
     * is the rate of the input, the other names are parameters. Operators are + - * / ^ and
     * parentheses. NULL if not known. A static string owned by the library, known after init().
     */
    const char *(*get_rate_formula)(uint32_t node_id);

    /* Address of an SFR block as the bus master of a MMIO path sees it, and one of its registers. */
    int32_t (*get_sfr_base)(uint32_t block_id, uint32_t path_id, uint64_t *out_base);
    int32_t (*read_sfr)(uint32_t block_id, uint32_t offset, uint32_t *out_value);

    /*
     * Back to the power-on state: registers, driver and external clocks. init() keeps the
     * registers, and writing zeros to them is not the same for a chip whose registers start with
     * other values or do more than keep the value written.
     */
    void    (*reset)(void);
} clk_sim_api_t;

/* Entry point function pointer type: symbol is "clk_sim_<target_lower>_get_api". */
typedef const clk_sim_api_t *(*clk_sim_get_api_fn_t)(void);

#ifdef __cplusplus
}
#endif

#endif /* CLK_SIM_H */
