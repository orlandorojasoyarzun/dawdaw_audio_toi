#pragma once

#include "Pattern.h"

#include <atomic>

/** A pattern placed on a track's timeline: it starts at a bar, lasts a number of bars, and its steps repeat inside.
    Same rule as Pattern: the command thread edits it, the audio thread reads it, and nothing waits on a lock.
    `used` is written last when a clip is made, and first when it is changed, so the audio thread never sees a half-made one. */
struct Clip
{
    std::atomic<bool> used { false };
    std::atomic<int> startBar { 0 }; // 0-based
    std::atomic<int> lengthBars { 1 };
    Pattern pattern;
};
