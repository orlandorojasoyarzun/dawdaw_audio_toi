#pragma once

#include <juce_core/juce_core.h>

#include <array>
#include <atomic>
#include <cstdint>

/** One step of a pattern, unpacked. */
struct PatternStep
{
    bool active = false;
    int note = 60;
    int velocity = 100;
    bool tie = false; // plays the whole sample: not cut after its step, only when a later step starts a note
};

/** What a track plays on its own, once the transport runs: up to 16 steps, each a sixteenth note, so at most one bar
    of 4/4. A shorter pattern (its `length`) starts over sooner, so tracks of different lengths drift against each other.
    The command thread edits it while the audio thread reads it. Each step is one packed atomic, so a
    step is always read whole (never a new note with an old velocity) and nothing ever waits on a lock. */
class Pattern
{
public:
    static constexpr int numSteps = 16;

    PatternStep step (int index) const
    {
        const auto packed = steps[static_cast<size_t> (index)].load();
        PatternStep result;
        result.active = (packed & activeBit) != 0;
        result.tie = (packed & tieBit) != 0;
        result.note = static_cast<int> ((packed >> 8) & 0x7f);
        result.velocity = static_cast<int> (packed & 0x7f);
        return result;
    }

    /** `index` 0..15, `note` 0..127, `velocity` 1..127. */
    void set (int index, int note, int velocity, bool tie = false)
    {
        steps[static_cast<size_t> (index)].store (activeBit | (tie ? tieBit : 0u) | (static_cast<std::uint32_t> (note) << 8)
                                                  | static_cast<std::uint32_t> (velocity));
    }

    void clearStep (int index) { steps[static_cast<size_t> (index)].store (0); }

    void clear()
    {
        for (auto& s : steps)
            s.store (0);
    }

    /** How many steps are played before it starts over, 1..16. Steps past the length are kept, just not played,
        so making the pattern longer again brings them back. */
    int length() const { return playedSteps.load(); }

    /** Clamps to 1..numSteps and returns the value applied. */
    int setLength (int count)
    {
        count = juce::jlimit (1, numSteps, count);
        playedSteps.store (count);
        return count;
    }

    /** Becomes a copy of `other`: the same steps and the same length. */
    void copyFrom (const Pattern& other)
    {
        for (int i = 0; i < numSteps; ++i)
            steps[static_cast<size_t> (i)].store (other.steps[static_cast<size_t> (i)].load());
        playedSteps.store (other.playedSteps.load());
    }

    /** True if any step that is played is on. */
    bool any() const
    {
        for (int i = 0; i < length(); ++i)
            if ((steps[static_cast<size_t> (i)].load() & activeBit) != 0)
                return true;
        return false;
    }

private:
    static constexpr std::uint32_t activeBit = 0x80000000u;
    static constexpr std::uint32_t tieBit = 0x40000000u;

    std::array<std::atomic<std::uint32_t>, numSteps> steps {};
    std::atomic<int> playedSteps { numSteps };
};

static_assert (std::atomic<std::uint32_t>::is_always_lock_free, "the audio thread must never wait on a lock");
