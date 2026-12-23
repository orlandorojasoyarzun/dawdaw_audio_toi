#pragma once

#include <algorithm>
#include <cmath>

/** A two-pole filter for one voice, stereo: low pass, high pass or band pass, with a cutoff and a resonance.
    It is the "state variable" design in its zero-delay form, which stays stable and well behaved while the cutoff
    sweeps (an envelope does that all the time), unlike the plain biquad.

    The voice hands over what it wants every few samples (`setTarget`): the cutoff of the knob, and how many octaves
    the envelope is adding to it. The knob's cutoff is smoothed, in the log domain as the ear hears pitch, so a jump of
    the knob does not click. The envelope's octaves are not: they are already smooth, and smoothing them would blunt a
    plucky attack of a millisecond.

    Audio thread: no allocation, no locks. */
class Filter
{
public:
    enum class Type { off, lowPass, highPass, bandPass };

    static constexpr float minCutoff = 20.0f;
    static constexpr float maxCutoff = 20000.0f;
    /** The voice calls setTarget this often, in samples. Must be a power of two. */
    static constexpr int controlInterval = 16;

    static Type typeFromNumber (int number) noexcept
    {
        return number == 1 ? Type::lowPass : number == 2 ? Type::highPass : number == 3 ? Type::bandPass : Type::off;
    }

    void setSampleRate (double newRate)
    {
        sampleRate = newRate;
        // About 8 ms for the knob to arrive: slow enough to hide a jump, quick enough to follow a hand.
        smoothing = 1.0f - std::exp (-static_cast<float> (controlInterval) / (0.008f * static_cast<float> (sampleRate)));
    }

    /** Clears what the filter remembers, and makes the next target count at once (a new note starts clean). */
    void reset() noexcept
    {
        for (auto& s : state)
            s = {};
        arrived = false;
    }

    /** `cutoff` in Hz is the knob; `octaves` is what the envelope adds to it (negative takes away). */
    void setTarget (Type newType, float cutoff, float octaves, float resonance) noexcept
    {
        type = newType;
        const float wanted = std::log2 (std::clamp (cutoff, minCutoff, maxCutoff));

        if (! arrived)
        {
            knob = wanted;
            arrived = true;
        }
        else
        {
            knob += (wanted - knob) * smoothing;
        }

        // The highest cutoff that still means something: near half the sample rate the filter stops being one.
        const float top = std::min (maxCutoff, 0.45f * static_cast<float> (sampleRate));
        const float played = std::clamp (knob + octaves, std::log2 (minCutoff), std::log2 (top));
        playedLog = played;

        // Resonance 0 is the flat Butterworth response (Q 0.707); 1 is a strong peak (Q about 20).
        const float q = 0.7071f * std::pow (28.0f, std::clamp (resonance, 0.0f, 1.0f));
        k = 1.0f / q;
        const float g = std::tan (3.14159265f * std::exp2 (played) / static_cast<float> (sampleRate));
        a1 = 1.0f / (1.0f + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
    }

    /** The cutoff the filter is using now, in Hz: the knob's, with the envelope and the LFO added, and held to what still works. */
    float currentHz() const noexcept { return std::exp2 (playedLog); }

    /** One sample of one channel (0 or 1). */
    float process (float input, int channel) noexcept
    {
        if (type == Type::off)
            return input;

        auto& s = state[static_cast<size_t> (channel & 1)];
        const float v3 = input - s.ic2;
        const float v1 = a1 * s.ic1 + a2 * v3;      // band pass, before it is scaled to unity
        const float v2 = s.ic2 + a2 * s.ic1 + a3 * v3; // low pass
        s.ic1 = 2.0f * v1 - s.ic1;
        s.ic2 = 2.0f * v2 - s.ic2;

        switch (type)
        {
            case Type::lowPass:  return v2;
            case Type::bandPass: return k * v1; // unity at the cutoff whatever the resonance: it only narrows the band
            case Type::highPass: return input - k * v1 - v2;
            case Type::off:      break;
        }
        return input;
    }

private:
    struct ChannelState { float ic1 = 0.0f, ic2 = 0.0f; };

    double sampleRate = 44100.0;
    float smoothing = 0.2f;
    Type type = Type::off;
    bool arrived = false;
    float knob = 10.0f; // log2 of the knob's cutoff in Hz, smoothed
    float playedLog = 10.0f; // log2 of the cutoff in use: the knob plus what the envelope and the LFO add
    float k = 1.4142f, a1 = 0.0f, a2 = 0.0f, a3 = 0.0f;
    ChannelState state[2];
};
