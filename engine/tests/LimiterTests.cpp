#include "../src/Limiter.h"
#include "Check.h"
#include "Tests.h"

#include <cmath>
#include <cstdio>
#include <vector>

namespace
{
constexpr double rate = 44100.0;

void testQuietPassesUntouched()
{
    Limiter limiter;
    limiter.setSampleRate (rate);
    std::vector<float> left (1000, 0.5f), right (1000, -0.25f);
    limiter.process (left.data(), right.data(), 1000);
    CHECK (std::abs (left[999] - 0.5f) < 1e-6f && std::abs (right[999] + 0.25f) < 1e-6f, "a signal under the ceiling changes: %f %f", left[999], right[999]);
}

void testNeverPassesTheCeiling()
{
    Limiter limiter;
    limiter.setSampleRate (rate);
    std::vector<float> left (4410), right (4410);
    for (size_t i = 0; i < left.size(); ++i)
    {
        left[i] = 3.0f * std::sin (static_cast<float> (i) * 0.05f); // three times full scale
        right[i] = 0.1f;
    }
    limiter.process (left.data(), right.data(), static_cast<int> (left.size()));
    float biggest = 0.0f;
    for (float x : left)
        biggest = std::max (biggest, std::abs (x));
    CHECK (biggest <= Limiter::ceiling + 1e-5f, "the peak is %f, over the ceiling", biggest);
}

void testGainComesBack()
{
    Limiter limiter;
    limiter.setSampleRate (rate);
    std::vector<float> left (44100, 0.2f), right (44100, 0.2f);
    left[0] = 4.0f; // one loud sample, then quiet
    limiter.process (left.data(), right.data(), 44100);
    CHECK (std::abs (left[44099] - 0.2f) < 0.002f, "a second after the peak the level is %f, not back to 0.2", left[44099]);
}
} // namespace

void runLimiterTests()
{
    testQuietPassesUntouched();
    testNeverPassesTheCeiling();
    testGainComesBack();
}
