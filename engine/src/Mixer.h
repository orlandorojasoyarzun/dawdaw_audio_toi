#pragma once

#include <juce_audio_basics/juce_audio_basics.h>
#include <juce_audio_devices/juce_audio_devices.h>

#include "Limiter.h"
#include "PlayOrder.h"
#include "Recorder.h"
#include "Track.h"
#include "TransportClock.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <functional>
#include <limits>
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
    int step = 0; // sixteenths since play; a track with a pattern of length L is on step (step % L)
};

/** The one audio callback: every track adds its sound to the output, then the master gain is applied.
    It also owns the clock. The clock counts audio samples, so everything it starts is sample-exact:
    the first notes at play, the steps of every pattern and the metronome all come from the same
    list of sixteenth-note boundaries. */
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
        held.fill (-1);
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

    /** Starts the clock at bar 1. Every track with a pattern plays its pattern; every other track that has
        a sample plays it once from the start. All in the same instant. Does nothing if already running. */
    void play() { playRequested.store (true); }

    /** Stops the clock and releases every note. */
    void stop()
    {
        stopRequested.store (true);
        allNotesOff();
    }

    void setMetronome (bool on) { metronomeOn.store (on); }

    // --- Recording. While it is on and the transport runs, the notes played on a track are written into its steps. ---

    /** Arms or disarms it. Nothing is written while the transport is stopped.
        With `followTrack` (0..numTracks-1) the take also grows the song: each time the clock reaches a bar past the end of the
        song, that track gets a new empty clip there, so a take can run on bar after bar. Without it, the take loops over what
        there is. */
    void setRecording (bool on, int follow = -1)
    {
        createdByTake.store (0);
        followTrack.store (on ? follow : -1);
        recording.store (on);
    }
    bool isRecording() const { return recording.load(); }

    /** The track whose song grows while recording, or -1. */
    int followedTrack() const { return followTrack.load(); }

    /** Command thread, when a take ends: deletes the empty clips at the end of the followed track that the take made (the bar the
        clock had just entered, usually) and returns their slots so the UI can be told. */
    std::vector<int> trimTake()
    {
        std::vector<int> removed;
        const int t = followTrack.load();
        if (t < 0)
            return removed;

        auto& track = *tracks[static_cast<size_t> (t)];
        for (bool again = true; again;)
        {
            again = false;
            const auto mask = createdByTake.load();
            for (int slot = 0; slot < Track::maxClips; ++slot)
            {
                const auto& c = track.clip (slot);
                if ((mask & (1u << slot)) == 0 || ! c.used.load() || c.pattern.any())
                    continue;
                if (c.startBar.load() + c.lengthBars.load() != track.clipEndBar())
                    continue; // only from the end: a gap in the middle would change the song
                track.deleteClip (slot);
                createdByTake.fetch_and (~(1u << slot));
                removed.push_back (slot);
                again = true;
            }
        }
        return removed;
    }

    /** A note was played by hand on `track`. Call from the command thread, right where the note is sent to the track.
        The audio thread stamps it with the clock and writes it to the nearest sixteenth: whatever is on that step is replaced,
        everything else is kept, so playing over a loop adds to it. */
    void recordNote (int track, int note, int velocity)
    {
        if (! recording.load() || ! playingFlag.load())
            return;

        const auto write = played.write (1);
        if (write.blockSize1 > 0)
        {
            playedNotes[static_cast<size_t> (write.startIndex1)] = { track, note, velocity };
            played.finishedWrite (1);
        }
    }

    /** For the thread that talks to the UI: the track, and the clip slot (-1 for the track's own pattern), of the next steps
        the audio thread has written, one call each. Returns false when there are no more. */
    bool takeRecordedChange (int& track, int& slot)
    {
        const auto read = changed.read (1);
        if (read.blockSize1 == 0)
            return false;
        track = changedSteps[static_cast<size_t> (read.startIndex1)].track;
        slot = changedSteps[static_cast<size_t> (read.startIndex1)].slot;
        changed.finishedRead (1);
        return true;
    }

    // --- The faders. Volumes are in dB: -60 and below is silence, +6 is the most. ---
    static constexpr float minVolumeDb = -60.0f;
    static constexpr float maxVolumeDb = 6.0f;

    /** Sets a track's volume and returns the value applied (clamped). `index` must be 0..numTracks-1. */
    float setVolume (int index, double db)
    {
        const auto applied = juce::jlimit (minVolumeDb, maxVolumeDb, static_cast<float> (db));
        volumeDb[static_cast<size_t> (index)].store (applied);
        return applied;
    }

    float volume (int index) const { return volumeDb[static_cast<size_t> (index)].load(); }

    /** A muted track keeps running, silently, so un-muting it is still in time. */
    void setMuted (int index, bool mute) { muted[static_cast<size_t> (index)].store (mute); }
    bool isMuted (int index) const { return muted[static_cast<size_t> (index)].load(); }

    /** While any track is in solo, only the tracks in solo are heard. */
    void setSolo (int index, bool solo) { soloed[static_cast<size_t> (index)].store (solo); }
    bool isSolo (int index) const { return soloed[static_cast<size_t> (index)].load(); }

    /** The loudest sample (0..1, after the faders) a track played since the last call; the master is `numTracks`.
        Meant for one reader: the thread that reports levels to the UI. */
    float takePeak (int index) { return peaks[static_cast<size_t> (index)].exchange (0.0f); }

    float setMasterVolume (double db)
    {
        const auto applied = juce::jlimit (minVolumeDb, maxVolumeDb, static_cast<float> (db));
        masterDb.store (applied);
        return applied;
    }

    float masterVolume() const { return masterDb.load(); }

    /** The step each track is playing now, for the screen: nothing (0), or 1 + (clip slot + 1) * 256 + the step, the slot being -1 for
        the track's own looping pattern. It follows the play order, so a backward or shuffled track shows where it really is. */
    int playingStep (int track) const { return shownStep[static_cast<size_t> (track)].load(); }

    TransportState transportState() const
    {
        TransportState state;
        state.playing = playingFlag.load();
        state.bpm = clock.requestedBpm.load();
        state.metronome = metronomeOn.load();
        const auto beats = static_cast<long long> (std::floor (beatsPlayed.load()));
        state.bar = static_cast<int> (beats / beatsPerBar) + 1;
        state.beat = static_cast<int> (beats % beatsPerBar) + 1;
        state.step = static_cast<int> (std::floor (beatsPlayed.load() / stepBeats));
        return state;
    }

    void audioDeviceAboutToStart (juce::AudioIODevice* device) override
    {
        sampleRate = device->getCurrentSampleRate();
        limiter.setSampleRate (sampleRate);
        scratch.setSize (2, maxBlock, false, false, true); // allocated here, never in the callback
        for (auto& t : tracks)
            t->prepare (sampleRate);
    }

    void audioDeviceStopped() override {}

    /** What to render offline: bars `startBar` (inclusive) to `endBar` (exclusive), counting from 0, at `sampleRate`, then
        `tailSeconds` more with no new notes, so releases and filters die away. */
    struct OfflineRange
    {
        double sampleRate = 44100.0;
        int startBar = 0;
        int endBar = 1;
        double tailSeconds = 1.0;
    };

    /** Plays the song from `startBar` to `endBar` without the sound card, as fast as the processor allows, and hands every block to
        `sink` (which returns false to stop). The sound is what the live mixer makes: faders, mute and solo, the voices and the
        limiter; the metronome is left out. The transport must be stopped and the audio callback removed from the device while this
        runs (it is the audio thread's job here); adding it again afterwards prepares the mixer for the device once more.
        Returns false when `sink` stopped it. */
    bool renderOffline (const OfflineRange& range, const std::function<bool (const juce::AudioBuffer<float>&, int)>& sink)
    {
        constexpr int blockSize = 512;
        sampleRate = range.sampleRate;
        limiter.setSampleRate (sampleRate);
        scratch.setSize (2, maxBlock, false, false, true);
        for (auto& t : tracks)
        {
            t->prepare (sampleRate);
            t->silence(); // nothing left sounding from before
        }

        const bool metronome = metronomeOn.exchange (false);
        clock.blockBpm = clock.requestedBpm.load();
        playRequested.store (false);
        stopRequested.store (false);
        held.fill (-1);
        heldTie.fill (false);
        clickAt = -1;
        clickRemaining = 0;

        // The faders start where they are going, with no ramp from what the live mixer had.
        bool anySolo = false;
        for (const auto& s : soloed)
            anySolo = anySolo || s.load();
        for (size_t i = 0; i < tracks.size(); ++i)
            lastGain[i] = (muted[i].load() || (anySolo && ! soloed[i].load())) ? 0.0f : toGain (volumeDb[i].load());
        lastMasterGain = masterGain * toGain (masterDb.load());

        running = true;
        offlineEndBeat = static_cast<double> (range.endBar) * beatsPerBar; // no step from here on, whatever the rounding of the clock
        beatPosition = static_cast<double> (range.startBar) * beatsPerBar;
        nextStep = static_cast<long long> (range.startBar) * Pattern::numSteps;
        if (range.startBar == 0)
            for (auto& t : tracks) // as at play: a track with nothing to follow plays its sample once
                if (t->hasSample() && ! t->hasClips() && ! t->pattern().any())
                    t->triggerAt (startNote, startVelocity, 0);

        const auto framesFor = [&] (double seconds) { return static_cast<long long> (std::llround (seconds * sampleRate)); };
        const double secondsPerBeat = 60.0 / clock.blockBpm;
        const long long songFrames = framesFor ((range.endBar - range.startBar) * beatsPerBar * secondsPerBeat);

        juce::AudioBuffer<float> block (2, blockSize);
        bool completed = true;
        const auto render = [&] (long long frames)
        {
            for (long long done = 0; done < frames && completed;)
            {
                const int n = static_cast<int> (std::min<long long> (blockSize, frames - done));
                clock.blockBpm = clock.requestedBpm.load();
                block.clear();
                processBlock (block, n);
                completed = sink (block, n);
                done += n;
            }
        };

        render (songFrames);

        // The song is over: let go of what is held, and keep rendering for the tail with no new notes.
        running = false;
        offlineEndBeat = std::numeric_limits<double>::max();
        for (size_t i = 0; i < tracks.size(); ++i)
            if (held[i] >= 0)
                tracks[i]->releaseAt (held[i], 0);
        held.fill (-1);
        heldTie.fill (false);
        render (framesFor (range.tailSeconds));

        for (auto& t : tracks)
            t->silence();
        metronomeOn.store (metronome);
        beatPosition = 0.0;
        nextStep = 0;
        beatsPlayed.store (0.0);
        playingFlag.store (false);
        clearShownSteps();
        return completed;
    }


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
            held.fill (-1);
            heldTie.fill (false);
            clearShownSteps();
        }

        // A play request starts at sample 0 of this block: every track gets its first note at the same offset.
        if (playRequested.exchange (false) && ! running)
        {
            running = true;
            beatPosition = 0.0;
            nextStep = 0;
            playingFlag.store (true);

            // A track with a pattern follows it (step 0 is triggered below); the others play their sample once.
            for (auto& t : tracks)
                if (t->hasSample() && ! t->hasClips() && ! t->pattern().any())
                    t->triggerAt (startNote, startVelocity, 0);
        }

        processBlock (stereo, numSamples);
    }

private:
    // One block of the mix, from the notes of this block to the limiter. The live callback and the offline render share it. Audio thread.
    void processBlock (juce::AudioBuffer<float>& stereo, int numSamples)
    {
        if (running)
            scheduleSteps (numSamples);

        writePlayedNotes(); // after the steps of this block were scheduled, so a note is not started twice in one block

        // Every track renders on its own, gets its fader, and is added to the mix. The gain moves in a
        // ramp over the block, so turning a fader never clicks.
        if (numSamples <= scratch.getNumSamples())
        {
            bool anySolo = false;
            for (const auto& s : soloed)
                anySolo = anySolo || s.load();

            for (size_t i = 0; i < tracks.size(); ++i)
            {
                scratch.clear (0, numSamples);
                tracks[i]->addNextBlock (scratch, numSamples);

                const bool silent = muted[i].load() || (anySolo && ! soloed[i].load());
                const float target = silent ? 0.0f : toGain (volumeDb[i].load());
                scratch.applyGainRamp (0, numSamples, lastGain[i], target);
                lastGain[i] = target;
                notePeak (i, scratch.getMagnitude (0, numSamples));

                for (int ch = 0; ch < 2; ++ch)
                    stereo.addFrom (ch, 0, scratch, ch, 0, numSamples);
            }
        }

        const float masterTarget = masterGain * toGain (masterDb.load());
        stereo.applyGainRamp (0, numSamples, lastMasterGain, masterTarget);
        lastMasterGain = masterTarget;
        limiter.process (stereo.getWritePointer (0), stereo.getWritePointer (1), numSamples);
        notePeak (numTracks, stereo.getMagnitude (0, numSamples));

        if (running)
            mixClickAndAdvance (stereo, numSamples);
    }

    static constexpr double stepBeats = 0.25; // a sixteenth note
    static constexpr double gate = 0.9;       // a note lasts this much of its step, then is released

    // The song is as long as its last clip, on any track, and then starts over. Tracks without clips ignore it.
    long long songLengthInSteps() const
    {
        int songBars = 0;
        for (const auto& t : tracks)
            songBars = std::max (songBars, t->clipEndBar());
        return static_cast<long long> (songBars) * Pattern::numSteps;
    }

    // Takes the notes played by hand since the last block and writes each to the sixteenth nearest to where the clock is now
    // (the start of this block: the note is heard within it). Audio thread.
    void writePlayedNotes()
    {
        for (;;)
        {
            const auto read = played.read (1);
            if (read.blockSize1 == 0)
                return;
            const PlayedNote note = playedNotes[static_cast<size_t> (read.startIndex1)];
            played.finishedRead (1);

            if (! running || ! recording.load())
                continue; // played just before play or stop: not part of the take

            auto& track = *tracks[static_cast<size_t> (note.track)];
            if (! track.hasSample())
                continue;

            // A note a hair before a bar line snaps to the first step of the next bar, whose clip the clock has not made yet.
            const long long step = Recorder::nearestStep (beatPosition);
            if (note.track == followTrack.load())
                growSongTo (static_cast<int> (step / Pattern::numSteps));

            const auto landing = Recorder::locate (track, step, songLengthInSteps(), track.playOrder.load(), note.track);
            if (landing.pattern == nullptr)
                continue;
            landing.pattern->set (landing.index, note.note, note.velocity);
            noteChanged (note.track, landing.clip != nullptr ? track.slotOf (landing.clip) : -1);
        }
    }

    // Tells the thread that talks to the UI that a track's pattern (slot -1) or clip changed. Audio thread.
    void noteChanged (int track, int slot)
    {
        const auto write = changed.write (1);
        if (write.blockSize1 > 0)
        {
            changedSteps[static_cast<size_t> (write.startIndex1)] = { track, slot };
            changed.finishedWrite (1);
        }
    }

    // While following, makes a clip for `bar` if that is the bar just past the end of the song. Audio thread.
    void growSongTo (int bar)
    {
        const int t = followTrack.load();
        if (t < 0 || static_cast<long long> (bar) * Pattern::numSteps != songLengthInSteps())
            return;
        const int slot = tracks[static_cast<size_t> (t)]->addClipAt (bar, 1);
        if (slot >= 0)
        {
            createdByTake.fetch_or (1u << slot);
            noteChanged (t, slot);
        }
    }

    // Which sample of this block a point in time (in beats) falls on.
    int offsetOf (double beat, double beatsPerSample, int numSamples) const
    {
        return juce::jlimit (0, numSamples - 1, static_cast<int> (std::ceil ((beat - beatPosition) / beatsPerSample)));
    }

    // Starts every note that falls inside this block, at its exact sample: the steps of the patterns, and the
    // metronome click on each beat. A note is released a little before the next step.
    void scheduleSteps (int numSamples)
    {
        const double beatsPerSample = clock.blockBpm / (60.0 * sampleRate);
        const double blockEnd = beatPosition + numSamples * beatsPerSample;

        long long songSteps = songLengthInSteps();

        for (int t = 0; t < numTracks; ++t)
        {
            const auto i = static_cast<size_t> (t);
            if (held[i] >= 0 && ! heldTie[i] && releaseBeat[i] < blockEnd)
            {
                tracks[i]->releaseAt (held[i], offsetOf (releaseBeat[i], beatsPerSample, numSamples));
                held[i] = -1;
            }
        }

        while (static_cast<double> (nextStep) * stepBeats < blockEnd && static_cast<double> (nextStep) * stepBeats < offlineEndBeat)
        {
            const double beat = static_cast<double> (nextStep) * stepBeats;
            const int offset = offsetOf (beat, beatsPerSample, numSamples);
            const int barStep = static_cast<int> (nextStep % Pattern::numSteps); // the sixteenth inside the bar

            if (barStep == 0 && recording.load())
            {
                growSongTo (static_cast<int> (nextStep / Pattern::numSteps)); // a take that follows runs on into a new clip
                songSteps = songLengthInSteps();
            }

            for (int t = 0; t < numTracks; ++t)
            {
                const auto i = static_cast<size_t> (t);
                // A track with clips plays the clip that covers this bar; without clips it loops its own pattern,
                // each track wrapping at its own length, so a shorter pattern starts over sooner.
                const Pattern* playing = &tracks[i]->pattern();
                long long position = nextStep;
                std::uint64_t salt = PlayOrder::saltOf (t, 0, 0);
                int clipSlot = -1;
                if (tracks[i]->hasClips() && songSteps > 0)
                {
                    const long long songStep = nextStep % songSteps;
                    const Clip* clip = tracks[i]->clipAtBar (static_cast<int> (songStep / Pattern::numSteps));
                    playing = clip != nullptr ? &clip->pattern : nullptr;
                    if (clip != nullptr)
                    {
                        position = songStep - static_cast<long long> (clip->startBar.load()) * Pattern::numSteps;
                        salt = PlayOrder::saltOf (t, nextStep / songSteps, clip->startBar.load());
                        clipSlot = tracks[i]->slotOf (clip);
                    }
                }

                const int index = playing != nullptr ? PlayOrder::indexAt (tracks[i]->playOrder.load(), position, playing->length(), salt) : 0;
                const auto step = playing != nullptr ? playing->step (index) : PatternStep {};
                shownStep[i].store (playing != nullptr ? 1 + (clipSlot + 1) * 256 + index : 0, std::memory_order_relaxed);

                // Never leave a note hanging into the next step, except a tied one: it plays on through
                // empty steps and is cut only when a later step starts a note of its own.
                if (held[i] >= 0 && (! heldTie[i] || step.active))
                {
                    tracks[i]->releaseAt (held[i], offset);
                    held[i] = -1;
                    heldTie[i] = false;
                }

                if (step.active && tracks[i]->hasSample())
                {
                    tracks[i]->triggerAt (step.note, step.velocity, offset);
                    held[i] = step.note;
                    heldTie[i] = step.tie;
                    releaseBeat[i] = beat + gate * stepBeats;
                }
            }

            if (barStep % 4 == 0 && metronomeOn.load())
                clickAt = offset, clickAccent = barStep == 0;

            ++nextStep;
        }
    }

    // Moves the clock on by one block and mixes the metronome click in where scheduleSteps put it.
    void mixClickAndAdvance (juce::AudioBuffer<float>& stereo, int numSamples)
    {
        float* left = stereo.getWritePointer (0);
        float* right = stereo.getWritePointer (1);

        for (int i = 0; i < numSamples; ++i)
        {
            if (i == clickAt)
                startClick (clickAccent);

            if (clickRemaining > 0)
            {
                const float envelope = static_cast<float> (clickRemaining) / static_cast<float> (clickLength);
                const float value = std::sin (clickPhase) * envelope * clickGain;
                left[i] += value;
                right[i] += value;
                clickPhase += clickStep;
                --clickRemaining;
            }
        }

        clickAt = -1;
        beatPosition += numSamples * clock.blockBpm / (60.0 * sampleRate);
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

    static constexpr int maxBlock = 8192; // the largest buffer the engine accepts is 4096

    // Only the audio thread writes a peak, and the reporter thread clears it, so keeping the larger value is enough.
    void notePeak (size_t index, float value)
    {
        if (value > peaks[index].load())
            peaks[index].store (value);
    }

    static float toGain (float db) { return db <= minVolumeDb ? 0.0f : std::pow (10.0f, db / 20.0f); }

    static constexpr float masterGain = 1.0f; // a track at 0 dB plays its file at full scale, as it sounds anywhere else; the limiter catches the sums
    static constexpr float clickGain = 0.3f;
    static constexpr int startNote = 60;      // middle C: plays the file at its original pitch
    static constexpr int startVelocity = 100;

    TransportClock clock; // declared before the tracks: their voices keep a reference to it
    std::vector<std::unique_ptr<Track>> tracks;

    // Shared with the command thread.
    std::atomic<bool> playRequested { false };
    std::atomic<bool> stopRequested { false };
    std::atomic<bool> metronomeOn { false };
    std::atomic<bool> recording { false };
    std::atomic<int> followTrack { -1 };        // the track whose song grows while recording, or -1
    std::atomic<std::uint32_t> createdByTake { 0 }; // the clip slots of that track made during this take
    std::atomic<bool> playingFlag { false };
    std::array<std::atomic<int>, numTracks> shownStep {}; // 0 = none, see playingStep

    void clearShownSteps()
    {
        for (auto& s : shownStep)
            s.store (0, std::memory_order_relaxed);
    }
    std::atomic<double> beatsPlayed { 0.0 };
    std::array<std::atomic<float>, numTracks> volumeDb {}; // 0 dB
    std::array<std::atomic<bool>, numTracks> muted {};
    std::array<std::atomic<bool>, numTracks> soloed {};
    std::array<std::atomic<float>, numTracks + 1> peaks {}; // the tracks, then the master
    std::atomic<float> masterDb { 0.0f };
    static_assert (std::atomic<double>::is_always_lock_free);

    // Notes played by hand, from the command thread to the audio thread; and the steps the audio thread wrote, back to the
    // thread that tells the UI. Each queue has one writer and one reader, so neither side waits.
    struct PlayedNote { int track; int note; int velocity; };
    struct ChangedStep { int track; int slot; };
    static constexpr int queueSize = 64;
    juce::AbstractFifo played { queueSize };
    std::array<PlayedNote, queueSize> playedNotes {};
    juce::AbstractFifo changed { queueSize };
    std::array<ChangedStep, queueSize> changedSteps {};

    // Audio thread only.
    juce::AudioBuffer<float> scratch;
    std::array<float, numTracks> lastGain = [] { std::array<float, numTracks> g; g.fill (1.0f); return g; }();
    float lastMasterGain = masterGain;
    Limiter limiter;
    double sampleRate = 44100.0;
    bool running = false;
    double offlineEndBeat = std::numeric_limits<double>::max(); // while rendering offline: the beat where the song ends
    double beatPosition = 0.0;  // beats since play, fractional, at the start of the block being rendered
    long long nextStep = 0;     // the next sixteenth to schedule, counted from play
    std::array<int, numTracks> held;            // the note each track's pattern is holding, or -1
    std::array<bool, numTracks> heldTie {};     // that note is a tie: it is not released after its step
    std::array<double, numTracks> releaseBeat {}; // when to let it go
    int clickAt = -1;           // sample of the current block where a click starts, or -1
    bool clickAccent = false;
    int clickLength = 0;
    int clickRemaining = 0;
    float clickPhase = 0.0f;
    float clickStep = 0.0f;
};
