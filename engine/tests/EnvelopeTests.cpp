// Offline checks of the volume envelope, sample by sample. No audio device, no window: `ctest` runs it.

#include "../src/Envelope.h"

#include <juce_audio_basics/juce_audio_basics.h>

#include <cmath>
#include <cstdio>
#include <vector>

namespace
{
int failures = 0;

void report (const char* file, int line, const char* condition)
{
    ++failures;
    std::printf ("  FAIL %s:%d  %s\n", file, line, condition);
}

// Every check says what it saw: the message is a printf format and its values.
#define CHECK(condition, ...)                       \
    do                                              \
    {                                               \
        if (! (condition))                          \
        {                                           \
            report (__FILE__, __LINE__, #condition); \
            std::printf ("    " __VA_ARGS__);       \
            std::printf ("\n");                     \
        }                                           \
    } while (false)

constexpr double rate = 44100.0;
constexpr int block = 512; // what the voice's blocks look like

Envelope make (float attack, float decay, float sustain, float release)
{
    Envelope e;
    e.setSampleRate (rate);
    e.setParameters ({ attack, decay, sustain, release });
    return e;
}

size_t samples (double seconds) { return static_cast<size_t> (std::lround (seconds * rate)); }

// Runs the envelope for `seconds`, setting the same knobs again at every block start, as the voice does.
void run (Envelope& e, const Envelope::Parameters& knobs, double seconds, std::vector<float>& out)
{
    const size_t total = samples (seconds);
    for (size_t i = 0; i < total; ++i)
    {
        if (i % block == 0)
            e.setParameters (knobs);
        out.push_back (e.getNextSample());
    }
}

float last (const std::vector<float>& v) { return v.back(); }

float biggestStep (const std::vector<float>& v)
{
    float step = 0.0f;
    for (size_t i = 1; i < v.size(); ++i)
        step = std::max (step, std::abs (v[i] - v[i - 1]));
    return step;
}

// ---------------------------------------------------------------------------------------------

void attackReachesFullLevelInTheAttackTime()
{
    std::printf ("attack\n");
    const Envelope::Parameters knobs { 0.1f, 0.0f, 1.0f, 0.08f };
    auto e = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    e.noteOn();
    std::vector<float> v;
    run (e, knobs, 0.2, v);

    CHECK (std::abs (v[samples (0.05)] - 0.5f) < 0.01f, "halfway through the attack: %f", v[samples (0.05)]);
    CHECK (std::abs (v[samples (0.1) + 2] - 1.0f) < 0.001f, "end of the attack: %f", v[samples (0.1) + 2]);
}

void decayFallsToSustainAndStaysThere()
{
    std::printf ("decay and sustain\n");
    const Envelope::Parameters knobs { 0.001f, 0.5f, 0.4f, 0.08f };
    auto e = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    e.noteOn();
    std::vector<float> v;
    run (e, knobs, 2.0, v);

    CHECK (std::abs (v[samples (0.001 + 0.25)] - 0.7f) < 0.01f, "halfway down the decay: %f", v[samples (0.251)]);
    CHECK (std::abs (v[samples (0.6)] - 0.4f) < 0.001f, "after the decay: %f", v[samples (0.6)]);
    CHECK (std::abs (last (v) - 0.4f) < 0.0001f, "a long time later: %f", last (v));
}

void noDecayStillDropsToSustainWithoutAStep()
{
    std::printf ("decay of 0 with sustain below full\n");
    const Envelope::Parameters knobs { 0.001f, 0.0f, 0.3f, 0.08f };
    auto e = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    e.noteOn();
    std::vector<float> v;
    run (e, knobs, 0.5, v);

    CHECK (std::abs (last (v) - 0.3f) < 0.0001f, "settles at sustain: %f", last (v));
    // The drop from 1 to 0.3 must be spread over a few ms: one sample would click.
    CHECK (biggestStep (v) < 0.05f, "biggest step between samples: %f", biggestStep (v));
}

void releaseTakesTheReleaseTimeFromSustain()
{
    std::printf ("release from sustain\n");
    const Envelope::Parameters knobs { 0.001f, 0.0f, 0.5f, 0.4f };
    auto e = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    e.noteOn();
    std::vector<float> v;
    run (e, knobs, 0.5, v);
    e.noteOff();
    std::vector<float> tail;
    run (e, knobs, 0.6, tail);

    CHECK (std::abs (tail[samples (0.2)] - 0.25f) < 0.01f, "half the release: %f (want 0.25)", tail[samples (0.2)]);
    CHECK (tail[samples (0.4) + 2] == 0.0f, "silent once the release time is up: %f", tail[samples (0.4) + 2]);
    CHECK (! e.isActive(), "ends the voice when it is silent (active: %d)", e.isActive());
    for (size_t i = 1; i < tail.size(); ++i)
        CHECK (tail[i] <= tail[i - 1], "rose at sample %zu", i);
}

void releaseDuringTheDecayFadesFromWhereItIs()
{
    std::printf ("release in the middle of the decay\n");
    // Sustain 0, so a release speed worked out from the sustain level would be 0 (juce::ADSR then cuts the note dead).
    const Envelope::Parameters knobs { 0.001f, 1.0f, 0.0f, 1.0f };
    auto e = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    e.noteOn();
    std::vector<float> v;
    run (e, knobs, 0.3, v);
    const float at = last (v);
    CHECK (at > 0.6f && at < 0.8f, "level when let go: %f", at);

    e.noteOff();
    std::vector<float> tail;
    run (e, knobs, 1.2, tail);
    CHECK (tail[samples (0.5)] > at * 0.4f && tail[samples (0.5)] < at * 0.6f, "half-way: %f of %f", tail[samples (0.5)], at);
    CHECK (tail[samples (1.0) + 2] == 0.0f, "done after the release time: %f", tail[samples (1.0) + 2]);
    CHECK (tail[samples (0.9)] > 0.0f, "not done early: %f", tail[samples (0.9)]);
}

void releaseDuringTheAttackFadesFromWhereItIs()
{
    std::printf ("release in the middle of the attack\n");
    const Envelope::Parameters knobs { 1.0f, 0.0f, 0.2f, 0.5f };
    auto e = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    e.noteOn();
    std::vector<float> v;
    run (e, knobs, 0.4, v);
    const float at = last (v);
    e.noteOff();
    std::vector<float> tail;
    run (e, knobs, 0.6, tail);

    CHECK (std::abs (at - 0.4f) < 0.01f, "level when let go: %f", at);
    CHECK (std::abs (tail[samples (0.25)] - at * 0.5f) < 0.01f, "half-way: %f", tail[samples (0.25)]);
    CHECK (tail[samples (0.5) + 2] == 0.0f, "done after the release time: %f", tail[samples (0.5) + 2]);
}

void knobsSetAgainEveryBlockChangeNothing()
{
    std::printf ("setting the same knobs at every block\n");
    const Envelope::Parameters knobs { 0.05f, 0.3f, 0.35f, 0.25f };

    auto once = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    auto every = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    once.noteOn();
    every.noteOn();
    std::vector<float> a, b;
    const size_t total = samples (0.7);
    for (size_t i = 0; i < total; ++i)
    {
        if (i % block == 0)
            every.setParameters (knobs);
        a.push_back (once.getNextSample());
        b.push_back (every.getNextSample());
    }
    once.noteOff();
    every.noteOff();
    for (size_t i = 0; i < samples (0.4); ++i)
    {
        if (i % block == 0)
            every.setParameters (knobs);
        a.push_back (once.getNextSample());
        b.push_back (every.getNextSample());
    }

    CHECK (a == b, "the two runs differ (%zu samples)", a.size());
}

void aReleaseUnderWayIgnoresLaterKnobMoves()
{
    std::printf ("moving knobs during a release\n");
    const Envelope::Parameters held { 0.001f, 0.0f, 0.6f, 0.5f };
    auto e = make (held.attack, held.decay, held.sustain, held.release);
    e.noteOn();
    std::vector<float> v;
    run (e, held, 0.3, v);
    e.noteOff();

    std::vector<float> tail;
    const Envelope::Parameters moved { 0.001f, 0.0f, 0.1f, 4.0f }; // sustain and release turned while it fades
    run (e, moved, 0.6, tail);
    CHECK (tail[samples (0.25)] > 0.25f && tail[samples (0.25)] < 0.35f, "half-way down from 0.6: %f", tail[samples (0.25)]);
    CHECK (tail[samples (0.5) + 2] == 0.0f, "still ends when the release it started with is up: %f", tail[samples (0.5) + 2]);
}

void sustainKnobMovedWhileHeldGlidesWithoutAClick()
{
    std::printf ("sustain knob turned while the note is held\n");
    const Envelope::Parameters before { 0.001f, 0.0f, 0.8f, 0.1f };
    auto e = make (before.attack, before.decay, before.sustain, before.release);
    e.noteOn();
    std::vector<float> v;
    run (e, before, 0.3, v);
    const Envelope::Parameters after { 0.001f, 0.0f, 0.2f, 0.1f };
    run (e, after, 0.3, v);

    CHECK (std::abs (last (v) - 0.2f) < 0.0001f, "reaches the new level: %f", last (v));
    CHECK (biggestStep (v) < 0.05f, "no step: %f", biggestStep (v));
}

void aNoteTakingOverAFadingVoiceDoesNotRestartAtZero()
{
    std::printf ("note on while the voice is still fading\n");
    const Envelope::Parameters knobs { 0.1f, 0.0f, 1.0f, 1.0f };
    auto e = make (knobs.attack, knobs.decay, knobs.sustain, knobs.release);
    e.noteOn();
    std::vector<float> v;
    run (e, knobs, 0.5, v);
    e.noteOff();
    run (e, knobs, 0.3, v);
    const float fading = last (v);
    e.noteOn();
    std::vector<float> next;
    run (e, knobs, 0.01, next);

    CHECK (fading > 0.1f, "was fading: %f", fading);
    CHECK (next.front() >= fading - 0.001f, "the new attack starts from the level it was at: %f vs %f", next.front(), fading);
}

void noteOffTwiceOrWithoutANoteIsHarmless()
{
    std::printf ("stray note offs\n");
    auto e = make (0.001f, 0.0f, 1.0f, 0.1f);
    e.noteOff();
    CHECK (! e.isActive(), "idle stays idle (active: %d)", e.isActive());
    e.noteOn();
    std::vector<float> v;
    run (e, { 0.001f, 0.0f, 1.0f, 0.1f }, 0.1, v);
    e.noteOff();
    run (e, { 0.001f, 0.0f, 1.0f, 0.1f }, 0.03, v);
    const float mid = last (v);
    e.noteOff(); // a second one must not restart the fade from the lower level
    run (e, { 0.001f, 0.0f, 1.0f, 0.1f }, 0.03, v);
    CHECK (last (v) < mid && last (v) > 0.0f, "still fading, not restarted: %f then %f", mid, last (v));
}

// ---------------------------------------------------------------------------------------------
// What the voice used to do: juce::ADSR with its knobs set again on every block. Kept as a record of why
// Envelope exists. These do not fail the run; they print what juce::ADSR does.

void showWhatJuceAdsrDoes()
{
    std::printf ("(for the record) juce::ADSR, knobs set at every block, sustain 0, decay 1 s, release 1 s, let go at 0.3 s\n");
    juce::ADSR adsr;
    adsr.setSampleRate (rate);
    const juce::ADSR::Parameters knobs { 0.001f, 1.0f, 0.0f, 1.0f };
    adsr.setParameters (knobs);
    adsr.noteOn();
    float level = 0.0f;
    for (size_t i = 0; i < samples (0.3); ++i)
    {
        if (i % block == 0)
            adsr.setParameters (knobs);
        level = adsr.getNextSample();
    }
    const float atNoteOff = level;
    adsr.noteOff();
    long silentAfter = -1;
    for (size_t i = 0; i < samples (2.0); ++i)
    {
        if (i % block == 0)
            adsr.setParameters (knobs);
        level = adsr.getNextSample();
        if (level == 0.0f && silentAfter < 0)
            silentAfter = static_cast<long> (i);
    }
    std::printf ("  level at note off %.3f, silent %.3f s later (a 1 s release should take 1.000 s)\n", atNoteOff,
                 silentAfter < 0 ? -1.0 : static_cast<double> (silentAfter) / rate);

    // A more ordinary setting: sustain 50 %, decay 0.3 s, release 1 s, let go 0.1 s in, on its way down the decay.
    juce::ADSR b;
    b.setSampleRate (rate);
    const juce::ADSR::Parameters ordinary { 0.001f, 0.3f, 0.5f, 1.0f };
    b.setParameters (ordinary);
    b.noteOn();
    for (size_t i = 0; i < samples (0.1); ++i)
    {
        if (i % block == 0)
            b.setParameters (ordinary);
        level = b.getNextSample();
    }
    const float from = level;
    b.noteOff();
    silentAfter = -1;
    for (size_t i = 0; i < samples (3.0); ++i)
    {
        if (i % block == 0)
            b.setParameters (ordinary);
        if (b.getNextSample() == 0.0f && silentAfter < 0)
            silentAfter = static_cast<long> (i);
    }
    std::printf ("  sustain 50 %%, let go in the decay at %.3f: silent %.3f s later (should be 1.000 s)\n", from,
                 silentAfter < 0 ? -1.0 : static_cast<double> (silentAfter) / rate);
}
} // namespace

int main()
{
    attackReachesFullLevelInTheAttackTime();
    decayFallsToSustainAndStaysThere();
    noDecayStillDropsToSustainWithoutAStep();
    releaseTakesTheReleaseTimeFromSustain();
    releaseDuringTheDecayFadesFromWhereItIs();
    releaseDuringTheAttackFadesFromWhereItIs();
    knobsSetAgainEveryBlockChangeNothing();
    aReleaseUnderWayIgnoresLaterKnobMoves();
    sustainKnobMovedWhileHeldGlidesWithoutAClick();
    aNoteTakingOverAFadingVoiceDoesNotRestartAtZero();
    noteOffTwiceOrWithoutANoteIsHarmless();
    showWhatJuceAdsrDoes();

    if (failures == 0)
        std::printf ("ALL ENVELOPE CHECKS PASSED\n");
    else
        std::printf ("%d ENVELOPE CHECKS FAILED\n", failures);
    return failures == 0 ? 0 : 1;
}
