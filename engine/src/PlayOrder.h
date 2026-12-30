#pragma once

#include <cstdint>
#include <utility>

/** In which order a pattern plays its steps. Pure arithmetic, no state: the step heard at any moment follows from where the song is,
    so the audio thread needs no memory of the last step, an export gives the same result every time, and the tests call it directly. */
namespace PlayOrder
{
enum Mode
{
    forward = 0,  // 1, 2, 3 ... then again
    backward = 1, // ... 3, 2, 1 then again
    random = 2    // every lap plays each step once, in a new mixed order (a shuffle: nothing repeats before the lap ends)
};

constexpr int count = 3;

inline std::uint64_t mix (std::uint64_t x)
{
    x += 0x9e3779b97f4a7c15ULL; // splitmix64
    x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
    x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
    return x ^ (x >> 31);
}

/** The step (0 .. length-1) that plays `position` steps after the pattern began. `salt` tells apart the patterns that would
    otherwise shuffle alike: the track, the clip, and which time round the song is. Never allocates. */
inline int indexAt (int mode, long long position, int length, std::uint64_t salt)
{
    if (length <= 1)
        return 0;
    const long long lap = position / length;
    const int slot = static_cast<int> (position % length);

    if (mode == backward)
        return length - 1 - slot;
    if (mode != random)
        return slot;

    int order[64];
    for (int i = 0; i < length; ++i)
        order[i] = i;
    std::uint64_t state = mix (salt ^ mix (static_cast<std::uint64_t> (lap)));
    for (int i = length - 1; i > 0; --i) // Fisher-Yates
    {
        state = mix (state);
        std::swap (order[i], order[static_cast<int> (state % static_cast<std::uint64_t> (i + 1))]);
    }
    return order[slot];
}

/** A salt for the pattern of `track` (and of the clip starting at `clipStart`) on the `songLoop`-th time round the song. */
inline std::uint64_t saltOf (int track, long long songLoop, int clipStart)
{
    return mix (mix (static_cast<std::uint64_t> (track) + 1) ^ mix (static_cast<std::uint64_t> (songLoop) + 0x100)) ^ static_cast<std::uint64_t> (clipStart);
}
} // namespace PlayOrder
