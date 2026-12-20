#pragma once

#include <atomic>

/** The tempo as the audio thread uses it. The command thread asks for a tempo; at the start of every
    audio block the Mixer copies it into `blockBpm`, and from then on the whole block (the clock, the
    metronome and every voice that follows the tempo) uses that one value. That keeps a tempo change
    that lands in the middle of a block from moving the clock and the voices by different amounts. */
struct TransportClock
{
    std::atomic<double> requestedBpm { 120.0 }; // command thread writes, audio thread reads
    double blockBpm = 120.0;                    // audio thread only
};

static_assert (std::atomic<double>::is_always_lock_free, "the audio thread must never wait on a lock");
