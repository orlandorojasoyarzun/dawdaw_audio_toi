#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_formats/juce_audio_formats.h>

#include <algorithm>
#include <vector>

/** Waveform summary: for each of N equal slices of a file, its lowest and highest sample,
    scaled to -127..127. Small enough to send to the UI; the UI never sees raw audio. */
struct Peaks
{
    std::vector<int> min;
    std::vector<int> max;
};

/** Reads the first `samples` of the file once, front to back. Call from a non-audio thread.
    Pass the length the sampler actually keeps, so the summary matches what can be played. */
inline Peaks computePeaks (juce::AudioFormatReader& reader, int buckets, juce::int64 samples)
{
    constexpr int blockSize = 4096;

    Peaks peaks;
    peaks.min.assign (static_cast<size_t> (buckets), 0);
    peaks.max.assign (static_cast<size_t> (buckets), 0);

    const juce::int64 total = std::min (samples, reader.lengthInSamples);
    if (total <= 0)
        return peaks;

    juce::AudioBuffer<float> block (static_cast<int> (reader.numChannels), blockSize);

    for (int b = 0; b < buckets; ++b)
    {
        const juce::int64 start = total * b / buckets;
        const juce::int64 end = std::max (start + 1, total * (b + 1) / buckets);

        float lowest = 0.0f;
        float highest = 0.0f;

        for (juce::int64 pos = start; pos < end && pos < total; pos += blockSize)
        {
            const int count = static_cast<int> (std::min<juce::int64> ({ blockSize, end - pos, total - pos }));
            reader.read (&block, 0, count, pos, true, true);

            for (int ch = 0; ch < block.getNumChannels(); ++ch)
            {
                const auto range = juce::FloatVectorOperations::findMinAndMax (block.getReadPointer (ch), count);
                lowest = std::min (lowest, range.getStart());
                highest = std::max (highest, range.getEnd());
            }
        }

        const auto scale = [] (float v) { return juce::jlimit (-127, 127, juce::roundToInt (v * 127.0f)); };
        peaks.min[static_cast<size_t> (b)] = scale (lowest);
        peaks.max[static_cast<size_t> (b)] = scale (highest);
    }

    return peaks;
}
