#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_formats/juce_audio_formats.h>

#include "Pattern.h"
#include "Peaks.h"
#include "SampleParams.h"
#include "SampleVoice.h"
#include "TransportClock.h"

#include <atomic>
#include <memory>
#include <vector>

/** One track: a sample played on every key, pitched by the note, with several notes at once.
    A track does not talk to the sound card; the Mixer asks each track to add its sound to the output. */
class Track
{
public:
    explicit Track (const TransportClock& clock)
    {
        formats.registerBasicFormats();
        for (int i = 0; i < numVoices; ++i)
            synth.addVoice (new SampleVoice (params, clock));
    }

    /** The track's knobs. Change them from the command thread; the voices follow. */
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
        loaded_.store (true);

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

    /** Empties the track: stops every note and forgets the file. The pattern is left alone.
        Call from the command thread, like load. */
    void unload()
    {
        synth.allNotesOff (0, false);
        synth.clearSounds();
        params.resetRegion();
        loaded_.store (false);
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

    /** The steps this track plays by itself while the transport runs. */
    Pattern& pattern() { return steps; }
    const Pattern& pattern() const { return steps; }

    /** True once a file has been loaded into this track. Safe to call from any thread. */
    bool hasSample() const { return loaded_.load(); }

    /** Starts a note inside the block that is about to render, `offset` samples from its start.
        Audio thread only (the Mixer calls it): this is how the transport gets sample-exact starts. */
    void triggerAt (int note, int velocity, int offset)
    {
        triggers.addEvent (juce::MidiMessage::noteOn (1, note, static_cast<juce::uint8> (velocity)), offset);
    }

    /** Releases a note inside the block that is about to render. Audio thread only. */
    void releaseAt (int note, int offset)
    {
        triggers.addEvent (juce::MidiMessage::noteOff (1, note), offset);
    }

    /** Call before audio starts, and again whenever the sample rate changes. Not from the audio thread. */
    void prepare (double sampleRate)
    {
        synth.setCurrentPlaybackSampleRate (sampleRate);
        midi.reset (sampleRate);
        incomingMidi.ensureSize (4096); // so that adding events in the audio callback does not allocate
        triggers.ensureSize (256);
    }

    /** Adds `numSamples` of this track's sound to `output` (stereo). Runs on the audio thread:
        no allocation, no printing in here. */
    void addNextBlock (juce::AudioBuffer<float>& output, int numSamples)
    {
        incomingMidi.clear();
        midi.removeNextBlockOfMessages (incomingMidi, numSamples);
        incomingMidi.addEvents (triggers, 0, numSamples, 0);
        triggers.clear();
        synth.renderNextBlock (output, incomingMidi, 0, numSamples); // adds to what is already there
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

    Pattern steps;
    SampleParams params; // declared before the synth: the voices keep a reference to it
    juce::AudioFormatManager formats;
    juce::Synthesiser synth;
    juce::MidiMessageCollector midi;
    juce::MidiBuffer incomingMidi;
    juce::MidiBuffer triggers; // audio thread only: notes the transport starts at an exact sample
    std::atomic<bool> loaded_ { false };
};
