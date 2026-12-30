#include "../src/Slicer.h"
#include "Check.h"
#include "Tests.h"

#include <cmath>
#include <cstdio>

namespace
{
constexpr double rate = 44100.0;

void testGridByBeats()
{
    // 4 beats over the whole file
    auto quarters = Slicer::gridPoints (0.0f, 1.0f, 2.0, 4.0, 120.0, 1.0);
    CHECK (quarters.size() == 4 && std::abs (quarters[1] - 0.25f) < 1e-6f, "quarters: %d points", static_cast<int> (quarters.size()));
    auto eighths = Slicer::gridPoints (0.0f, 1.0f, 2.0, 4.0, 120.0, 0.5);
    CHECK (eighths.size() == 8, "eighths: %d points", static_cast<int> (eighths.size()));
    auto sixteenths = Slicer::gridPoints (0.0f, 1.0f, 2.0, 4.0, 120.0, 0.25);
    CHECK (sixteenths.size() == 16 && std::abs (sixteenths[15] - 15.0f / 16.0f) < 1e-6f, "sixteenths: %d points", static_cast<int> (sixteenths.size()));
}

void testGridInsideStartAndEnd()
{
    // the loop between 0.5 and 1 lasts 2 beats: two quarter notes, the first at START
    auto points = Slicer::gridPoints (0.5f, 1.0f, 4.0, 2.0, 120.0, 1.0);
    CHECK (points.size() == 2 && std::abs (points[0] - 0.5f) < 1e-6f && std::abs (points[1] - 0.75f) < 1e-6f, "got %d points", static_cast<int> (points.size()));
}

void testGridByTempoWhenBeatsIsOff()
{
    // 2 seconds at 120 bpm are 4 beats
    auto points = Slicer::gridPoints (0.0f, 1.0f, 2.0, 0.0, 120.0, 1.0);
    CHECK (points.size() == 4, "tempo grid: %d points", static_cast<int> (points.size()));
    // 1 second at 90 bpm is 1.5 beats: a point at beat 0 and one at beat 1, none on the half
    auto partial = Slicer::gridPoints (0.0f, 1.0f, 1.0, 0.0, 90.0, 1.0);
    CHECK (partial.size() == 2 && std::abs (partial[1] - 1.0f / 1.5f) < 1e-5f, "partial grid: %d points", static_cast<int> (partial.size()));
}

void testGridCappedAt32()
{
    auto points = Slicer::gridPoints (0.0f, 1.0f, 8.0, 16.0, 120.0, 0.25); // 64 sixteenths
    CHECK (static_cast<int> (points.size()) == SampleParams::maxSlices, "%d points", static_cast<int> (points.size()));
}

// `hits` bursts of noise at the given seconds, each fading out in 80 ms, on silence.
juce::AudioBuffer<float> burstsAt (double seconds, std::initializer_list<double> hits)
{
    juce::AudioBuffer<float> data (1, static_cast<int> (seconds * rate));
    data.clear();
    std::uint32_t state = 12345;
    for (const double at : hits)
        for (int i = 0; i < static_cast<int> (0.08 * rate); ++i)
        {
            state = state * 1664525u + 1013904223u;
            const float noise = static_cast<float> (state >> 8) / 8388608.0f - 1.0f;
            const int index = static_cast<int> (at * rate) + i;
            if (index < data.getNumSamples())
                data.setSample (0, index, 0.8f * noise * (1.0f - static_cast<float> (i) / static_cast<float> (0.08 * rate)));
        }
    return data;
}

void testFindsTheHits()
{
    const auto data = burstsAt (2.0, { 0.5, 1.0, 1.5 });
    const auto points = Slicer::transientPoints (data, rate, 0.0f, 1.0f, 0.5f);
    CHECK (points.size() == 4, "expected the start and 3 hits, got %d", static_cast<int> (points.size()));
    if (points.size() == 4)
    {
        CHECK (std::abs (points[0]) < 1e-6f, "first point is not the start");
        for (size_t i = 1; i < 4; ++i)
        {
            const double expected = 0.5 * static_cast<double> (i) / 2.0; // fraction of 2 seconds: 0.25, 0.5, 0.75
            CHECK (std::abs (points[i] - expected) < 0.006 && points[i] <= expected + 0.0005, "hit %d at %f, expected just before %f", static_cast<int> (i), points[i], expected);
        }
    }
}

void testSilenceAndRegion()
{
    juce::AudioBuffer<float> silence (1, static_cast<int> (rate));
    silence.clear();
    CHECK (Slicer::transientPoints (silence, rate, 0.0f, 1.0f, 1.0f).size() == 1, "points found in silence");

    // only the hits between START and END count
    const auto data = burstsAt (2.0, { 0.5, 1.0, 1.5 });
    const auto points = Slicer::transientPoints (data, rate, 0.4f, 0.9f, 0.5f);
    CHECK (points.size() == 3 && std::abs (points[0] - 0.4f) < 1e-6f, "region 0.4..0.9: %d points", static_cast<int> (points.size()));
}

void testSensitivity()
{
    // a hit only 10 dB over a steady noise is found with a high sensitivity, and not with a low one
    juce::AudioBuffer<float> data (1, static_cast<int> (2.0 * rate));
    std::uint32_t state = 99;
    for (int i = 0; i < data.getNumSamples(); ++i)
    {
        state = state * 1664525u + 1013904223u;
        const float noise = static_cast<float> (state >> 8) / 8388608.0f - 1.0f;
        const bool hit = i >= static_cast<int> (1.0 * rate) && i < static_cast<int> (1.08 * rate);
        data.setSample (0, i, noise * (hit ? 0.32f : 0.1f));
    }
    const auto low = Slicer::transientPoints (data, rate, 0.0f, 1.0f, 0.0f);
    const auto high = Slicer::transientPoints (data, rate, 0.0f, 1.0f, 1.0f);
    CHECK (low.size() == 1, "low sensitivity found %d points", static_cast<int> (low.size()));
    CHECK (high.size() >= 2, "high sensitivity found %d points", static_cast<int> (high.size()));
}
} // namespace

void runSlicerTests()
{
    testGridByBeats();
    testGridInsideStartAndEnd();
    testGridByTempoWhenBeatsIsOff();
    testGridCappedAt32();
    testFindsTheHits();
    testSilenceAndRegion();
    testSensitivity();
}
