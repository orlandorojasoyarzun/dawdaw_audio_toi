#pragma once

#include <algorithm>
#include <cmath>

/** Keeps the master from going past full scale. The mix is no longer turned down to leave room for many voices, so a loud
    moment would clip; the limiter turns it down just enough, at once, and lets go slowly. No allocation, safe on the audio thread. */
class Limiter
{
public:
    static constexpr float ceiling = 0.98f;      // the loudest the output gets
    static constexpr double releaseSeconds = 0.1; // how long the gain takes to come back after a peak

    void setSampleRate (double rate)
    {
        release = static_cast<float> (1.0 - std::exp (-1.0 / (releaseSeconds * rate)));
        gain = 1.0f;
    }

    /** Limits `numSamples` of a stereo pair in place. */
    void process (float* left, float* right, int numSamples)
    {
        for (int i = 0; i < numSamples; ++i)
        {
            const float peak = std::max (std::abs (left[i]), std::abs (right[i]));
            const float needed = peak > ceiling ? ceiling / peak : 1.0f;
            gain = std::min (needed, gain + (1.0f - gain) * release); // down at once, up slowly, never above what this sample allows
            left[i] *= gain;
            right[i] *= gain;
        }
    }

private:
    float gain = 1.0f;
    float release = 0.0005f;
};
