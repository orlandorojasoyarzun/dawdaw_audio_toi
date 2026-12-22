#pragma once

#include <algorithm>

/** The volume envelope of one note: attack, decay, sustain, release. Straight lines, no JUCE.

    It exists instead of juce::ADSR because the voice sets the knobs again on every block (so turning one is heard at
    once), and juce::ADSR recomputes its release speed from the sustain level when that happens: a note released while
    still in its attack or decay then fades at the wrong speed, and with sustain at 0 it is cut dead.
    Here the release speed is fixed when the note is let go, from the level it is at, whatever the knobs do later.

    Audio thread: no allocation, no locks. */
class Envelope
{
public:
    struct Parameters
    {
        float attack = 0.002f;  // seconds, 0 up to 1
        float decay = 0.0f;     // seconds, 1 down to sustain
        float sustain = 1.0f;   // level 0..1
        float release = 0.08f;  // seconds, from the level at note-off down to 0
    };

    // Shortest ramps. A step would click, so a decay of 0 is still a very quick slide, and a change of the sustain
    // level while a note is held glides over the same short time.
    static constexpr float minRampSeconds = 0.003f;
    static constexpr float minAttackSeconds = 0.001f; // SampleParams does not go lower either

    void setSampleRate (double newRate) { sampleRate = newRate; recalculate(); }

    /** Safe to call as often as wanted, also while the note sounds: a release already under way is not touched. */
    void setParameters (const Parameters& newParameters)
    {
        parameters = newParameters;
        recalculate();
    }

    /** Starts from wherever the level is now, so a note that takes over a fading voice does not click. */
    void noteOn() noexcept { state = State::attack; }

    void noteOff() noexcept
    {
        if (state == State::idle || state == State::release)
            return;

        // The whole way down takes `release` seconds, from this level, whatever the sustain is.
        releaseStep = level / std::max (minRampSeconds, parameters.release) / static_cast<float> (sampleRate);
        state = level > 0.0f ? State::release : State::idle;
    }

    void reset() noexcept
    {
        level = 0.0f;
        state = State::idle;
    }

    bool isActive() const noexcept { return state != State::idle; }

    float getNextSample() noexcept
    {
        switch (state)
        {
            case State::idle:
                break;

            case State::attack:
                level += attackStep;
                if (level >= 1.0f)
                {
                    level = 1.0f;
                    state = State::decay;
                }
                break;

            case State::decay:
                level -= decayStep;
                if (level <= parameters.sustain)
                {
                    // Landed on the sustain level, or the knob went up past the level: then the glide takes over.
                    if (parameters.sustain - level < decayStep)
                        level = parameters.sustain;
                    state = State::sustain;
                }
                break;

            case State::sustain:
                // Follows the sustain knob, gliding, so moving it while a note is held does not click.
                if (level < parameters.sustain)
                    level = std::min (parameters.sustain, level + glideStep);
                else
                    level = std::max (parameters.sustain, level - glideStep);
                break;

            case State::release:
                level -= releaseStep;
                if (level <= 0.0f)
                    reset();
                break;
        }

        return level;
    }

private:
    enum class State { idle, attack, decay, sustain, release };

    void recalculate() noexcept
    {
        const auto perSample = [this] (float distance, float seconds)
        {
            return distance / std::max (minRampSeconds, seconds) / static_cast<float> (sampleRate);
        };

        attackStep = 1.0f / std::max (minAttackSeconds, parameters.attack) / static_cast<float> (sampleRate);
        decayStep = perSample (1.0f - parameters.sustain, parameters.decay);
        glideStep = perSample (1.0f, minRampSeconds);
    }

    Parameters parameters;
    double sampleRate = 44100.0;
    State state = State::idle;
    float level = 0.0f;
    float attackStep = 0.0f;
    float decayStep = 0.0f;
    float glideStep = 0.0f;
    float releaseStep = 0.0f;
};
