/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * What the C headers of the Windows SDK (ucrt/) expect of the vcruntime.h of Visual C++, as far as
 * the addon needs it. Only for a build with nothing but LLVM and the Windows SDK; see findClangSdk()
 * in scripts/build-addon.mjs. The files here come from clk_sim/winsdk/ of clock_simulator.
 */

#ifndef WINSDK_VCRUNTIME_H
#define WINSDK_VCRUNTIME_H

#define _VCRUNTIME_H

/* the types ucrt/stddef.h leaves to this header */
typedef __SIZE_TYPE__ size_t;
typedef __PTRDIFF_TYPE__ ptrdiff_t;
typedef __INTPTR_TYPE__ intptr_t;
typedef __UINTPTR_TYPE__ uintptr_t;
typedef __WCHAR_TYPE__ wchar_t;
typedef _Bool __vcrt_bool;

#include <sal.h>
#include <vadefs.h>

#define _CRT_BEGIN_C_HEADER
#define _CRT_END_C_HEADER
#define _UCRT_DISABLE_CLANG_WARNINGS
#define _UCRT_RESTORE_CLANG_WARNINGS

#define _CRTIMP  __declspec(dllimport)
#define _ACRTIMP __declspec(dllimport)
#define _VCRTIMP
#define __CRTDECL __cdecl
#define _CRTNOALIAS
#define _CRTRESTRICT
#define _CONST_RETURN
#define _UNALIGNED __unaligned
#define _CRT_ALIGN(x)  __declspec(align(x))
#define _VCRT_ALIGN(x) __declspec(align(x))

#define _HAS_EXCEPTIONS 0
#define _HAS_NODISCARD  0
#define _NODISCARD
#define _CRT_HAS_C11    0
#define _CRT_HAS_CXX17  0
#define _CRT_DEPRECATE_TEXT(text)
#define _CRT_INSECURE_DEPRECATE(replacement)

#define _CRT_STRINGIZE_(x)      #x
#define _CRT_STRINGIZE(x)       _CRT_STRINGIZE_(x)
#define _CRT_WIDE_(s)           L##s
#define _CRT_WIDE(s)            _CRT_WIDE_(s)
#define _CRT_CONCATENATE_(a, b) a##b
#define _CRT_CONCATENATE(a, b)  _CRT_CONCATENATE_(a, b)
#define _CRT_UNPARENTHESIZE_(...) __VA_ARGS__
#define _CRT_UNPARENTHESIZE(...)  _CRT_UNPARENTHESIZE_ __VA_ARGS__

#endif /* WINSDK_VCRUNTIME_H */
