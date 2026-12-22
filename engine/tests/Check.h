#pragma once

#include <cstdio>

// The little bit of test framework the offline checks share: count the failures, say what was seen.
inline int failures = 0;

inline void report (const char* file, int line, const char* condition)
{
    ++failures;
    std::printf ("  FAIL %s:%d  %s\n", file, line, condition);
}

// Every check says what it saw: the message is a printf format and its values.
#define CHECK(condition, ...)                        \
    do                                               \
    {                                                \
        if (! (condition))                           \
        {                                            \
            report (__FILE__, __LINE__, #condition); \
            std::printf ("    " __VA_ARGS__);        \
            std::printf ("\n");                      \
        }                                            \
    } while (false)
