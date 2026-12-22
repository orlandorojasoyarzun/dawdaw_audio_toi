#include "../src/Lfo.h"
#include "Check.h"
#include "Tests.h"

#include <cmath>
#include <cstdio>
#include <vector>

namespace
{
constexpr double rate = 44100.0;

size_t samples (double seconds) { return static_cast<size_t> (std::lround (seconds * rate)); }

// `seconds` of the wave at `cycles` per second, from the start of a note.
std::vector<float> run (Lfo::Shape shape, float cycles, double seconds, float offset = 0.0f, std::uint32_t seed = 1)
{
    Lfo lfo;
    lfo.setSampleRate (rate);
    lfo.setShape (shape);
    lfo.retrigger (offset, seed);
    std::vector<float> out;
    for (size_t i = 0; i < samples (seconds); ++i)
        out.push_back (lfo.next (cycles));
    return out;
}

float biggest (const std::vector<float>& v)
{
    float m = 0.0f;
    for (float x : v)
        m = std::max (m, std::abs (x));
    return m;
}

float biggestStep (const std::vector<float>& v)
{
    float step = 0.0f;
    for (size_t i = 1; i < v.size(); ++i)
        step = std::max (step, std::abs (v[i] - v[i - 1]));
    return step;
}

// How many times the wave goes up through zero: one per cycle for the shapes that cross it once.
int risingCrossings (const std::vector<float>& v)
{
    int n = 0;
    for (size_t i = 1; i < v.size(); ++i)
        if (v[i - 1] < 0.0f && v[i] >= 0.0f)
            ++n;
    return n;
}

void sineIsASine()
{
    std::printf ("lfo sine\n");
    const auto v = run (Lfo::Shape::sine, 5.0f, 1.0);
    CHECK (std::abs (biggest (v) - 1.0f) < 0.01f, "peak: %f", biggest (v));
    CHECK (std::abs (v[samples (0.05)] - 1.0f) < 0.02f, "a quarter of the way through a 5 Hz cycle (0.05 s) it is at the top: %f", v[samples (0.05)]);
    CHECK (std::abs (v[samples (0.15)] + 1.0f) < 0.02f, "and at the bottom at three quarters: %f", v[samples (0.15)]);
    CHECK (risingCrossings (v) >= 4 && risingCrossings (v) <= 5, "cycles in a second at 5 Hz: %d", risingCrossings (v));
}

void theRateIsInCyclesPerSecond()
{
    std::printf ("lfo rate\n");
    for (float hz : { 0.5f, 2.0f, 13.0f })
    {
        const auto v = run (Lfo::Shape::triangle, hz, 4.0);
        const float cycles = static_cast<float> (risingCrossings (v));
        CHECK (std::abs (cycles - hz * 4.0f) <= 1.0f, "%f Hz for 4 s gave %f cycles", hz, cycles);
    }
}

void everyShapeStaysInRange()
{
    std::printf ("lfo range\n");
    for (int s = 0; s < Lfo::shapeCount; ++s)
    {
        const auto v = run (static_cast<Lfo::Shape> (s), 3.7f, 5.0);
        CHECK (biggest (v) <= 1.0001f, "shape %d goes past 1: %f", s, biggest (v));
        CHECK (biggest (v) > 0.5f, "shape %d never gets far from zero: %f", s, biggest (v));
    }
}

void squareSpendsHalfTheCycleAtEachEnd()
{
    std::printf ("lfo square\n");
    const auto v = run (Lfo::Shape::square, 2.0f, 1.0);
    size_t high = 0;
    for (float x : v)
        if (x > 0.0f)
            ++high;
    CHECK (std::abs (static_cast<double> (high) / static_cast<double> (v.size()) - 0.5) < 0.03, "share of the time above zero: %f", static_cast<double> (high) / static_cast<double> (v.size()));
    // The edge glides over about a millisecond: not a step of 2 in one sample.
    CHECK (biggestStep (v) < 0.2f, "biggest step between samples: %f", biggestStep (v));
}

void sawsRunOppositeWays()
{
    std::printf ("lfo saws\n");
    const auto up = run (Lfo::Shape::sawUp, 1.0f, 0.9);
    const auto down = run (Lfo::Shape::sawDown, 1.0f, 0.9);
    CHECK (up[samples (0.8)] > up[samples (0.2)], "the saw up rises: %f then %f", up[samples (0.2)], up[samples (0.8)]);
    CHECK (down[samples (0.8)] < down[samples (0.2)], "the saw down falls: %f then %f", down[samples (0.2)], down[samples (0.8)]);
}

void sampleAndHoldHoldsForACycleAndChangesAtTheNext()
{
    std::printf ("lfo sample and hold\n");
    const auto v = run (Lfo::Shape::sampleHold, 4.0f, 2.0); // 0.25 s per value
    const float first = v[samples (0.12)];
    CHECK (std::abs (v[samples (0.20)] - first) < 0.01f, "held within the cycle: %f then %f", first, v[samples (0.20)]);
    int changes = 0;
    for (size_t i = samples (0.1); i + samples (0.25) < v.size(); i += samples (0.25))
        if (std::abs (v[i + samples (0.25)] - v[i]) > 0.001f)
            ++changes;
    CHECK (changes >= 5, "it changed at %d of 6 cycles", changes);
}

void aNewNoteStartsTheWaveAgain()
{
    std::printf ("lfo retrigger\n");
    Lfo lfo;
    lfo.setSampleRate (rate);
    lfo.setShape (Lfo::Shape::sine);
    lfo.retrigger (0.0f, 1);
    for (size_t i = 0; i < samples (0.3); ++i)
        lfo.next (5.0f);
    lfo.retrigger (0.0f, 2);
    CHECK (std::abs (lfo.next (5.0f)) < 0.01f, "starts again from zero");

    const auto shifted = run (Lfo::Shape::sine, 1.0f, 0.1, 0.25f); // a quarter of a cycle in: the top
    CHECK (shifted[10] > 0.95f, "phase offset 0.25 starts at the top: %f", shifted[10]);
    const auto other = run (Lfo::Shape::sampleHold, 1.0f, 0.1, 0.0f, 99);
    const auto first = run (Lfo::Shape::sampleHold, 1.0f, 0.1, 0.0f, 1);
    CHECK (std::abs (other[50] - first[50]) > 0.001f, "another note, another random value");
}

void syncFollowsTheTempo()
{
    std::printf ("lfo sync\n");
    CHECK (std::abs (Lfo::cyclesPerSecond (true, 1.0f, 2, 120.0) - 2.0f) < 0.001f, "a quarter note at 120 bpm: %f Hz", Lfo::cyclesPerSecond (true, 1.0f, 2, 120.0));
    CHECK (std::abs (Lfo::cyclesPerSecond (true, 1.0f, 4, 120.0) - 0.5f) < 0.001f, "one bar at 120 bpm: %f Hz", Lfo::cyclesPerSecond (true, 1.0f, 4, 120.0));
    CHECK (std::abs (Lfo::cyclesPerSecond (true, 1.0f, 4, 60.0) - 0.25f) < 0.001f, "one bar at 60 bpm: %f Hz", Lfo::cyclesPerSecond (true, 1.0f, 4, 60.0));
    CHECK (std::abs (Lfo::cyclesPerSecond (true, 1.0f, 0, 120.0) - 8.0f) < 0.001f, "a sixteenth at 120 bpm: %f Hz", Lfo::cyclesPerSecond (true, 1.0f, 0, 120.0));
    CHECK (std::abs (Lfo::cyclesPerSecond (false, 7.5f, 4, 120.0) - 7.5f) < 0.001f, "free: the rate itself");
    CHECK (std::abs (Lfo::cyclesPerSecond (false, 500.0f, 0, 120.0) - Lfo::maxRateHz) < 0.001f, "free rate is capped");
}

void theAmountMapsToEachDestination()
{
    std::printf ("lfo amounts\n");
    CHECK (std::abs (Lfo::cutoffOctaves (1.0f) - 4.0f) < 0.001f && std::abs (Lfo::cutoffOctaves (0.5f) - 2.0f) < 0.001f && Lfo::cutoffOctaves (0.0f) < 0.001f, "cutoff octaves");
    CHECK (std::abs (Lfo::pitchSemitones (1.0f) - 12.0f) < 0.001f, "pitch at full amount: %f", Lfo::pitchSemitones (1.0f));
    CHECK (Lfo::pitchSemitones (0.2f) < 0.6f && Lfo::pitchSemitones (0.2f) > 0.4f, "a vibrato-sized amount is under a semitone: %f", Lfo::pitchSemitones (0.2f));
    CHECK (std::abs (Lfo::volumeFactor (1.0f, 1.0f) - 1.0f) < 0.001f, "the top of the wave is the full level");
    CHECK (Lfo::volumeFactor (1.0f, -1.0f) < 0.001f, "the bottom is silence at full amount: %f", Lfo::volumeFactor (1.0f, -1.0f));
    CHECK (std::abs (Lfo::volumeFactor (0.5f, -1.0f) - 0.5f) < 0.001f, "half amount: %f", Lfo::volumeFactor (0.5f, -1.0f));
    CHECK (std::abs (Lfo::volumeFactor (0.0f, -1.0f) - 1.0f) < 0.001f, "no amount, no change");
}
} // namespace

void runLfoTests()
{
    sineIsASine();
    theRateIsInCyclesPerSecond();
    everyShapeStaysInRange();
    squareSpendsHalfTheCycleAtEachEnd();
    sawsRunOppositeWays();
    sampleAndHoldHoldsForACycleAndChangesAtTheNext();
    aNewNoteStartsTheWaveAgain();
    syncFollowsTheTempo();
    theAmountMapsToEachDestination();
}
