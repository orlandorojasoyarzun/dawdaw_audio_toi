#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>

#include "Track.h"
#include "TransportClock.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <memory>
#include <vector>

/** Where the transport is, for the UI. Bars and beats count from 1, in 4/4. */
struct TransportState
{
    bool playing = false;
    double bpm = 120.0;
    int bar = 1;
    int beat = 1;
    bool metronome = false;
};

/** The one audio callback: every track adds its sound to the output, then the master gain is applied.
    It also owns the clock. The clock counts audio samples, so everything it starts is sample-exact. */
class Mixer : public juce::AudioIODeviceCallback
{
public:
    static constexpr int numTracks = 8;
    static constexpr double minBpm = 20.0;
    static constexpr double maxBpm = 300.0;
    static constexpr int beatsPerBar = 4;

    Mixer()
    {
        for (int i = 0; i < numTracks; ++i)
            tracks.push_back (std::make_unique<Track> (clock)); // every voice reads the tempo from the clock
    }

    /** `index` must be 0..numTracks-1. */
    Track& track (int index) { return *tracks[static_cast<size_t> (index)]; }
    const Track& track (int index) const { return *tracks[static_cast<size_t> (index)]; }

    void allNotesOff()
    {
        for (auto& t : tracks)
            t->allNotesOff();
    }

    // --- Transport. Call from the command thread; the audio thread follows. ---

    /** Clamps to minBpm..maxBpm and returns the value applied. Takes effect within one block. */
    double setTempo (double bpm)
    {
        bpm = juce::jlimit (minBpm, maxBpm, bpm);
        clock.requestedBpm.store (bpm);
        return bpm;
    }

    /** Starts the clock at bar 1 and every track that has a sample, all in the same instant.
        Does nothing if it is already running. */
    void play() { playRequested.store (true); }

    /** Stops the clock and releases every note. */
    void stop()
    {
        stopRequested.store (true);
        allNotesOff();
    }

    void setMetronome (bool on) { metronomeOn.store (on); }

    TransportState transportState() const
    {
        TransportState state;
        state.playing = playingFlag.load();
        state.bpm = clock.requestedBpm.load();
        state.metronome = metronomeOn.load();
        const auto beats = static_cast<long long> (std::floor (beatsPlayed.load()));
        state.bar = static_cast<int> (beats / beatsPerBar) + 1;
        state.beat = static_cast<int> (beats % beatsPerBar) + 1;
        return state;
    }

    void audioDeviceAboutToStart (juce::AudioIODevice* device) override
    {
        sampleRate = device->getCurrentSampleRate();
        for (auto& t : tracks)
            t->prepare (sampleRate);
    }

    void audioDeviceStopped() override {}

    // Runs on the audio thread, once per buffer. No allocation, no printing in here.
    void audioDeviceIOCallbackWithContext (const float* const*, int,
                                           float* const* output, int numOutputChannels,
                                           int numSamples,
                                           const juce::AudioIODeviceCallbackContext&) override
    {
        for (int ch = 0; ch < numOutputChannels; ++ch)
            if (output[ch] != nullptr)
                juce::FloatVectorOperations::clear (output[ch], numSamples);

        // Render into the first two output channels (stereo); the rest stay silent.
        if (numOutputChannels < 2 || output[0] == nullptr || output[1] == nullptr)
            return;

        juce::AudioBuffer<float> stereo (const_cast<float**> (output), 2, numSamples);

        // One tempo for the whole block, for the clock and for every voice alike.
        clock.blockBpm = clock.requestedBpm.load();

        if (stopRequested.exchange (false))
        {
            running = false;
            playingFlag.store (false);
        }

        // A play request starts at sample 0 of this block: every track gets its note at the same offset.
        if (playRequested.exchange (false) && ! running)
        {
            running = true;
            beatPosition = 0.0;
            lastBeat = -1;
            playingFlag.store (true);
            for (auto& t : tracks)
                if (t->hasSample())
                    t->triggerAt (startNote, startVelocity, 0);
        }

        for (auto& t : tracks)
            t->addNextBlock (stereo, numSamples);

        stereo.applyGain (masterGain);

        if (running)
            advanceClock (stereo, numSamples);
    }

private:
    // Moves the clock on by one block and mixes the metronome click in at the exact sample of each beat.
    void advanceClock (juce::AudioBuffer<float>& stereo, int numSamples)
    {
        const double beatsPerSample = clock.blockBpm / (60.0 * sampleRate);
        const bool clickOn = metronomeOn.load();
        float* left = stereo.getWritePointer (0);
        float* right = stereo.getWritePointer (1);

        for (int i = 0; i < numSamples; ++i)
        {
            const auto beat = static_cast<long long> (std::floor (beatPosition));
            if (beat != lastBeat)
            {
                lastBeat = beat;
                if (clickOn)
                    startClick (beat % beatsPerBar == 0);
            }

            if (clickRemaining > 0)
            {
                const float envelope = static_cast<float> (clickRemaining) / static_cast<float> (clickLength);
                const float value = std::sin (clickPhase) * envelope * clickGain;
                left[i] += value;
                right[i] += value;
                clickPhase += clickStep;
                --clickRemaining;
            }

            beatPosition += beatsPerSample;
        }

        beatsPlayed.store (beatPosition);
    }

    // A short decaying sine: higher on the first beat of the bar.
    void startClick (bool accent)
    {
        const double frequency = accent ? 1500.0 : 1000.0;
        clickLength = static_cast<int> (0.03 * sampleRate);
        clickRemaining = clickLength;
        clickPhase = 0.0f;
        clickStep = static_cast<float> (juce::MathConstants<double>::twoPi * frequency / sampleRate);
    }

    static constexpr float masterGain = 0.4f; // headroom for several voices and tracks; will become a parameter
    static constexpr float clickGain = 0.3f;
    static constexpr int startNote = 60;      // middle C: plays the file at its original pitch
    static constexpr int startVelocity = 100;

    TransportClock clock; // declared before the tracks: their voices keep a reference to it
    std::vector<std::unique_ptr<Track>> tracks;

    // Shared with the command thread.
    std::atomic<bool> playRequested { false };
    std::atomic<bool> stopRequested { false };
    std::atomic<bool> metronomeOn { false };
    std::atomic<bool> playingFlag { false };
    std::atomic<double> beatsPlayed { 0.0 };

    // Audio thread only.
    double sampleRate = 44100.0;
    bool running = false;
    double beatPosition = 0.0; // beats since play, fractional
    long long lastBeat = -1;
    int clickLength = 0;
    int clickRemaining = 0;
    float clickPhase = 0.0f;
    float clickStep = 0.0f;
};
