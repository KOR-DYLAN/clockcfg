/* SPDX-License-Identifier: BSD-3-Clause */
/* The type windows.h needs of the excpt.h of Visual C++; see vcruntime.h. */

#ifndef WINSDK_EXCPT_H
#define WINSDK_EXCPT_H

typedef enum _EXCEPTION_DISPOSITION {
    ExceptionContinueExecution,
    ExceptionContinueSearch,
    ExceptionNestedException,
    ExceptionCollidedUnwind
} EXCEPTION_DISPOSITION;

#endif /* WINSDK_EXCPT_H */
