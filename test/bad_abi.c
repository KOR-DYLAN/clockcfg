/* A driver built for a different ABI version: clockcfg must refuse to use it. */
#include "clkdrv/clkdrv.h"
static const clkdrv_ops OPS = {99u, "badabi", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0};

CLKDRV_EXPORT const clkdrv_ops *clkdrv_get_ops(void) {
    return &OPS;
}
