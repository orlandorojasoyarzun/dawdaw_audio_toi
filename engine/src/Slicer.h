#pragma once

#include <juce_audio_basics/juce_audio_basics.h>

#include "SampleParams.h"

#include <algorithm>
#include <cmath>
#include <vector>

/** Where to put the slice points of a loop: on the beats of the grid, or on the hits in the audio. Pure arithmetic over
    the audio, no state; the command thread calls it and gives the result to SampleParams::setSlices. */
namespace Slicer
{
/** The points of a grid of `noteBeats` (1 = quarter notes, 0.5 = eighths, 0.25 = sixteenths) over the part of the file from
    `from` to `to` (fractions 0..1). That part lasts `beats` beats; with `beats` at 0 (off) it is taken to last as many beats
    as its length in seconds makes at `bpm`. The first point is `from`. At most SampleParams::maxSlices come back. */
inline std::vector<float> gridPoints (float from, float to, double fileSeconds, double beats, double bpm, double noteBeats)
{
    std::vector<float> points;
    if (to <= from || noteBeats <= 0.0)
        return points;

    const double totalBeats = beats > 0.0 ? beats : (to - from) * fileSeconds * bpm / 60.0;
    for (int i = 0; i < SampleParams::maxSlices; ++i)
    {
        const double at = i * noteBeats;
        if (at > totalBeats - 1e-6)
            break; // a point on the very end would be a slice of no length
        points.push_back (static_cast<float> (from + (to - from) * at / totalBeats));
    }
    return points;
}

/** The start of every hit between `from` and `to` (fractions of the file), found as a sudden rise of the loudness: the sound
    is measured every 2 ms over a window of 8 ms, and a point goes where it rises by more than a threshold (in dB) over the last
    few milliseconds. `sensitivity` 0..1 sets that threshold, from 15 dB (only the hardest hits) to 3 dB (nearly every one).
    Hits closer than 50 ms are one; if there are more than fit, the strongest are kept. The first point is always `from`, and
    each is moved to the nearest zero crossing within 2 ms, so that a slice does not start with a click. */
inline std::vector<float> transientPoints (const juce::AudioBuffer<float>& data, double sampleRate, float from, float to, float sensitivity)
{
    const int length = data.getNumSamples();
    std::vector<float> points;
    if (length == 0 || to <= from)
        return points;

    const int firstSample = static_cast<int> (from * static_cast<double> (length));
    const int lastSample = std::min (length, static_cast<int> (to * static_cast<double> (length)));
    points.push_back (from);

    const int hop = std::max (1, static_cast<int> (0.002 * sampleRate));
    const int window = 4 * hop;
    const int frames = (length - window) / hop;
    if (frames < 8)
        return points;

    const float* left = data.getReadPointer (0);
    const float* right = data.getNumChannels() > 1 ? data.getReadPointer (1) : left;
    auto mono = [&] (int i) { return 0.5f * (left[i] + right[i]); };

    // The loudness of every frame, in dB.
    std::vector<float> level (static_cast<size_t> (frames));
    for (int k = 0; k < frames; ++k)
    {
        double sum = 0.0;
        for (int i = k * hop; i < k * hop + window; ++i)
            sum += static_cast<double> (mono (i)) * mono (i);
        level[static_cast<size_t> (k)] = static_cast<float> (10.0 * std::log10 (sum / window + 1e-12));
    }

    // How much louder a frame is than the quietest of the three before it. Silence (under -50 dB) never starts a hit.
    const float threshold = 15.0f - 12.0f * juce::jlimit (0.0f, 1.0f, sensitivity);
    struct Hit
    {
        int sample;
        float strength;
    };
    std::vector<Hit> hits;
    std::vector<float> rise (static_cast<size_t> (frames), 0.0f);
    for (int k = 3; k < frames; ++k)
    {
        const float before = std::min ({ level[static_cast<size_t> (k - 1)], level[static_cast<size_t> (k - 2)], level[static_cast<size_t> (k - 3)] });
        rise[static_cast<size_t> (k)] = level[static_cast<size_t> (k)] > -50.0f ? level[static_cast<size_t> (k)] - before : 0.0f;
    }
    for (int k = 3; k < frames; ++k)
    {
        const float r = rise[static_cast<size_t> (k)];
        bool peak = r >= threshold;
        for (int j = std::max (3, k - 3); peak && j <= std::min (frames - 1, k + 3); ++j)
            peak = rise[static_cast<size_t> (j)] <= r && (rise[static_cast<size_t> (j)] < r || j >= k);
        // The new sound enters in the last hop of the window; start two hops earlier so the attack is not cut.
        const int sample = k * hop + window - 3 * hop;
        if (peak && sample > firstSample + static_cast<int> (0.03 * sampleRate) && sample < lastSample)
            hits.push_back ({ sample, r });
    }

    // Strongest first; a hit within 50 ms of a stronger one is the same hit.
    std::sort (hits.begin(), hits.end(), [] (const Hit& a, const Hit& b) { return a.strength > b.strength; });
    const int gap = static_cast<int> (0.05 * sampleRate);
    std::vector<int> kept;
    for (const auto& hit : hits)
    {
        if (static_cast<int> (kept.size()) >= SampleParams::maxSlices - 1)
            break;
        bool near = false;
        for (const int other : kept)
            near = near || std::abs (other - hit.sample) < gap;
        if (! near)
            kept.push_back (hit.sample);
    }
    std::sort (kept.begin(), kept.end());

    const int reach = static_cast<int> (0.002 * sampleRate);
    for (int sample : kept)
    {
        int best = sample;
        for (int offset = 0; offset <= reach; ++offset) // nearest zero crossing, looking both ways
        {
            for (const int candidate : { sample - offset, sample + offset })
                if (candidate > 0 && candidate + 1 < length && mono (candidate) <= 0.0f && mono (candidate + 1) > 0.0f)
                {
                    best = candidate + 1;
                    offset = reach + 1;
                    break;
                }
        }
        points.push_back (static_cast<float> (best) / static_cast<float> (length));
    }
    return points;
}
} // namespace Slicer
