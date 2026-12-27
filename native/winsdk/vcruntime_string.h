/* SPDX-License-Identifier: BSD-3-Clause */
/* The part of string.h that is not in the UCRT; see vcruntime.h. winsdk_rt.c has the functions. */

#ifndef WINSDK_VCRUNTIME_STRING_H
#define WINSDK_VCRUNTIME_STRING_H

#include <vcruntime.h>

void *memcpy(void *dst, const void *src, size_t size);
void *memmove(void *dst, const void *src, size_t size);
void *memset(void *dst, int value, size_t size);
int memcmp(const void *a, const void *b, size_t size);
char *strstr(const char *text, const char *part);

#endif /* WINSDK_VCRUNTIME_STRING_H */
