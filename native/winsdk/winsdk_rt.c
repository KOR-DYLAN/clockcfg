// SPDX-License-Identifier: BSD-3-Clause
/*
 * What the C runtime of Visual C++ adds to a DLL, for a build without it: the functions the
 * compiler calls by itself and those of string.h that the UCRT does not have. The rest of the C
 * library is the UCRT, a part of Windows. The entry point is DllMain() in mingw_host.c.
 *
 * Compiled with -ffreestanding: otherwise the compiler makes a call of memcpy() out of the loop in
 * memcpy(). A function missing here shows up as an undefined symbol when the DLL is linked.
 */

#include <stdint.h>
#include <string.h>

/* The compiler refers to it in code with floating point. */
extern int _fltused;
int _fltused = 0;

/*
 * Called before a function takes a page (4 KiB) or more of the stack: Windows only adds the next
 * page when it is touched, so all of them are touched in order. It keeps every register it uses
 * but those that the convention for it leaves free.
 */
#if defined(__x86_64__)
/* rax: size in bytes, which stays; the caller moves the stack pointer itself */
__asm__(".globl __chkstk\n"
        "__chkstk:\n"
        "    pushq %rcx\n"
        "    pushq %rax\n"
        "    leaq 24(%rsp), %rcx\n" /* stack pointer of the caller */
        "1:  cmpq $4096, %rax\n"
        "    jb 2f\n"
        "    subq $4096, %rcx\n"
        "    testq %rcx, (%rcx)\n"
        "    subq $4096, %rax\n"
        "    jmp 1b\n"
        "2:  subq %rax, %rcx\n"
        "    testq %rcx, (%rcx)\n"
        "    popq %rax\n"
        "    popq %rcx\n"
        "    ret\n");
#elif defined(__aarch64__)
/* x15: size in units of 16 bytes, which stays; x16 and x17 are free */
__asm__(".globl __chkstk\n"
        "__chkstk:\n"
        "    lsl x16, x15, #4\n"
        "    mov x17, sp\n"
        "1:  sub x17, x17, #4096\n"
        "    subs x16, x16, #4096\n"
        "    ldr xzr, [x17]\n"
        "    b.gt 1b\n"
        "    ret\n");
#endif

void *memcpy(void *dst, const void *src, size_t size)
{
    unsigned char *to = dst;
    const unsigned char *from = src;
    size_t idx;

    for (idx = 0; idx < size; idx++) {
        to[idx] = from[idx];
    }

    return dst;
}

void *memmove(void *dst, const void *src, size_t size)
{
    unsigned char *to = dst;
    const unsigned char *from = src;

    if ((uintptr_t)to <= (uintptr_t)from) {
        return memcpy(dst, src, size);
    }
    while (size > 0) {
        size--;
        to[size] = from[size];
    }

    return dst;
}

void *memset(void *dst, int value, size_t size)
{
    unsigned char *to = dst;
    size_t idx;

    for (idx = 0; idx < size; idx++) {
        to[idx] = (unsigned char)value;
    }

    return dst;
}

int memcmp(const void *a, const void *b, size_t size)
{
    const unsigned char *left = a;
    const unsigned char *right = b;
    size_t idx;

    for (idx = 0; idx < size; idx++) {
        if (left[idx] != right[idx]) {
            return left[idx] < right[idx] ? -1 : 1;
        }
    }

    return 0;
}

char *strstr(const char *text, const char *part)
{
    size_t size = strlen(part);

    for (;;) {
        if (strncmp(text, part, size) == 0) {
            return (char *)(uintptr_t)text;
        }
        if (*text == '\0') {
            return NULL;
        }
        text++;
    }
}
