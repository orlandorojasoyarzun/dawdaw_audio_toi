#pragma once

#include <juce_core/juce_core.h>

#include "Pattern.h"

#include <array>
#include <random>
#include <string>
#include <vector>

/** Fills a pattern with random notes taken from a scale. */
namespace PatternGenerator
{
    struct Scale
    {
        const char* name;
        std::vector<int> degrees; // semitones above the root, inside one octave
    };

    inline const std::vector<Scale>& scales()
    {
        static const std::vector<Scale> all {
            { "chromatic", { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 } },
            { "major", { 0, 2, 4, 5, 7, 9, 11 } },
            { "minor", { 0, 2, 3, 5, 7, 8, 10 } },
            { "pentatonic", { 0, 3, 5, 7, 10 } }, // minor pentatonic
            { "blues", { 0, 3, 5, 6, 7, 10 } },
        };
        return all;
    }

    /** Each step is switched on with probability `densityPercent`, and gets a note chosen evenly from the
        notes of `scale` (rooted at pitch class `root`, 0 = C) that lie between `low` and `high`.
        The same seed always gives the same pattern. Steps on a beat are a little louder.
        Returns an error message, or an empty string on success. Call from the command thread. */
    inline juce::String generate (Pattern& pattern, int densityPercent, const std::string& scaleName,
                                  int low, int high, int root, unsigned int seed)
    {
        const Scale* scale = nullptr;
        for (const auto& s : scales())
            if (scaleName == s.name)
                scale = &s;

        if (scale == nullptr)
            return "unknown scale: " + juce::String (scaleName);

        std::vector<int> notes;
        for (int n = juce::jmax (0, low); n <= juce::jmin (127, high); ++n)
            for (const int degree : scale->degrees)
                if (((n - root) % 12 + 12) % 12 == degree)
                    notes.push_back (n);

        if (notes.empty())
            return "no notes of that scale between " + juce::String (low) + " and " + juce::String (high);

        // Work out all 16 steps first, then write them, so the transport never sees a half-made pattern for long.
        std::mt19937 random (seed);
        std::uniform_int_distribution<int> percent (1, 100);
        std::uniform_int_distribution<size_t> pick (0, notes.size() - 1);
        std::uniform_int_distribution<int> softness (70, 100);

        // Only the steps that are played; the ones past the pattern's length are left as they were.
        const int length = pattern.length();
        std::array<PatternStep, Pattern::numSteps> result {};
        for (int i = 0; i < length; ++i)
        {
            if (percent (random) > densityPercent)
                continue;

            result[static_cast<size_t> (i)].active = true;
            result[static_cast<size_t> (i)].note = notes[pick (random)];
            result[static_cast<size_t> (i)].velocity = juce::jmin (127, softness (random) + (i % 4 == 0 ? 15 : 0));
        }

        for (int i = 0; i < length; ++i)
        {
            const auto& step = result[static_cast<size_t> (i)];
            if (step.active)
                pattern.set (i, step.note, step.velocity);
            else
                pattern.clearStep (i);
        }

        return {};
    }
}
