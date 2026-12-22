#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

/** A low frequency oscillator for one voice: a slow wave, -1 to 1, that the voice uses to move the cutoff, the pitch or the
    volume. Sine, triangle, square, saw up, saw down, or sample and hold (a new random value every cycle).

    The phase starts again with every note (plus a phase offset), so each note begins its wave at the same place. The output
    glides over about a millisecond, so the square wave and the random steps do not click.

    Audio thread: no allocation, no locks. */
class Lfo
{
public:
    enum class Shape { sine, triangle, square, sawUp, sawDown, sampleHold };

    /** What the LFO moves. Off leaves everything as it is. */
    enum class Destination { off, cutoff, pitch, volume };

    static constexpr int shapeCount = 6;
    static constexpr int divisionCount = 8;
    static constexpr float minRateHz = 0.05f;
    static constexpr float maxRateHz = 20.0f;

    /** How many beats one cycle lasts when the rate follows the tempo: a sixteenth, an eighth, a quarter and a half note, then 1, 2, 4 and 8 bars (a bar is 4 beats). */
    static float divisionBeats (int division) noexcept
    {
        constexpr float beats[divisionCount] = { 0.25f, 0.5f, 1.0f, 2.0f, 4.0f, 8.0f, 16.0f, 32.0f };
        return beats[std::clamp (division, 0, divisionCount - 1)];
    }

    /** Cycles per second: the rate in Hz, or, in sync, what the tempo and the division give. */
    static float cyclesPerSecond (bool sync, float rateHz, int division, double bpm) noexcept
    {
        if (sync)
            return static_cast<float> (bpm / 60.0) / divisionBeats (division);
        return std::clamp (rateHz, minRateHz, maxRateHz);
    }

    /** How far the cutoff moves at full amount (0..1), each way, in octaves. */
    static float cutoffOctaves (float amount) noexcept { return 4.0f * std::clamp (amount, 0.0f, 1.0f); }

    /** The pitch moves by the square of the amount, so the small, vibrato-sized values are easy to set: up to 12 semitones each way. */
    static float pitchSemitones (float amount) noexcept
    {
        const float a = std::clamp (amount, 0.0f, 1.0f);
        return 12.0f * a * a;
    }

    /** The volume factor, 0..1: the wave as tremolo. At amount 1 it swings from silence to the full level; the top of the wave is always the full level. */
    static float volumeFactor (float amount, float wave) noexcept
    {
        return 1.0f - std::clamp (amount, 0.0f, 1.0f) * (1.0f - 0.5f * (wave + 1.0f));
    }

    void setSampleRate (double newRate)
    {
        sampleRate = newRate;
        glide = 1.0f - std::exp (-1.0f / (0.001f * static_cast<float> (sampleRate)));
    }

    void setShape (Shape newShape) noexcept { shape = newShape; }

    /** Starts the wave again, `offset` of a cycle (0..1) in. `seed` makes the random shape differ from note to note. */
    void retrigger (float offset, std::uint32_t seed) noexcept
    {
        phase = offset - std::floor (offset);
        random = seed * 2654435761u + 1u;
        held = nextRandom();
        output = rawWave(); // no glide into the first value: the note starts on the wave
    }

    /** One sample of the wave, -1..1, for a rate of `cyclesPerSecond`. */
    float next (float cyclesPerSecond) noexcept
    {
        phase += cyclesPerSecond / static_cast<float> (sampleRate);
        if (phase >= 1.0f)
        {
            phase -= std::floor (phase);
            held = nextRandom();
        }
        output += (rawWave() - output) * glide;
        return output;
    }

private:
    float rawWave() const noexcept
    {
        switch (shape)
        {
            case Shape::sine:       return std::sin (6.28318530718f * phase);
            case Shape::triangle:   return phase < 0.5f ? 4.0f * phase - 1.0f : 3.0f - 4.0f * phase;
            case Shape::square:     return phase < 0.5f ? 1.0f : -1.0f;
            case Shape::sawUp:      return 2.0f * phase - 1.0f;
            case Shape::sawDown:    return 1.0f - 2.0f * phase;
            case Shape::sampleHold: return held;
        }
        return 0.0f;
    }

    // xorshift32: a few instructions, no state outside this object.
    float nextRandom() noexcept
    {
        random ^= random << 13;
        random ^= random >> 17;
        random ^= random << 5;
        return static_cast<float> (random >> 8) / static_cast<float> (1u << 23) - 1.0f;
    }

    double sampleRate = 44100.0;
    float glide = 0.02f;
    Shape shape = Shape::sine;
    float phase = 0.0f;
    float held = 0.0f;
    float output = 0.0f;
    std::uint32_t random = 1u;
};
