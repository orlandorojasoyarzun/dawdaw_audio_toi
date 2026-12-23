#include "../src/Filter.h"
#include "Check.h"
#include "Tests.h"

#include <cmath>
#include <cstdio>
#include <vector>

namespace
{
constexpr double rate = 44100.0;
constexpr double pi = 3.14159265358979323846;

size_t samples (double seconds) { return static_cast<size_t> (std::lround (seconds * rate)); }

// How much of a sine of `freq` Hz gets through, as a ratio of amplitudes, once the filter has settled.
float gainAt (Filter::Type type, float cutoff, float resonance, float freq)
{
    Filter f;
    f.setSampleRate (rate);
    f.reset();
    double in = 0.0, out = 0.0;
    for (size_t i = 0; i < samples (0.4); ++i)
    {
        if (i % Filter::controlInterval == 0)
            f.setTarget (type, cutoff, 0.0f, resonance);
        const float x = static_cast<float> (std::sin (2.0 * pi * freq * static_cast<double> (i) / rate));
        const float y = f.process (x, 0);
        if (i >= samples (0.1))
        {
            in += static_cast<double> (x) * x;
            out += static_cast<double> (y) * y;
        }
    }
    return static_cast<float> (std::sqrt (out / in));
}

float decibels (float gain) { return 20.0f * std::log10 (gain); }

// Exactly equal, for the checks that mean exactly: a filter that is off must hand the sample back unchanged.
bool same (float a, float b) { return ! (a < b || b < a); }

void lowPassLetsTheLowsThrough()
{
    std::printf ("low pass\n");
    const float cutoff = 1000.0f;
    CHECK (gainAt (Filter::Type::lowPass, cutoff, 0.0f, cutoff / 8) > 0.94f, "an octave-and-more below the cutoff: %f", gainAt (Filter::Type::lowPass, cutoff, 0.0f, cutoff / 8));
    CHECK (gainAt (Filter::Type::lowPass, cutoff, 0.0f, cutoff) > 0.65f && gainAt (Filter::Type::lowPass, cutoff, 0.0f, cutoff) < 0.75f, "at the cutoff it is about -3 dB: %f", gainAt (Filter::Type::lowPass, cutoff, 0.0f, cutoff));
    CHECK (gainAt (Filter::Type::lowPass, cutoff, 0.0f, cutoff * 4) < 0.1f, "two octaves above: %f dB", decibels (gainAt (Filter::Type::lowPass, cutoff, 0.0f, cutoff * 4)));
}

void highPassLetsTheHighsThrough()
{
    std::printf ("high pass\n");
    const float cutoff = 1000.0f;
    CHECK (gainAt (Filter::Type::highPass, cutoff, 0.0f, cutoff * 8) > 0.94f, "above: %f", gainAt (Filter::Type::highPass, cutoff, 0.0f, cutoff * 8));
    CHECK (gainAt (Filter::Type::highPass, cutoff, 0.0f, cutoff / 4) < 0.1f, "two octaves below: %f dB", decibels (gainAt (Filter::Type::highPass, cutoff, 0.0f, cutoff / 4)));
}

void bandPassPicksTheCutoff()
{
    std::printf ("band pass\n");
    const float cutoff = 1000.0f;
    const float at = gainAt (Filter::Type::bandPass, cutoff, 0.5f, cutoff);
    CHECK (at > 2.0f * gainAt (Filter::Type::bandPass, cutoff, 0.5f, cutoff / 8), "stronger than far below: %f", at);
    CHECK (at > 2.0f * gainAt (Filter::Type::bandPass, cutoff, 0.5f, cutoff * 8), "stronger than far above: %f", at);
}

void bandPassHasUnityGainAtTheCutoffWhateverTheResonance()
{
    std::printf ("band pass level\n");
    for (float resonance : { 0.0f, 0.5f, 0.9f })
    {
        const float at = gainAt (Filter::Type::bandPass, 1000.0f, resonance, 1000.0f);
        CHECK (std::abs (at - 1.0f) < 0.05f, "gain at the cutoff with resonance %f: %f", resonance, at);
    }
    // More resonance narrows the band: the same distance from the cutoff lets less through.
    CHECK (gainAt (Filter::Type::bandPass, 1000.0f, 0.9f, 2000.0f) < gainAt (Filter::Type::bandPass, 1000.0f, 0.0f, 2000.0f), "a narrower band at higher resonance");
}

void resonanceMakesAPeakAtTheCutoff()
{
    std::printf ("resonance\n");
    const float flat = gainAt (Filter::Type::lowPass, 1000.0f, 0.0f, 1000.0f);
    const float peak = gainAt (Filter::Type::lowPass, 1000.0f, 0.9f, 1000.0f);
    CHECK (peak > 3.0f * flat, "peak %f against flat %f", peak, flat);
    // Far below the cutoff the passband stays where it was.
    CHECK (std::abs (gainAt (Filter::Type::lowPass, 1000.0f, 0.9f, 100.0f) - 1.0f) < 0.1f, "passband: %f", gainAt (Filter::Type::lowPass, 1000.0f, 0.9f, 100.0f));
}

void offChangesNothing()
{
    std::printf ("off\n");
    Filter f;
    f.setSampleRate (rate);
    f.reset();
    bool unchanged = true;
    for (size_t i = 0; i < 2000; ++i)
    {
        if (i % Filter::controlInterval == 0)
            f.setTarget (Filter::Type::off, 500.0f, 0.0f, 0.9f);
        const float x = std::sin (static_cast<float> (i) * 0.37f);
        unchanged = unchanged && ::same (f.process (x, 0), x);
    }
    CHECK (unchanged, "the output is not the input");
}

void staysFiniteWhateverItIsToldAndFed()
{
    std::printf ("stability\n");
    for (auto type : { Filter::Type::lowPass, Filter::Type::highPass, Filter::Type::bandPass })
    {
        Filter f;
        f.setSampleRate (rate);
        f.reset();
        unsigned seed = 12345;
        const auto random = [&seed] { seed = seed * 1664525u + 1013904223u; return static_cast<float> (seed >> 8) / static_cast<float> (1u << 24); };
        float biggest = 0.0f;
        bool finite = true;
        for (size_t i = 0; i < samples (3.0); ++i)
        {
            if (i % Filter::controlInterval == 0) // the cutoff and the resonance jump about at every call
                f.setTarget (type, random() < 0.5f ? 5.0f : 99999.0f * random(), (random() - 0.5f) * 40.0f, random() * 2.0f - 0.5f);
            const float y = f.process (random() * 2.0f - 1.0f, static_cast<int> (i & 1));
            finite = finite && std::isfinite (y);
            biggest = std::max (biggest, std::abs (y));
        }
        CHECK (finite, "a sample was not a number");
        CHECK (biggest < 60.0f, "the output blew up: %f", biggest);
    }
}

void cutoffAboveNyquistIsHeldBack()
{
    std::printf ("cutoff near the top\n");
    Filter f;
    f.setSampleRate (22050.0); // half the usual rate: 20 kHz is beyond its Nyquist
    f.reset();
    bool finite = true;
    for (size_t i = 0; i < 4000; ++i)
    {
        if (i % Filter::controlInterval == 0)
            f.setTarget (Filter::Type::lowPass, 20000.0f, 4.0f, 0.5f);
        finite = finite && std::isfinite (f.process (std::sin (static_cast<float> (i) * 0.9f), 0));
    }
    CHECK (finite, "not a number");
}

// `octaves` is what the filter's envelope adds to the cutoff: one octave up must sound like doubling the knob.
float gainWithOctaves (float cutoff, float octaves, float freq)
{
    Filter f;
    f.setSampleRate (rate);
    f.reset();
    double in = 0.0, out = 0.0;
    for (size_t i = 0; i < samples (0.4); ++i)
    {
        if (i % Filter::controlInterval == 0)
            f.setTarget (Filter::Type::lowPass, cutoff, octaves, 0.0f);
        const float x = static_cast<float> (std::sin (2.0 * pi * freq * static_cast<double> (i) / rate));
        const float y = f.process (x, 0);
        if (i >= samples (0.1))
        {
            in += static_cast<double> (x) * x;
            out += static_cast<double> (y) * y;
        }
    }
    return static_cast<float> (std::sqrt (out / in));
}

void modulationIsInOctaves()
{
    std::printf ("cutoff modulation\n");
    const float plain = gainAt (Filter::Type::lowPass, 2000.0f, 0.0f, 3000.0f);
    CHECK (std::abs (gainWithOctaves (1000.0f, 1.0f, 3000.0f) - plain) < 0.01f, "+1 octave on 1 kHz: %f, a 2 kHz knob gives %f", gainWithOctaves (1000.0f, 1.0f, 3000.0f), plain);
    const float lower = gainAt (Filter::Type::lowPass, 500.0f, 0.0f, 700.0f);
    CHECK (std::abs (gainWithOctaves (2000.0f, -2.0f, 700.0f) - lower) < 0.01f, "-2 octaves on 2 kHz: %f, a 500 Hz knob gives %f", gainWithOctaves (2000.0f, -2.0f, 700.0f), lower);
    CHECK (std::abs (gainWithOctaves (1000.0f, 0.0f, 3000.0f) - gainAt (Filter::Type::lowPass, 1000.0f, 0.0f, 3000.0f)) < 0.001f, "no octaves: nothing changes");
    // Far past either end it is held where the filter still works, not turned into nonsense.
    CHECK (std::isfinite (gainWithOctaves (15000.0f, 8.0f, 3000.0f)) && gainWithOctaves (15000.0f, 8.0f, 3000.0f) > 0.9f, "wide open: %f", gainWithOctaves (15000.0f, 8.0f, 3000.0f));
    CHECK (gainWithOctaves (100.0f, -8.0f, 3000.0f) < 0.01f, "shut: %f", gainWithOctaves (100.0f, -8.0f, 3000.0f));
}

void currentHzIsWhereTheCutoffIs()
{
    std::printf ("current cutoff\n");
    Filter f;
    f.setSampleRate (rate);
    f.reset();
    f.setTarget (Filter::Type::lowPass, 1000.0f, 0.0f, 0.2f);
    CHECK (std::abs (f.currentHz() - 1000.0f) < 1.0f, "the knob alone: %f", f.currentHz());
    f.setTarget (Filter::Type::lowPass, 1000.0f, 1.0f, 0.2f);
    CHECK (std::abs (f.currentHz() - 2000.0f) < 2.0f, "+1 octave from the envelope or the LFO: %f", f.currentHz());
    f.setTarget (Filter::Type::lowPass, 1000.0f, -2.0f, 0.2f);
    CHECK (std::abs (f.currentHz() - 250.0f) < 1.0f, "-2 octaves: %f", f.currentHz());
    f.setTarget (Filter::Type::lowPass, 1000.0f, 20.0f, 0.2f);
    CHECK (f.currentHz() <= 20000.0f, "held to the top: %f", f.currentHz());
}

void aKnobJumpDoesNotClick()
{
    std::printf ("cutoff jump\n");
    Filter f;
    f.setSampleRate (rate);
    f.reset();
    float last = 0.0f, biggestStep = 0.0f;
    for (size_t i = 0; i < samples (0.3); ++i)
    {
        if (i % Filter::controlInterval == 0)
            f.setTarget (Filter::Type::lowPass, i < samples (0.15) ? 200.0f : 12000.0f, 0.0f, 0.2f);
        const float y = f.process (static_cast<float> (std::sin (2.0 * pi * 150.0 * static_cast<double> (i) / rate)), 0);
        if (i > 0)
            biggestStep = std::max (biggestStep, std::abs (y - last));
        last = y;
    }
    // A 150 Hz sine moves at most 0.021 per sample; opening the filter lets it through louder, which is a slow change.
    CHECK (biggestStep < 0.06f, "biggest step between samples: %f", biggestStep);
}

void aNewNoteStartsFromItsOwnCutoff()
{
    std::printf ("reset\n");
    Filter f;
    f.setSampleRate (rate);
    f.reset();
    for (size_t i = 0; i < samples (0.1); ++i)
    {
        if (i % Filter::controlInterval == 0)
            f.setTarget (Filter::Type::lowPass, 100.0f, 0.0f, 0.0f); // a closed filter, from the last note
        f.process (0.5f, 0);
    }

    f.reset(); // the next note: its filter is wide open from the first sample
    double in = 0.0, out = 0.0;
    for (size_t i = 0; i < samples (0.05); ++i)
    {
        if (i % Filter::controlInterval == 0)
            f.setTarget (Filter::Type::lowPass, 15000.0f, 0.0f, 0.0f);
        const float x = static_cast<float> (std::sin (2.0 * pi * 3000.0 * static_cast<double> (i) / rate));
        const float y = f.process (x, 0);
        if (i >= samples (0.01))
        {
            in += static_cast<double> (x) * x;
            out += static_cast<double> (y) * y;
        }
    }
    CHECK (std::sqrt (out / in) > 0.9, "gain at 3 kHz with the filter open: %f", std::sqrt (out / in));
}

void channelsDoNotLeakIntoEachOther()
{
    std::printf ("stereo\n");
    Filter f;
    f.setSampleRate (rate);
    f.reset();
    float biggestRight = 0.0f;
    for (size_t i = 0; i < 4000; ++i)
    {
        if (i % Filter::controlInterval == 0)
            f.setTarget (Filter::Type::bandPass, 800.0f, 0.0f, 0.7f);
        f.process (std::sin (static_cast<float> (i) * 0.2f), 0);
        biggestRight = std::max (biggestRight, std::abs (f.process (0.0f, 1)));
    }
    CHECK (same (biggestRight, 0.0f), "the silent channel made sound: %f", biggestRight);
}
} // namespace

void runFilterTests()
{
    lowPassLetsTheLowsThrough();
    highPassLetsTheHighsThrough();
    bandPassPicksTheCutoff();
    bandPassHasUnityGainAtTheCutoffWhateverTheResonance();
    resonanceMakesAPeakAtTheCutoff();
    offChangesNothing();
    staysFiniteWhateverItIsToldAndFed();
    cutoffAboveNyquistIsHeldBack();
    modulationIsInOctaves();
    currentHzIsWhereTheCutoffIs();
    aKnobJumpDoesNotClick();
    aNewNoteStartsFromItsOwnCutoff();
    channelsDoNotLeakIntoEachOther();
}
