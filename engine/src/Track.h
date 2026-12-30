#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_audio_formats/juce_audio_formats.h>

#include "Clip.h"
#include "Pattern.h"
#include "Peaks.h"
#include "SampleParams.h"
#include "SampleVoice.h"
#include "TransportClock.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <memory>
#include <utility>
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

    /** The cutoff of the filter, in Hz, of every sounding voice that has one on: envelope and LFO included. For the UI, like playbackPositions. */
    std::vector<float> liveCutoffs() const
    {
        std::vector<float> cutoffs;
        for (int i = 0; i < synth.getNumVoices(); ++i)
            if (auto* voice = dynamic_cast<SampleVoice*> (synth.getVoice (i)))
                if (const float hz = voice->liveCutoffHz(); hz > 0.0f)
                    cutoffs.push_back (hz);
        return cutoffs;
    }

    /** In which order the steps play (a PlayOrder::Mode). Safe to change from any thread. */
    std::atomic<int> playOrder { 0 };

    /** The steps this track plays by itself while the transport runs. */
    Pattern& pattern() { return steps; }
    const Pattern& pattern() const { return steps; }

    // --- Clips: patterns placed on the timeline. A track with at least one clip plays only its clips. ---
    static constexpr int maxClips = 32;
    static constexpr int maxBars = 64;

    Clip& clip (int slot) { return clips[static_cast<size_t> (slot)]; }
    const Clip& clip (int slot) const { return clips[static_cast<size_t> (slot)]; }

    /** Safe to call from any thread. */
    bool hasClips() const { return clipCount.load() > 0; }

    /** The clip that covers `bar` (0-based), or null. Audio thread safe: no allocation, no locks. */
    const Clip* clipAtBar (int bar) const
    {
        for (const auto& c : clips)
        {
            if (! c.used.load())
                continue;
            const int start = c.startBar.load();
            if (bar >= start && bar < start + c.lengthBars.load())
                return &c;
        }
        return nullptr;
    }

    /** The same, to write into. Audio thread safe too. */
    Clip* clipAtBar (int bar) { return const_cast<Clip*> (std::as_const (*this).clipAtBar (bar)); }

    /** Which slot a clip of this track is in. */
    int slotOf (const Clip* c) const { return static_cast<int> (c - clips.data()); }

    /** One past the last bar any clip of this track covers; 0 without clips. */
    int clipEndBar() const
    {
        int end = 0;
        for (const auto& c : clips)
            if (c.used.load())
                end = std::max (end, c.startBar.load() + c.lengthBars.load());
        return end;
    }

    /** Command thread only. Each returns an error message, or an empty string on success. */
    juce::String createClip (int slot, int start, int bars)
    {
        if (clip (slot).used.load())
            return "slot " + juce::String (slot) + " is already used";
        if (const auto error = checkPlace (slot, start, bars); error.isNotEmpty())
            return error;

        auto& c = clip (slot);
        c.pattern.clear();
        c.pattern.setLength (Pattern::numSteps);
        c.startBar.store (start);
        c.lengthBars.store (bars);
        c.used.store (true); // last: only now can the audio thread see it
        countClips();
        return {};
    }

    /** Like createClip, for the audio thread: no message strings, and it picks the free slot itself.
        Returns the slot, or -1 if the place is taken, outside the timeline, or all slots are used. */
    int addClipAt (int start, int bars)
    {
        if (start < 0 || bars < 1 || start + bars > maxBars)
            return -1;
        for (int i = 0; i < maxClips; ++i)
        {
            if (! clip (i).used.load())
                continue;
            const int otherStart = clip (i).startBar.load();
            if (start < otherStart + clip (i).lengthBars.load() && otherStart < start + bars)
                return -1;
        }
        for (int i = 0; i < maxClips; ++i)
        {
            if (clip (i).used.load())
                continue;
            clip (i).pattern.clear();
            clip (i).pattern.setLength (Pattern::numSteps);
            clip (i).startBar.store (start);
            clip (i).lengthBars.store (bars);
            clip (i).used.store (true);
            countClips();
            return i;
        }
        return -1;
    }

    juce::String deleteClip (int slot)
    {
        if (! clip (slot).used.load())
            return "no clip in slot " + juce::String (slot);
        clip (slot).used.store (false);
        countClips();
        return {};
    }

    juce::String moveClip (int slot, int start)
    {
        auto& c = clip (slot);
        if (! c.used.load())
            return "no clip in slot " + juce::String (slot);
        if (const auto error = checkPlace (slot, start, c.lengthBars.load()); error.isNotEmpty())
            return error;
        c.used.store (false); // hidden while its place changes
        c.startBar.store (start);
        c.used.store (true);
        countClips();
        return {};
    }

    juce::String resizeClip (int slot, int bars)
    {
        auto& c = clip (slot);
        if (! c.used.load())
            return "no clip in slot " + juce::String (slot);
        if (const auto error = checkPlace (slot, c.startBar.load(), bars); error.isNotEmpty())
            return error;
        c.lengthBars.store (bars);
        return {};
    }

    /** Puts a copy right after the clip. Returns an error message, or an empty string; `newSlot` is the copy's slot. */
    juce::String duplicateClip (int slot, int& newSlot)
    {
        const auto& source = clip (slot);
        if (! source.used.load())
            return "no clip in slot " + juce::String (slot);

        const int start = source.startBar.load() + source.lengthBars.load();
        const int bars = source.lengthBars.load();
        for (int i = 0; i < maxClips; ++i)
        {
            if (clip (i).used.load())
                continue;
            if (const auto error = checkPlace (i, start, bars); error.isNotEmpty())
                return error;
            clip (i).pattern.copyFrom (source.pattern);
            clip (i).startBar.store (start);
            clip (i).lengthBars.store (bars);
            clip (i).used.store (true);
            countClips();
            newSlot = i;
            return {};
        }
        return "no free clip slot";
    }

    /** The audio kept in memory, or null when the track is empty. For the command thread: it is only replaced by load/unload. */
    const SampleSound* sampleSound() const
    {
        return synth.getNumSounds() > 0 ? dynamic_cast<const SampleSound*> (synth.getSound (0).get()) : nullptr;
    }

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

    /** Stops every note at once, with no release, and forgets what was waiting to start. Only while no audio callback is running. */
    void silence()
    {
        synth.allNotesOff (0, false);
        triggers.clear();
        incomingMidi.clear();
        midi.reset (synth.getSampleRate());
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

    // A clip may not leave the timeline or overlap another one (`slot` itself is ignored: it may be the one moving).
    juce::String checkPlace (int slot, int start, int bars) const
    {
        if (start < 0 || bars < 1 || start + bars > maxBars)
            return "a clip must lie within bars 1 to " + juce::String (maxBars);
        for (int i = 0; i < maxClips; ++i)
        {
            if (i == slot || ! clip (i).used.load())
                continue;
            const int otherStart = clip (i).startBar.load();
            if (start < otherStart + clip (i).lengthBars.load() && otherStart < start + bars)
                return "that place is taken by the clip in slot " + juce::String (i);
        }
        return {};
    }

    void countClips()
    {
        int count = 0;
        for (const auto& c : clips)
            count += c.used.load() ? 1 : 0;
        clipCount.store (count);
    }

    static constexpr int numVoices = 16;
    static constexpr int rootNote = 60;
    static constexpr double maxSampleSeconds = 60.0;

    Pattern steps;
    std::array<Clip, maxClips> clips;
    std::atomic<int> clipCount { 0 };
    SampleParams params; // declared before the synth: the voices keep a reference to it
    juce::AudioFormatManager formats;
    juce::Synthesiser synth;
    juce::MidiMessageCollector midi;
    juce::MidiBuffer incomingMidi;
    juce::MidiBuffer triggers; // audio thread only: notes the transport starts at an exact sample
    std::atomic<bool> loaded_ { false };
};
