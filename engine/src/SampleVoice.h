#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_formats/juce_audio_formats.h>

#include <algorithm>
#include <atomic>
#include <cmath>

/** The audio of one loaded file, shared by every voice that plays it. */
class SampleSound : public juce::SynthesiserSound
{
public:
    // Copies the file into memory (at most two channels), so the reader can be discarded afterwards.
    SampleSound (juce::AudioFormatReader& reader, int rootNoteToUse, double maxSeconds)
        : sourceSampleRate (reader.sampleRate), rootNote (rootNoteToUse)
    {
        const auto length = static_cast<int> (std::min<juce::int64> (reader.lengthInSamples,
                                                                      static_cast<juce::int64> (maxSeconds * reader.sampleRate)));
        data.setSize (juce::jmin (2, static_cast<int> (reader.numChannels)), length);
        reader.read (&data, 0, length, 0, true, true);
    }

    bool appliesToNote (int) override { return true; }
    bool appliesToChannel (int) override { return true; }

    juce::AudioBuffer<float> data;
    const double sourceSampleRate;
    const int rootNote; // the note that plays the file at its original pitch
};

/** Plays a SampleSound at the pitch of the note, with a short fade in and out. */
class SampleVoice : public juce::SynthesiserVoice
{
public:
    bool canPlaySound (juce::SynthesiserSound* sound) override
    {
        return dynamic_cast<SampleSound*> (sound) != nullptr;
    }

    void startNote (int midiNote, float velocity, juce::SynthesiserSound* sound, int) override
    {
        auto* sample = static_cast<SampleSound*> (sound);

        // How many source samples to advance per output sample: one octave up = twice as fast.
        pitchRatio = std::pow (2.0, (midiNote - sample->rootNote) / 12.0)
                   * sample->sourceSampleRate / getSampleRate();
        sourcePosition = 0.0;
        gain = velocity;

        adsr.setSampleRate (getSampleRate());
        adsr.setParameters ({ attackSeconds, 0.0f, 1.0f, releaseSeconds });
        adsr.noteOn();
        position.store (0.0f);
    }

    void stopNote (float, bool allowTailOff) override
    {
        if (allowTailOff)
            adsr.noteOff(); // fade out; renderNextBlock ends the voice when the fade is done
        else
            finish();
    }

    void pitchWheelMoved (int) override {}
    void controllerMoved (int, int) override {}

    // Runs on the audio thread. No allocation, no locks.
    void renderNextBlock (juce::AudioBuffer<float>& output, int startSample, int numSamples) override
    {
        auto* sample = dynamic_cast<SampleSound*> (getCurrentlyPlayingSound().get());
        if (sample == nullptr)
            return;

        const int length = sample->data.getNumSamples();
        if (length == 0)
        {
            finish();
            return;
        }

        const float* left = sample->data.getReadPointer (0);
        const float* right = sample->data.getNumChannels() > 1 ? sample->data.getReadPointer (1) : left;
        float* outLeft = output.getWritePointer (0, startSample);
        float* outRight = output.getNumChannels() > 1 ? output.getWritePointer (1, startSample) : nullptr;

        for (int i = 0; i < numSamples; ++i)
        {
            // Linear interpolation between the two nearest source samples.
            const int index = static_cast<int> (sourcePosition);
            const int next = std::min (index + 1, length - 1);
            const float fraction = static_cast<float> (sourcePosition - index);
            const float level = adsr.getNextSample() * gain;

            outLeft[i] += (left[index] + (left[next] - left[index]) * fraction) * level;
            if (outRight != nullptr)
                outRight[i] += (right[index] + (right[next] - right[index]) * fraction) * level;

            sourcePosition += pitchRatio;
            if (sourcePosition >= length || ! adsr.isActive())
            {
                finish();
                return;
            }
        }

        position.store (static_cast<float> (sourcePosition / length));
    }

    /** How far through the file this voice is, 0..1, or -1 when it is not playing.
        Safe to read from any thread. */
    float playbackPosition() const { return position.load(); }

private:
    void finish()
    {
        clearCurrentNote();
        adsr.reset();
        position.store (-1.0f);
    }

    static constexpr float attackSeconds = 0.002f;
    static constexpr float releaseSeconds = 0.08f; // long enough to avoid a click on note-off

    juce::ADSR adsr;
    double sourcePosition = 0.0;
    double pitchRatio = 1.0;
    float gain = 1.0f;
    std::atomic<float> position { -1.0f };
};
