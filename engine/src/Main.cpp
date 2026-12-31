#include <tracktion_engine/tracktion_engine.h>

#include "Exporter.h"
#include "Mixer.h"
#include "PatternGenerator.h"
#include "Slicer.h"

#include <array>
#include <iomanip>
#include <atomic>
#include <iostream>
#include <mutex>
#include <random>
#include <sstream>
#include <string>

namespace te = tracktion::engine;

namespace
{
// Two threads print (the command loop and the playhead reporter), so every line goes through here.
// One lock per line keeps lines from interleaving.
std::mutex outputMutex;

void emit (const std::string& text)
{
    const std::lock_guard<std::mutex> lock (outputMutex);
    std::cout << text << '\n' << std::flush;
}

// One line: the buffer we chose and the total output latency the driver reports.
// On CoreAudio the reported latency follows 2 * buffer + a fixed part, so it already
// includes the buffer; the two numbers must not be added together.
std::string latencySummary (juce::AudioIODevice& device)
{
    const auto toMs = [rate = device.getCurrentSampleRate()] (int samples)
    {
        return 1000.0 * samples / rate;
    };

    const int bufferSamples = device.getCurrentBufferSizeSamples();
    const int outputSamples = device.getOutputLatencyInSamples();

    std::ostringstream out;
    out << "buffer " << bufferSamples << " samples = " << toMs (bufferSamples) << " ms, "
        << "output latency " << outputSamples << " samples = " << toMs (outputSamples) << " ms";
    return out.str();
}

void printDeviceInfo (juce::AudioIODevice& device)
{
    std::ostringstream out;
    out << "device " << device.getName() << " (" << device.getTypeName() << ")\n"
        << "rate " << device.getCurrentSampleRate() << " Hz\n"
        << "latency " << latencySummary (device);
    emit (out.str());
}

// Returns an error message, or an empty string on success.
juce::String setBufferSize (juce::AudioDeviceManager& audioDevices, int samples)
{
    auto setup = audioDevices.getAudioDeviceSetup();
    setup.bufferSize = samples;
    return audioDevices.setAudioDeviceSetup (setup, true);
}

// Event lines the UI listens for, printed after a successful load. `track` is 0-based:
//   sample <track> <seconds> <sample rate> <channels> <file name, may contain spaces>
//   peaks <track> <N> <N lowest values> <N highest values>      (each -127..127)
void printLoadedSample (int track, const Track::LoadedSample& loaded)
{
    std::ostringstream info;
    info << "sample " << track << ' ' << std::fixed << std::setprecision (3) << loaded.seconds << ' '
         << std::setprecision (0) << loaded.sampleRate << ' ' << loaded.channels << ' '
         << loaded.name << '\n';

    info << "peaks " << track << ' ' << loaded.peaks.min.size();
    for (const int v : loaded.peaks.min)
        info << ' ' << v;
    for (const int v : loaded.peaks.max)
        info << ' ' << v;

    emit (info.str());
}

// The current knob values, sent after every change and after every load so the UI can show them:
//   params <track> <start> <end> <loopStart> <loopEnd> <loop 0|1> <tune in semitones> <gain in dB> <beats, 0 = off>
//          <attack s> <decay s> <sustain 0..1> <release s>
//          <filter 0 off|1 low pass|2 high pass|3 band pass> <cutoff Hz> <resonance 0..1> <filter amount in octaves>
//          <filter attack s> <filter decay s> <filter sustain 0..1> <filter release s>
//          <lfo destination 0 off|1 cutoff|2 pitch|3 volume> <lfo shape 0-5> <lfo amount 0..1> <lfo sync 0|1> <lfo rate Hz>
//          <lfo division 0-7> <lfo phase 0..1>
void printParams (int track, const SampleParams& params);

// The slicer of a track, sent after every change of it, after a load and after an unload:
//   slices <track> <on 0|1> <count> <the point where each slice begins, 0..1, in order>
void printSlices (int track, const SampleParams& params)
{
    std::ostringstream out;
    out << "slices " << track << ' ' << params.sliceOn.load() << ' ' << params.sliceCount.load() << std::fixed << std::setprecision (4);
    for (const float point : params.slices())
        out << ' ' << point;
    emit (out.str());
}

void printParams (int track, const SampleParams& params)
{
    std::ostringstream out;
    out << "params " << track << ' ' << std::fixed << std::setprecision (4)
        << params.start.load() << ' ' << params.end.load() << ' '
        << params.loopStart.load() << ' ' << params.loopEnd.load() << ' '
        << (params.loop.load() ? 1 : 0) << ' '
        << std::setprecision (2) << params.tune.load() << ' ' << params.gainDb.load() << ' ' << params.beats.load()
        << std::setprecision (3) << ' ' << params.attack.load() << ' ' << params.decay.load() << ' ' << params.sustain.load() << ' ' << params.release.load()
        << ' ' << params.filterType.load() << std::setprecision (1) << ' ' << params.cutoff.load()
        << std::setprecision (3) << ' ' << params.resonance.load() << ' ' << params.filterAmount.load() << ' ' << params.filterAttack.load()
        << ' ' << params.filterDecay.load() << ' ' << params.filterSustain.load() << ' ' << params.filterRelease.load()
        << ' ' << params.lfoDest.load() << ' ' << params.lfoShape.load() << ' ' << params.lfoAmount.load() << ' ' << params.lfoSync.load()
        << std::setprecision (2) << ' ' << params.lfoRate.load() << std::setprecision (3) << ' ' << params.lfoDivision.load() << ' ' << params.lfoPhase.load();
    emit (out.str());
}

// The clock, sent after every transport change and, while it runs, at every beat:
//   transport <playing 0|1> <bpm> <bar> <beat> <metronome 0|1> <step>
//        bar and beat count from 1, in 4/4; step counts sixteenths since play. Sent at every sixteenth.
std::string transportLine (const TransportState& state)
{
    std::ostringstream out;
    out << "transport " << (state.playing ? 1 : 0) << ' ' << std::fixed << std::setprecision (1) << state.bpm
        << ' ' << state.bar << ' ' << state.beat << ' ' << (state.metronome ? 1 : 0) << ' ' << state.step;
    return out.str();
}

// A track's pattern, sent after every change to it:
//   pattern <track> <length> <one entry per step, length of them>
//   each entry is "-" (off) or "<note>/<velocity>", e.g. 60/100; a tied step ends in "/t", e.g. 60/100/t
void printPattern (int track, const Pattern& pattern)
{
    std::ostringstream out;
    out << "pattern " << track << ' ' << pattern.length();
    for (int i = 0; i < pattern.length(); ++i)
    {
        const auto step = pattern.step (i);
        if (step.active)
            out << ' ' << step.note << '/' << step.velocity << (step.tie ? "/t" : "");
        else
            out << " -";
    }
    emit (out.str());
}

// A clip, sent after every change to it, or "gone" when it was deleted:
//   clip <track> <slot> <start bar, from 0> <length in bars> <pattern length> <one entry per step, like "pattern">
//   clip <track> <slot> gone
void printClip (int track, int slot, const Clip& clip)
{
    std::ostringstream out;
    out << "clip " << track << ' ' << slot << ' ' << clip.startBar.load() << ' ' << clip.lengthBars.load() << ' ' << clip.pattern.length();
    for (int i = 0; i < clip.pattern.length(); ++i)
    {
        const auto step = clip.pattern.step (i);
        if (step.active)
            out << ' ' << step.note << '/' << step.velocity << (step.tie ? "/t" : "");
        else
            out << " -";
    }
    emit (out.str());
}

// A channel strip, sent after every change to it, and the master after every change to it:
//   channel <track> <volume in dB> <muted 0|1> <solo 0|1>
//   master <volume in dB>
void printChannel (int track, const Mixer& mixer)
{
    std::ostringstream out;
    out << "channel " << track << ' ' << std::fixed << std::setprecision (1) << mixer.volume (track) << ' '
        << (mixer.isMuted (track) ? 1 : 0) << ' ' << (mixer.isSolo (track) ? 1 : 0);
    emit (out.str());
}

// The order a track plays its steps in, sent after every change to it:
//   order <track> <forward|backward|random>
const char* const orderNames[] = { "forward", "backward", "random" };

void printOrder (int track, const Mixer& mixer)
{
    emit ("order " + std::to_string (track) + ' ' + orderNames[mixer.track (track).playOrder.load()]);
}

void printMaster (const Mixer& mixer)
{
    std::ostringstream out;
    out << "master " << std::fixed << std::setprecision (1) << mixer.masterVolume();
    emit (out.str());
}

// Reads an optional integer argument, e.g. the "60" in "noteOn 60". Keeps `value` if absent.
bool readOptionalInt (std::istringstream& in, int& value)
{
    in >> std::ws;
    if (in.eof())
        return true;
    return static_cast<bool> (in >> value);
}

// Tells the UI where each sounding note is in its sample, about 50 times a second:
//   playhead <track> <count> <position 0..1 for each sounding voice>
// Also sent from here, while a track has a voice with its filter on:
//   livecutoff <track> <count> <the filter's cutoff in Hz for each such voice, with the envelope and the LFO in it>
// with one line of count 0 when the last one stops, like the playheads. The UI draws a ring moving along the filter's curve.
// Also sent from here, while enabled: the meters, "levels <dB of each track> <dB of the master>", whole dB, -60 = silence.
// One extra line with count 0 is sent when a track's last voice stops, so the UI can clear its cursors.
// Off until asked with "playhead on": 50 lines a second would bury the prompt of anyone typing by hand.
class PlayheadReporter : public juce::Thread
{
public:
    explicit PlayheadReporter (Mixer& mixerToWatch)
        : juce::Thread ("playhead"), mixer (mixerToWatch)
    {
        startThread();
    }

    ~PlayheadReporter() override { stopThread (1000); }

    void setEnabled (bool shouldReport) { enabled.store (shouldReport); }

    void run() override
    {
        std::array<bool, Mixer::numTracks> wasSounding {};
        std::array<bool, Mixer::numTracks> hadCutoffs {};
        std::string lastTransport;
        std::array<int, Mixer::numTracks> lastStep {};
        lastStep.fill (0);
        std::array<float, Mixer::numTracks + 1> levels {};
        levels.fill (minLevelDb);
        std::string lastLevels;

        while (! threadShouldExit())
        {
            // Steps the audio thread wrote while recording: send the new pattern or clip. This is not optional like the rest.
            for (int track = 0, slot = 0; mixer.takeRecordedChange (track, slot);)
            {
                if (slot >= 0)
                    printClip (track, slot, mixer.track (track).clip (slot));
                else
                    printPattern (track, mixer.track (track).pattern());
            }

            if (! enabled.load())
            {
                wasSounding.fill (false);
                hadCutoffs.fill (false);
                wait (20);
                continue;
            }

            for (int t = 0; t < Mixer::numTracks; ++t)
            {
                const auto positions = mixer.track (t).playbackPositions();
                auto& was = wasSounding[static_cast<size_t> (t)];

                if (! positions.empty() || was)
                {
                    std::ostringstream line;
                    line << "playhead " << t << ' ' << positions.size() << std::fixed << std::setprecision (4);
                    for (const float p : positions)
                        line << ' ' << p;
                    emit (line.str());
                }

                was = ! positions.empty();

                const auto cutoffs = mixer.track (t).liveCutoffs();
                auto& had = hadCutoffs[static_cast<size_t> (t)];
                if (! cutoffs.empty() || had)
                {
                    std::ostringstream line;
                    line << "livecutoff " << t << ' ' << cutoffs.size() << std::fixed << std::setprecision (1);
                    for (const float hz : cutoffs)
                        line << ' ' << hz;
                    emit (line.str());
                }
                had = ! cutoffs.empty();
            }

            // Which step each track is on, when it changes: the screen's moving bar follows the play order with it.
            //   stepnow <track> <clip slot, -1 for the track's own pattern> <step 0-15>    or: stepnow <track> off
            for (int t = 0; t < Mixer::numTracks; ++t)
            {
                const int now = mixer.playingStep (t); // 0: nothing, else 1 + (slot + 1) * 256 + step
                auto& last = lastStep[static_cast<size_t> (t)];
                if (now == last)
                    continue;
                last = now;
                if (now == 0)
                    emit ("stepnow " + std::to_string (t) + " off");
                else
                    emit ("stepnow " + std::to_string (t) + ' ' + std::to_string ((now - 1) / 256 - 1) + ' ' + std::to_string ((now - 1) % 256));
            }

            // The meters: the loudest point of each track since the last look, in dB, falling 1 dB per look
            // (50 dB a second) so the eye can follow. Only sent when a number changed, so silence costs nothing.
            std::ostringstream meters;
            meters << "levels";
            for (int i = 0; i <= Mixer::numTracks; ++i)
            {
                const float peak = mixer.takePeak (i);
                const float db = peak > 0.0f ? juce::Decibels::gainToDecibels (peak, minLevelDb) : minLevelDb;
                auto& level = levels[static_cast<size_t> (i)];
                level = std::max (db, level - 1.0f);
                meters << ' ' << static_cast<int> (std::lround (level));
            }
            if (const auto line = meters.str(); line != lastLevels)
            {
                lastLevels = line;
                emit (line);
            }

            // Only when something changed: that is once per beat while playing, not 50 lines a second.
            if (const auto line = transportLine (mixer.transportState()); line != lastTransport)
            {
                lastTransport = line;
                emit (line);
            }

            wait (20);
        }
    }

private:
    static constexpr float minLevelDb = -60.0f;
    Mixer& mixer;
    std::atomic<bool> enabled { false };
};
// A take is over (recording stopped or the transport did): the empty clips it made at the end of the song are removed.
void endTake (Mixer& mixer)
{
    const int track = mixer.followedTrack();
    for (const int slot : mixer.trimTake())
        emit ("clip " + std::to_string (track) + ' ' + std::to_string (slot) + " gone");
}

// The export of the song to a file, on a thread of its own so that "export cancel" and "quit" still get through. While it runs the
// mixer is taken off the sound card: it is rendered by this thread instead (Mixer::renderOffline), and no other command is accepted.
//   export progress <0..1>                      about every 2 %
//   export done <path>                          or: export error <reason>, export cancelled
class ExportJob : public juce::Thread
{
public:
    ExportJob (Mixer& mixerToUse, juce::AudioDeviceManager& devicesToUse)
        : juce::Thread ("export"), mixer (mixerToUse), devices (devicesToUse) {}
    ~ExportJob() override { cancel(); stopThread (60000); }

    bool busy() const { return isThreadRunning(); }
    void cancel() { cancelled.store (true); }

    /** Starts the export. The settings must already be checked. */
    void start (Exporter::Settings settingsToUse)
    {
        stopThread (60000);
        settings = std::move (settingsToUse);
        cancelled.store (false);
        startThread();
    }

private:
    void run() override
    {
        devices.removeAudioCallback (&mixer); // from here on this thread is the audio thread
        const auto error = Exporter::run (mixer, settings, [] (double p)
        {
            std::ostringstream line;
            line << "export progress " << std::fixed << std::setprecision (3) << p;
            emit (line.str());
        }, cancelled);
        devices.addAudioCallback (&mixer); // prepares the mixer for the sound card again

        if (error.isEmpty())
            emit ("export done " + settings.file.getFullPathName().toStdString());
        else if (error == "cancelled")
            emit ("export cancelled");
        else
            emit ("export error " + error.toStdString());
    }

    Mixer& mixer;
    juce::AudioDeviceManager& devices;
    Exporter::Settings settings;
    std::atomic<bool> cancelled { false };
};
} // namespace

// Commands arrive as one text line each on stdin:
// Commands for one track start with "track <0-7>":
//   track <n> load <path to an audio file>
//   track <n> volume <dB>                                   the track's fader: -60 (silence) to +6, 0 = unchanged
//   track <n> solo <on|off>                                 while any track is in solo, only those are heard
//   track <n> mute <on|off>                                 a muted track keeps running, silently
//   track <n> order <forward|backward|random>               the order the steps of its patterns play in: random plays every step once
//        per lap in a new mixed order (answers "order <track> <name>"). The recording of played notes follows the same order.
//   master volume <dB>                                      the master fader, same range
//   track <n> clip <slot 0-31> new <start bar from 0> <length in bars>    place an empty clip on the timeline (64 bars at most)
//   track <n> clip <slot> move <start bar>      track <n> clip <slot> size <bars>
//   track <n> clip <slot> duplicate             a copy right after it, in a free slot
//   track <n> clip <slot> delete
//   track <n> clip <slot> step|clear|length|random ...    like the same commands for the track's own pattern
//        a track with clips plays only its clips; the song is as long as the last clip of any track, then starts over
//   track <n> unload                                        empty the track (answers "unloaded <n>")
//   track <n> set <start|end|loopStart|loopEnd|tune|gain|loop|beats|attack|decay|sustain|release> <number>
//        attack, decay and release are seconds (up to 5), sustain a level from 0 to 1: the volume envelope of every note
//   track <n> set slice <0|1>                              the slicer on or off for this track (see "slices"; answers "slices ...")
//   track <n> slices set <p1> <p2> ...                      replace the slice points (0..1 of the file; sorted, at most 32)
//   track <n> slices add <position>      track <n> slices move <slice> <position>      track <n> slices delete <slice>
//   track <n> slices clear
//   track <n> slices grid <4|8|16>                          one point per quarter note, eighth or sixteenth between START and END;
//        that part lasts BEATS beats (with BEATS off, as many as it makes at the current tempo)
//   track <n> slices detect <sensitivity 0..1>              a point at every hit in the audio between START and END (default 0.5)
//        each answers "slices <track> <on> <count> <points...>". With the slicer on, a note picks a slice (C4 the first, C#4 the
//        second...), at the file's own pitch, until the next point (the last until END); other notes are silent
//   track <n> set <filter|cutoff|resonance|filterAmount|filterAttack|filterDecay|filterSustain|filterRelease> <number>
//        filter: 0 off, 1 low pass, 2 high pass, 3 band pass; cutoff in Hz (20 to 20000); resonance 0 to 1;
//        filterAmount: how many octaves the filter's own ADSR (the filter* times and level) moves the cutoff, -8 to 8
//   track <n> set <lfoDest|lfoShape|lfoAmount|lfoSync|lfoRate|lfoDivision|lfoPhase> <number>
//        lfoDest: 0 off, 1 cutoff, 2 pitch, 3 volume; lfoShape: 0 sine, 1 triangle, 2 square, 3 saw up, 4 saw down, 5 sample and hold;
//        lfoAmount 0 to 1 (up to 4 octaves of cutoff, 12 semitones of pitch, or all the volume); lfoSync 0 for Hz, 1 for the tempo;
//        lfoRate in Hz (0.05 to 20); lfoDivision 0 to 7: 1/16, 1/8, 1/4, 1/2 note, 1, 2, 4, 8 bars; lfoPhase 0 to 1
//        positions are 0..1 of the file, tune is in semitones, gain in dB, loop is 0 or 1,
//        beats is how many beats start..end lasts (0 = off: the sample keeps its own speed)
//   track <n> step <0-15> <note 0-127> [velocity 1-127] [tie]   turn a step of the pattern on (or change it);
//        a tied step plays the whole sample instead of being cut after its step, until a later step starts a note
//   track <n> step <0-15> off                               turn it off
//   track <n> clear                                         turn the whole pattern off
//   track <n> length <1-16>                                 how many steps the pattern plays before starting over
//   track <n> random <density 0-100> <scale> <low> <high> [root 0-11] [seed]
//        fill the pattern with random notes; scale is chromatic, major, minor, pentatonic or blues,
//        low and high are note numbers, root is the key (0 = C). Answers "ok random <seed>": the same seed
//        with the same settings gives the same pattern.
//   track <n> noteOn <note 0-127> [velocity 1-127]      track <n> noteOff [note]   (no note = release the track)
// Global commands:
//   noteOff                                   release every note on every track
//   playhead <on|off>                         where each note is in its sample, ~50 lines/s (off by default)
//   tempo <bpm>                               20 to 300
//   transport <play|stop>                     play starts every track that has a sample, all at the same sample
//   metronome <on|off>                        a click on every beat while the transport runs
//   record <on|off|follow <track>>            while on and the transport runs, a note played with "track <n> noteOn" is written
//        to the nearest sixteenth of that track's pattern, or of the clip under the clock if it has clips (a bar with no
//        clip drops it). It replaces the step it lands on and keeps the others; the new "pattern" or "clip" line follows.
//        "follow" also grows the song: when the clock reaches a bar past the last clip, that track gets a new empty clip there,
//        so a take can run on bar after bar. When the take ends (record off, or transport stop) the empty clips it made at the
//        end are deleted again ("clip <track> <slot> gone").
//   export <wav|flac|mp3> <bits or kbps> <sample rate> <first bar> <last bar> <tail seconds> <off|peak dB> <path>
//        writes the song from the first bar to the last (counting from 1, both included) to a file, as fast as the processor allows
//        and without the sound card, then a tail of silence-to-be: the notes that still ring die away in it. wav takes 16, 24 or 32
//        bits (32 is floating point), flac 16 or 24, mp3 128, 192, 256 or 320 kbps (constant, up to 48000 Hz, needs LAME at
//        build time); the rate is 44100, 48000 or 96000. "peak dB" (-12 to 0) scales the whole file so its highest peak lands
//        there; "off" leaves the level as it is. Mute, solo and the faders count; the metronome does not. Answers "ok export" at once, then "export progress <0..1>" and "export done <path>" (or
//        "export error <reason>" / "export cancelled"). While it runs, every command but "export cancel" and "quit" is refused,
//        and nothing is heard. The path comes from the app's main process, never from the renderer.
//   export cancel                             stops it and removes the unfinished file
//   export formats                            answers "export formats wav flac mp3" (mp3 only when the build has LAME)
//   buffer <samples>                          quit
// Every command is answered with one line on stdout: "ok ..." or "error <reason>".
int main()
{
    // Starts JUCE's message system; the audio device layer needs it on macOS.
    juce::ScopedJuceInitialiser_GUI juceInit;

    // Creating the engine also opens the default audio device.
    te::Engine engine { "dawdaw" };

    auto& audioDevices = engine.getDeviceManager().deviceManager;
    if (audioDevices.getCurrentAudioDevice() == nullptr)
    {
        std::cerr << "no audio device is open\n";
        return 1;
    }

    Mixer mixer;
    audioDevices.addAudioCallback (&mixer);

    printDeviceInfo (*audioDevices.getCurrentAudioDevice());
    emit ("ready");

    PlayheadReporter playheads (mixer);
    ExportJob exportJob (mixer, audioDevices);

    std::string line;
    while (std::getline (std::cin, line)) // returns false when stdin closes
    {
        std::istringstream in (line);
        std::string command;
        in >> command;

        if (command.empty())
            continue;

        if (exportJob.busy() && command != "export" && command != "quit")
        {
            emit ("error an export is running");
            continue;
        }

        // "track <n> <command> ..." aims a command at one track; the rest of the line is read as usual.
        Track* track = nullptr;
        int trackIndex = -1;
        if (command == "track")
        {
            if (! (in >> trackIndex) || trackIndex < 0 || trackIndex >= Mixer::numTracks)
            {
                emit ("error track must be a number from 0 to " + std::to_string (Mixer::numTracks - 1));
                continue;
            }
            track = &mixer.track (trackIndex);
            command.clear();
            in >> command;
        }

        // "track <n> clip <slot> ..." edits a clip. step, clear, length and random then work on the clip's pattern,
        // exactly as they do on the track's own; the rest (new, move, size, duplicate, delete) are handled here.
        Pattern* pattern = track != nullptr ? &track->pattern() : nullptr;
        int clipSlot = -1;
        if (command == "clip" && track != nullptr)
        {
            std::string what;
            if (! (in >> clipSlot >> what) || clipSlot < 0 || clipSlot >= Track::maxClips)
            {
                emit ("error clip expects: <slot 0-" + std::to_string (Track::maxClips - 1) + "> <command>");
                continue;
            }

            const auto done = [&] (const juce::String& error, const std::string& okText)
            {
                if (error.isNotEmpty())
                {
                    emit ("error " + error.toStdString());
                    return;
                }
                if (what == "delete")
                    emit ("clip " + std::to_string (trackIndex) + ' ' + std::to_string (clipSlot) + " gone");
                else
                    printClip (trackIndex, clipSlot, track->clip (clipSlot));
                emit ("ok " + okText);
            };

            int first = 0;
            int second = 0;
            if (what == "new")
            {
                if (! (in >> first >> second))
                    emit ("error clip new expects: <start bar> <length in bars>");
                else
                    done (track->createClip (clipSlot, first, second), "clip new");
                continue;
            }
            if (what == "move" || what == "size")
            {
                if (! (in >> first))
                    emit ("error clip " + what + " expects a number");
                else
                    done (what == "move" ? track->moveClip (clipSlot, first) : track->resizeClip (clipSlot, first), "clip " + what);
                continue;
            }
            if (what == "delete")
            {
                done (track->deleteClip (clipSlot), "clip delete");
                continue;
            }
            if (what == "duplicate")
            {
                int copy = -1;
                const auto error = track->duplicateClip (clipSlot, copy);
                if (error.isNotEmpty())
                    emit ("error " + error.toStdString());
                else
                {
                    printClip (trackIndex, copy, track->clip (copy));
                    emit ("ok clip duplicate " + std::to_string (copy));
                }
                continue;
            }
            if (what != "step" && what != "clear" && what != "length" && what != "random")
            {
                emit ("error unknown clip command: " + what);
                continue;
            }
            if (! track->clip (clipSlot).used.load())
            {
                emit ("error no clip in slot " + std::to_string (clipSlot));
                continue;
            }

            pattern = &track->clip (clipSlot).pattern;
            command = what;
        }
        // Tells the UI about the pattern that was just edited: the clip, or the track's own pattern.
        const auto report = [&]
        {
            if (clipSlot >= 0)
                printClip (trackIndex, clipSlot, track->clip (clipSlot));
            else
                printPattern (trackIndex, *pattern);
        };

        const bool needsTrack = command == "load" || command == "clip" || command == "unload" || command == "volume" || command == "mute" || command == "order" || command == "solo" || command == "set" || command == "noteOn" || command == "step" || command == "clear" || command == "random" || command == "length";
        if (needsTrack && track == nullptr)
        {
            emit ("error " + command + " needs a track: track <0-" + std::to_string (Mixer::numTracks - 1) + "> " + command);
            continue;
        }

        if (command == "load")
        {
            std::string path;
            std::getline (in >> std::ws, path); // the rest of the line, spaces included

            Track::LoadedSample loaded;
            if (const auto error = track->load (juce::File (path), loaded); error.isNotEmpty())
            {
                emit ("error " + error.toStdString());
            }
            else
            {
                printLoadedSample (trackIndex, loaded);
                printParams (trackIndex, track->parameters());
                printSlices (trackIndex, track->parameters());

                std::ostringstream reply;
                reply << "ok loaded " << loaded.name.toStdString();
                if (loaded.fullSeconds > loaded.seconds)
                    reply << " (cut: first " << std::fixed << std::setprecision (1) << loaded.seconds
                          << " s of " << loaded.fullSeconds << " s)";
                emit (reply.str());
            }
        }
        else if (command == "volume")
        {
            double db = 0.0;
            if (! (in >> db))
            {
                emit ("error volume expects a number in dB");
            }
            else
            {
                mixer.setVolume (trackIndex, db);
                printChannel (trackIndex, mixer);
                emit ("ok volume");
            }
        }
        else if (command == "order")
        {
            std::string name;
            in >> name;
            int mode = -1;
            for (int i = 0; i < PlayOrder::count; ++i)
                if (name == orderNames[i])
                    mode = i;
            if (mode < 0)
            {
                emit ("error order expects forward, backward or random");
            }
            else
            {
                mixer.track (trackIndex).playOrder.store (mode);
                printOrder (trackIndex, mixer);
                emit ("ok order " + name);
            }
        }
        else if (command == "mute")
        {
            std::string state;
            in >> state;
            if (state != "on" && state != "off")
            {
                emit ("error mute expects on or off");
            }
            else
            {
                mixer.setMuted (trackIndex, state == "on");
                printChannel (trackIndex, mixer);
                emit ("ok mute " + state);
            }
        }
        else if (command == "solo")
        {
            std::string state;
            in >> state;
            if (state != "on" && state != "off")
            {
                emit ("error solo expects on or off");
            }
            else
            {
                mixer.setSolo (trackIndex, state == "on");
                printChannel (trackIndex, mixer);
                emit ("ok solo " + state);
            }
        }
        else if (command == "master")
        {
            std::string what;
            double db = 0.0;
            if (! (in >> what >> db) || what != "volume")
            {
                emit ("error master expects: volume <dB>");
            }
            else
            {
                mixer.setMasterVolume (db);
                printMaster (mixer);
                emit ("ok master");
            }
        }
        else if (command == "unload")
        {
            track->unload();
            printParams (trackIndex, track->parameters());
            printSlices (trackIndex, track->parameters());
            emit ("unloaded " + std::to_string (trackIndex));
            emit ("ok unloaded");
        }
        else if (command == "set")
        {
            std::string name;
            double value = 0.0;
            double applied = 0.0;

            if (! (in >> name >> value))
            {
                emit ("error set expects a name and a number");
            }
            else if (const auto error = track->parameters().set (name, value, applied); error.isNotEmpty())
            {
                emit ("error " + error.toStdString());
            }
            else
            {
                printParams (trackIndex, track->parameters());
                if (name == "slice")
                    printSlices (trackIndex, track->parameters());
                std::ostringstream reply;
                reply << "ok " << name << ' ' << applied; // the value after clamping, not the one asked for
                emit (reply.str());
            }
        }
        else if (command == "slices")
        {
            std::string what;
            in >> what;
            auto& params = track->parameters();
            juce::String error;

            if (what == "set")
            {
                std::vector<float> points;
                for (double point = 0.0; in >> point;)
                    points.push_back (static_cast<float> (point));
                params.setSlices (std::move (points));
            }
            else if (what == "add")
            {
                double position = 0.0;
                if (in >> position)
                    error = params.addSlice (static_cast<float> (position));
                else
                    error = "slices add expects a position";
            }
            else if (what == "move")
            {
                int index = 0;
                double position = 0.0;
                double applied = 0.0;
                if (in >> index >> position)
                    error = params.moveSlice (index, static_cast<float> (position), applied);
                else
                    error = "slices move expects a slice number and a position";
            }
            else if (what == "delete")
            {
                int index = 0;
                if (in >> index)
                    error = params.deleteSlice (index);
                else
                    error = "slices delete expects a slice number";
            }
            else if (what == "clear")
            {
                params.setSlices ({});
            }
            else if (what == "grid" || what == "detect")
            {
                const auto* sound = track->sampleSound();
                if (sound == nullptr || sound->data.getNumSamples() == 0)
                {
                    error = "no sample loaded";
                }
                else if (what == "grid")
                {
                    // 4, 8 or 16: quarter notes, eighths or sixteenths.
                    int division = 0;
                    if (! (in >> division) || (division != 4 && division != 8 && division != 16))
                        error = "slices grid expects 4, 8 or 16";
                    else
                        params.setSlices (Slicer::gridPoints (params.start.load(), params.end.load(),
                                                              sound->data.getNumSamples() / sound->sourceSampleRate, params.beats.load(),
                                                              mixer.transportState().bpm, 4.0 / division));
                }
                else
                {
                    double sensitivity = 0.5;
                    in >> sensitivity;
                    params.setSlices (Slicer::transientPoints (sound->data, sound->sourceSampleRate, params.start.load(), params.end.load(),
                                                               static_cast<float> (sensitivity)));
                }
            }
            else
            {
                error = "slices expects set, add, move, delete or clear";
            }

            if (error.isNotEmpty())
            {
                emit ("error " + error.toStdString());
            }
            else
            {
                printSlices (trackIndex, params);
                emit ("ok slices");
            }
        }
        else if (command == "step")
        {
            int index = -1;
            std::string what;
            in >> index >> what;

            if (index < 0 || index >= Pattern::numSteps)
            {
                emit ("error step must be from 0 to " + std::to_string (Pattern::numSteps - 1));
            }
            else if (what == "off")
            {
                pattern->clearStep (index);
                report();
                emit ("ok step " + std::to_string (index) + " off");
            }
            else
            {
                std::istringstream rest (what);
                int note = -1;
                int velocity = 100;
                bool tie = false;
                bool valid = static_cast<bool> (rest >> note) && note >= 0 && note <= 127;
                for (std::string word; valid && (in >> word);) // the rest: a velocity and/or the word "tie"
                {
                    std::istringstream number (word);
                    if (word == "tie")
                        tie = true;
                    else
                        valid = static_cast<bool> (number >> velocity);
                }
                if (! valid)
                {
                    emit ("error step expects off or a note 0-127, an optional velocity and an optional tie");
                }
                else
                {
                    pattern->set (index, note, juce::jlimit (1, 127, velocity), tie);
                    report();
                    emit ("ok step " + std::to_string (index) + " " + std::to_string (note));
                }
            }
        }
        else if (command == "random")
        {
            int density = 0;
            std::string scale;
            int low = 0;
            int high = 0;
            int root = 0;
            long long seedValue = -1;

            if (! (in >> density >> scale >> low >> high) || ! readOptionalInt (in, root))
            {
                emit ("error random expects: <density 0-100> <scale> <low> <high> [root] [seed]");
            }
            else
            {
                in >> std::ws;
                if (! in.eof() && ! (in >> seedValue))
                {
                    emit ("error random seed must be a number");
                    continue;
                }

                const auto seed = seedValue >= 0 ? static_cast<unsigned int> (seedValue) : std::random_device{}();
                if (const auto error = PatternGenerator::generate (*pattern, juce::jlimit (0, 100, density), scale,
                                                                   low, high, juce::jlimit (0, 11, root), seed);
                    error.isNotEmpty())
                {
                    emit ("error " + error.toStdString());
                }
                else
                {
                    report();
                    emit ("ok random " + std::to_string (seed));
                }
            }
        }
        else if (command == "length")
        {
            int steps = 0;
            if (! (in >> steps))
            {
                emit ("error length expects a number");
            }
            else
            {
                const int applied = pattern->setLength (steps); // clamped to 1..16
                report();
                emit ("ok length " + std::to_string (applied));
            }
        }
        else if (command == "clear")
        {
            pattern->clear();
            report();
            emit ("ok clear");
        }
        else if (command == "noteOn")
        {
            int note = 60;
            int velocity = 100;
            if (! readOptionalInt (in, note) || ! readOptionalInt (in, velocity))
            {
                emit ("error noteOn expects numbers");
            }
            else
            {
                track->noteOn (juce::jlimit (0, 127, note), juce::jlimit (1, 127, velocity));
                mixer.recordNote (trackIndex, juce::jlimit (0, 127, note), juce::jlimit (1, 127, velocity));
                emit ("ok");
            }
        }
        else if (command == "noteOff")
        {
            int note = -1;
            if (! readOptionalInt (in, note))
            {
                emit ("error noteOff expects a number");
            }
            else if (note >= 0 && track == nullptr)
            {
                emit ("error noteOff with a note needs a track");
            }
            else
            {
                if (note >= 0)
                    track->noteOff (juce::jlimit (0, 127, note));
                else if (track != nullptr)
                    track->allNotesOff();
                else
                    mixer.allNotesOff();
                emit ("ok");
            }
        }
        else if (command == "playhead")
        {
            std::string state;
            in >> state;

            if (state != "on" && state != "off")
            {
                emit ("error playhead expects on or off");
            }
            else
            {
                playheads.setEnabled (state == "on");
                emit ("ok playhead " + state);
            }
        }
        else if (command == "tempo")
        {
            double bpm = 0.0;
            if (! (in >> bpm))
            {
                emit ("error tempo expects a number");
            }
            else
            {
                std::ostringstream reply;
                reply << "ok tempo " << mixer.setTempo (bpm); // the value after clamping
                emit (reply.str());
            }
        }
        else if (command == "transport")
        {
            std::string state;
            in >> state;

            if (state != "play" && state != "stop")
            {
                emit ("error transport expects play or stop");
            }
            else
            {
                if (state == "play")
                {
                    mixer.play();
                }
                else
                {
                    mixer.stop();
                    endTake (mixer);
                }
                emit ("ok transport " + state);
            }
        }
        else if (command == "metronome")
        {
            std::string state;
            in >> state;

            if (state != "on" && state != "off")
            {
                emit ("error metronome expects on or off");
            }
            else
            {
                mixer.setMetronome (state == "on");
                emit ("ok metronome " + state);
            }
        }
        else if (command == "record")
        {
            std::string state;
            in >> state;
            int follow = -1;

            if (state == "follow" && (! (in >> follow) || follow < 0 || follow >= Mixer::numTracks))
            {
                emit ("error record follow expects a track 0-" + std::to_string (Mixer::numTracks - 1));
            }
            else if (state != "on" && state != "off" && state != "follow")
            {
                emit ("error record expects on, off or follow <track>");
            }
            else
            {
                endTake (mixer); // whatever was recorded so far is done
                mixer.setRecording (state != "off", follow);
                emit ("ok record " + state);
            }
        }
        else if (command == "buffer")
        {
            int samples = 0;
            in >> samples;

            if (samples < 32 || samples > 4096)
                emit ("error buffer must be between 32 and 4096 samples");
            else if (const auto error = setBufferSize (audioDevices, samples); error.isNotEmpty())
                emit ("error " + error.toStdString());
            else
                emit ("ok " + latencySummary (*audioDevices.getCurrentAudioDevice()));
        }
        else if (command == "export")
        {
            std::string format;
            in >> format;
            if (format == "cancel")
            {
                exportJob.cancel();
                emit ("ok export cancel");
                continue;
            }

            if (format == "formats")
            {
                emit (Exporter::mp3Available() ? "export formats wav flac mp3" : "export formats wav flac");
                continue;
            }

            Exporter::Settings settings;
            int firstBar = 0;
            int lastBar = 0;
            std::string normalize;
            std::string path;
            if (! (in >> settings.bits >> settings.sampleRate >> firstBar >> lastBar >> settings.tailSeconds >> normalize))
            {
                emit ("error export expects: <wav|flac|mp3> <bits or kbps> <rate> <first bar> <last bar> <tail seconds> <off|peak dB> <path>");
                continue;
            }
            if (normalize != "off")
            {
                settings.normalize = true;
                settings.normalizeDb = juce::String (normalize).getDoubleValue();
            }
            std::getline (in >> std::ws, path); // the rest of the line, spaces included
            settings.format = format;
            settings.startBar = firstBar - 1; // the protocol counts bars from 1, the mixer from 0
            settings.endBar = lastBar;        // "last bar" is included
            settings.file = juce::File (path);

            if (exportJob.busy())
                emit ("error an export is running");
            else if (path.empty())
                emit ("error export needs a path");
            else if (const auto error = Exporter::check (settings); error.isNotEmpty())
                emit ("error " + error.toStdString());
            else
            {
                mixer.stop(); // the transport and any take end here, before the mixer leaves the sound card
                endTake (mixer);
                mixer.setRecording (false);
                exportJob.start (std::move (settings));
                emit ("ok export");
            }
        }
        else if (command == "quit")
        {
            emit ("ok");
            break;
        }
        else
        {
            emit ("error unknown command: " + command);
        }
    }

    exportJob.cancel(); // an export still running must end before the mixer leaves the sound card for good
    exportJob.stopThread (60000);
    mixer.allNotesOff();
    juce::Thread::sleep (300); // let the release tails finish before removing the callback
    audioDevices.removeAudioCallback (&mixer);
    return 0;
}
