/* SPDX-License-Identifier: BSD-3-Clause */
/* Variable arguments for the C headers of the Windows SDK; see vcruntime.h. */

#ifndef WINSDK_VADEFS_H
#define WINSDK_VADEFS_H

#define _VA_LIST_DEFINED
typedef __builtin_va_list va_list;

#define __crt_va_start(ap, last) __builtin_va_start(ap, last)
#define __crt_va_arg(ap, type)   __builtin_va_arg(ap, type)
#define __crt_va_end(ap)         __builtin_va_end(ap)

#endif /* WINSDK_VADEFS_H */
