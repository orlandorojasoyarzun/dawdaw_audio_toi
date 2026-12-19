#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_formats/juce_audio_formats.h>

#include "Peaks.h"
#include "SampleParams.h"
#include "SampleVoice.h"

#include <memory>
#include <vector>

/** Plays one loaded sample on every key, pitched by the note, with several notes at once. */
class Sampler : public juce::AudioIODeviceCallback
{
public:
    Sampler()
    {
        formats.registerBasicFormats();
        for (int i = 0; i < numVoices; ++i)
            synth.addVoice (new SampleVoice (params));
    }

    /** The sampler's knobs. Change them from the command thread; the voices follow. */
    SampleParams& parameters() { return params; }
    const SampleParams& parameters() const { return params; }

    /** What the UI needs to show a loaded sample. */
    struct LoadedSample
    {
        juce::String name;
        double seconds = 0.0;     // the part kept in memory: the file, or its first maxSampleSeconds
        double fullSeconds = 0.0; // the whole file; larger than `seconds` when the file was cut
        double sampleRate = 0.0;
        int channels = 0;
        Peaks peaks;
    };

    static constexpr int peakBuckets = 1248; // twice the 624 columns the UI draws

    /** Loads an audio file. Returns an error message, or an empty string on success.
        On success `loaded` describes it. Call from the command thread, not the audio thread. */
    juce::String load (const juce::File& file, LoadedSample& loaded)
    {
        if (! file.existsAsFile())
            return "file not found: " + file.getFullPathName();

        std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (file));
        if (reader == nullptr)
            return "cannot read as audio: " + file.getFullPathName();

        // Root note 60: pressing middle C plays the sample at its original pitch.
        // The sound is copied into memory here, so the reader can be discarded.
        auto* sound = new SampleSound (*reader, rootNote, maxSampleSeconds);
        params.resetRegion(); // start/end/loop points of the previous file mean nothing here
        synth.clearSounds();
        synth.addSound (sound);

        // Everything the UI is told is about the part that was kept (at most maxSampleSeconds),
        // so that the waveform, the times and the 0..1 positions all mean the same stretch of audio.
        const int keptSamples = sound->data.getNumSamples();

        loaded.name = file.getFileName();
        loaded.seconds = static_cast<double> (keptSamples) / reader->sampleRate;
        loaded.fullSeconds = static_cast<double> (reader->lengthInSamples) / reader->sampleRate;
        loaded.sampleRate = reader->sampleRate;
        loaded.channels = static_cast<int> (reader->numChannels);
        loaded.peaks = computePeaks (*reader, peakBuckets, keptSamples);
        return {};
    }

    // Safe to call from any thread: messages wait in a queue until the audio thread takes them.
    void noteOn (int note, int velocity)
    {
        enqueue (juce::MidiMessage::noteOn (1, note, static_cast<juce::uint8> (velocity)));
    }

    void noteOff (int note)
    {
        enqueue (juce::MidiMessage::noteOff (1, note));
    }

    void allNotesOff()
    {
        enqueue (juce::MidiMessage::allNotesOff (1));
    }

    /** One entry (0..1, how far through the file) for every voice that is sounding right now.
        Safe to call from any thread; meant for the UI, not the audio thread. */
    std::vector<float> playbackPositions() const
    {
        std::vector<float> positions;
        for (int i = 0; i < synth.getNumVoices(); ++i)
            if (auto* voice = dynamic_cast<SampleVoice*> (synth.getVoice (i)))
                if (const float p = voice->playbackPosition(); p >= 0.0f)
                    positions.push_back (p);
        return positions;
    }

    void audioDeviceAboutToStart (juce::AudioIODevice* device) override
    {
        const auto rate = device->getCurrentSampleRate();
        synth.setCurrentPlaybackSampleRate (rate);
        midi.reset (rate);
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

        incomingMidi.clear();
        midi.removeNextBlockOfMessages (incomingMidi, numSamples);
        synth.renderNextBlock (stereo, incomingMidi, 0, numSamples);
        stereo.applyGain (masterGain);
    }

private:
    // The collector places each message inside the next audio block using its time stamp,
    // so it must be set (in seconds, same clock the collector uses).
    void enqueue (juce::MidiMessage message)
    {
        message.setTimeStamp (juce::Time::getMillisecondCounterHiRes() * 0.001);
        midi.addMessageToQueue (message);
    }

    static constexpr int numVoices = 16;
    static constexpr int rootNote = 60;
    static constexpr double maxSampleSeconds = 60.0;
    static constexpr float masterGain = 0.4f;        // headroom for several voices; will become a parameter

    SampleParams params; // declared before the synth: the voices keep a reference to it
    juce::AudioFormatManager formats;
    juce::Synthesiser synth;
    juce::MidiMessageCollector midi;
    juce::MidiBuffer incomingMidi;
};
