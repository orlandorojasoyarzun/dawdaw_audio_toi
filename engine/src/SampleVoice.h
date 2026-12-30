#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_formats/juce_audio_formats.h>

#include "Envelope.h"
#include "Filter.h"
#include "Lfo.h"
#include "SampleParams.h"
#include "TransportClock.h"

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

/** Plays a SampleSound at the pitch of the note, shaped by the track's volume envelope. */
class SampleVoice : public juce::SynthesiserVoice
{
public:
    SampleVoice (const SampleParams& paramsToUse, const TransportClock& clockToUse)
        : params (paramsToUse), clock (clockToUse) {}

    bool canPlaySound (juce::SynthesiserSound* sound) override
    {
        return dynamic_cast<SampleSound*> (sound) != nullptr;
    }

    void startNote (int midiNote, float velocity, juce::SynthesiserSound* sound, int) override
    {
        auto* sample = static_cast<SampleSound*> (sound);

        // Kept so the pitch can be recomputed every block: turning the tune knob is heard at once.
        semitonesFromRoot = midiNote - sample->rootNote;
        sourcePosition = params.start.load() * sample->data.getNumSamples();
        sliceStopFrame = -1.0;

        // With the slicer on, the note picks a slice instead of a pitch: the first slice is the root note, the next one a
        // semitone up. The slice plays at the file's own pitch, from its point to the next one (the last one to the end).
        if (params.slicing())
        {
            const int index = midiNote - sample->rootNote;
            const int count = params.sliceCount.load();
            if (index < 0 || index >= count)
            {
                finish(); // no slice under this note: silence
                return;
            }

            const double length = sample->data.getNumSamples();
            const double from = params.slicePoints[static_cast<size_t> (index)].load();
            double to = index + 1 < count ? params.slicePoints[static_cast<size_t> (index + 1)].load() : params.end.load();
            if (to <= from)
                to = 1.0; // END lies before the slice: play it to the end of the file
            semitonesFromRoot = 0;
            sourcePosition = from * length;
            sliceStopFrame = to * length;
        }
        noteVelocity = velocity;

        adsr.setSampleRate (getSampleRate());
        filterEnvelope.setSampleRate (getSampleRate());
        filter.setSampleRate (getSampleRate());
        filter.reset();
        lfo.setSampleRate (getSampleRate());
        lfo.retrigger (params.lfoPhase.load(), ++noteCounter);
        applyEnvelope();
        adsr.noteOn();
        filterEnvelope.noteOn();
        position.store (static_cast<float> (params.start.load()));
    }

    void stopNote (float, bool allowTailOff) override
    {
        if (allowTailOff)
        {
            adsr.noteOff(); // fade out; renderNextBlock ends the voice when the fade is done
            filterEnvelope.noteOff();
        }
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

        // The knobs are read once per block, not per sample: cheap, and still heard within a few ms.
        applyEnvelope();
        const double endFrame = params.end.load() * static_cast<double> (length);
        float loopFrom = 0.0f;
        float loopTo = 1.0f;
        params.effectiveLoop (loopFrom, loopTo); // inside start..end, so the loop never runs past either
        const double loopStartFrame = loopFrom * static_cast<double> (length);
        const double loopEndFrame = loopTo * static_cast<double> (length);
        const bool slicing = sliceStopFrame >= 0.0; // a slice plays once: it never loops
        const bool looping = ! slicing && params.loop.load();
        const double stopFrame = slicing ? sliceStopFrame : looping ? loopEndFrame : endFrame;
        const double sliceFadeFrames = 0.002 * sample->sourceSampleRate; // the end of a slice is faded, so that cutting it does not click

        // How many source samples to advance per output sample, before the note's pitch is applied.
        // Free: the file's own speed. With BEATS set: the part from start to end must last exactly
        // that many beats at the tempo of this block, so the speed follows the tempo.
        double baseRatio = sample->sourceSampleRate / getSampleRate();
        if (const float beats = params.beats.load(); beats > 0.0f)
        {
            const double sourceFramesPerBeat = (endFrame - params.start.load() * static_cast<double> (length)) / beats;
            const double outputFramesPerBeat = 60.0 * getSampleRate() / clock.blockBpm;
            baseRatio = sourceFramesPerBeat / outputFramesPerBeat;
        }

        // One octave up = twice as fast. At the root note with no tune this factor is exactly 1. With the LFO on the pitch, the
        // ratio is worked out again every few samples, below.
        const float semitones = static_cast<float> (semitonesFromRoot) + params.tune.load();
        double pitchRatio = std::pow (2.0, semitones / 12.0) * baseRatio;
        const float blockGain = noteVelocity * juce::Decibels::decibelsToGain (params.gainDb.load());

        const auto filterType = Filter::typeFromNumber (params.filterType.load());
        const float cutoff = params.cutoff.load();
        const float resonance = params.resonance.load();
        const float filterAmount = params.filterAmount.load();

        // The LFO: what it moves and how far, and its speed for this block (the tempo may have changed).
        const int lfoDest = params.lfoDest.load();
        const float lfoAmount = params.lfoAmount.load();
        lfo.setShape (static_cast<Lfo::Shape> (std::clamp (params.lfoShape.load(), 0, Lfo::shapeCount - 1)));
        const float lfoCycles = Lfo::cyclesPerSecond (params.lfoSync.load() != 0, params.lfoRate.load(), params.lfoDivision.load(), clock.blockBpm);
        float wave = 0.0f;

        const float* left = sample->data.getReadPointer (0);
        const float* right = sample->data.getNumChannels() > 1 ? sample->data.getReadPointer (1) : left;
        float* outLeft = output.getWritePointer (0, startSample);
        float* outRight = output.getNumChannels() > 1 ? output.getWritePointer (1, startSample) : nullptr;

        for (int i = 0; i < numSamples; ++i)
        {
            // Linear interpolation between the two nearest source samples.
            const int index = std::min (static_cast<int> (sourcePosition), length - 1); // never read past the end
            const int next = std::min (index + 1, length - 1);
            const float fraction = static_cast<float> (sourcePosition - index);
            // The wave runs all the time, whatever it moves, so the phase is right when the destination is switched.
            wave = lfo.next (lfoCycles);
            float level = adsr.getNextSample() * blockGain;
            if (slicing)
                level *= static_cast<float> (std::clamp ((stopFrame - sourcePosition) / sliceFadeFrames, 0.0, 1.0));
            if (lfoDest == 3)
                level *= Lfo::volumeFactor (lfoAmount, wave);

            // The filter's envelope runs all the time, so that turning the filter on mid-note finds it in the right place.
            const float opening = filterEnvelope.getNextSample();
            if ((i & (Filter::controlInterval - 1)) == 0)
            {
                const float lfoOctaves = lfoDest == 1 ? wave * Lfo::cutoffOctaves (lfoAmount) : 0.0f;
                filter.setTarget (filterType, cutoff, filterAmount * opening + lfoOctaves, resonance);
                liveCutoff.store (filterType == Filter::Type::off ? -1.0f : filter.currentHz()); // for the screen: see liveCutoffHz

                if (lfoDest == 2)
                    pitchRatio = std::pow (2.0, (semitones + wave * Lfo::pitchSemitones (lfoAmount)) / 12.0) * baseRatio;
            }

            float sampleLeft = left[index] + (left[next] - left[index]) * fraction;
            float sampleRight = right[index] + (right[next] - right[index]) * fraction;
            sampleLeft = filter.process (sampleLeft, 0);
            sampleRight = filter.process (sampleRight, 1);

            outLeft[i] += sampleLeft * level;
            if (outRight != nullptr)
                outRight[i] += sampleRight * level;

            sourcePosition += pitchRatio;

            if (sourcePosition >= stopFrame)
            {
                if (! looping)
                {
                    finish();
                    return;
                }

                // Back into the loop region, keeping the part that went past its end.
                const double loopLength = loopEndFrame - loopStartFrame;
                sourcePosition = loopStartFrame + std::fmod (sourcePosition - loopStartFrame, loopLength);
            }

            if (! adsr.isActive())
            {
                finish();
                return;
            }
        }

        position.store (static_cast<float> (sourcePosition / length));
    }

    // The loop region has a positive length: SampleParams keeps start < end and loopStart < loopEnd.

    /** The cutoff of the filter right now, in Hz, with the envelope and the LFO in it; -1 when the voice is not playing or has no
        filter. Safe to read from any thread. */
    float liveCutoffHz() const { return liveCutoff.load(); }

    /** How far through the file this voice is, 0..1, or -1 when it is not playing.
        Safe to read from any thread. */
    float playbackPosition() const { return position.load(); }

private:
    void finish()
    {
        clearCurrentNote();
        adsr.reset();
        filterEnvelope.reset();
        position.store (-1.0f);
        liveCutoff.store (-1.0f);
    }

    // Turning an envelope knob is heard by the notes that are already sounding, too.
    void applyEnvelope()
    {
        adsr.setParameters ({ params.attack.load(), params.decay.load(), params.sustain.load(), params.release.load() });
        filterEnvelope.setParameters ({ params.filterAttack.load(), params.filterDecay.load(), params.filterSustain.load(), params.filterRelease.load() });
    }

    const SampleParams& params;
    const TransportClock& clock;
    Envelope adsr;
    Envelope filterEnvelope;
    Filter filter;
    Lfo lfo;
    std::uint32_t noteCounter = 0; // a different seed for the random shape at every note
    double sourcePosition = 0.0;
    double sliceStopFrame = -1.0; // where the slice being played ends, in frames; negative when not slicing
    int semitonesFromRoot = 0;
    float noteVelocity = 1.0f;
    std::atomic<float> position { -1.0f };
    std::atomic<float> liveCutoff { -1.0f };
};
