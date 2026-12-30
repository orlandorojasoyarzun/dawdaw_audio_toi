#include "../src/Exporter.h"
#include "Check.h"
#include "Tests.h"

#include <cmath>
#include <cstdio>
#include <set>
#include <vector>

namespace
{
constexpr double rate = 44100.0;

juce::File tempFile (const juce::String& name)
{
    return juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("dawdaw-exporter-tests").getChildFile (name);
}

// A 100 ms burst of a 440 Hz sine, the sample every track below plays.
juce::File makeSample()
{
    const auto file = tempFile ("burst.wav");
    file.getParentDirectory().createDirectory();
    file.deleteFile();
    juce::WavAudioFormat wav;
    std::unique_ptr<juce::FileOutputStream> stream (file.createOutputStream());
    std::unique_ptr<juce::AudioFormatWriter> writer (wav.createWriterFor (stream.get(), rate, 1u, 16, {}, 0));
    stream.release();
    juce::AudioBuffer<float> burst (1, static_cast<int> (0.1 * rate));
    for (int i = 0; i < burst.getNumSamples(); ++i)
        burst.setSample (0, i, 0.5f * std::sin (static_cast<float> (i) * 0.0627f));
    writer->writeFromAudioSampleBuffer (burst, 0, burst.getNumSamples());
    return file;
}

void loadBurst (Mixer& mixer)
{
    Track::LoadedSample loaded;
    const auto error = mixer.track (0).load (makeSample(), loaded);
    CHECK (error.isEmpty(), "loading the test sample: %s", error.toRawUTF8());
}

// The whole file, read back: channel 0.
struct Rendered
{
    std::vector<float> left;
    double sampleRate = 0.0;
    int bits = 0;
    bool floatingPoint = false;
    bool ok = false;
};

Rendered readBack (const juce::File& file)
{
    Rendered r;
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (file));
    if (reader == nullptr)
        return r;
    r.ok = true;
    r.sampleRate = reader->sampleRate;
    r.bits = static_cast<int> (reader->bitsPerSample);
    r.floatingPoint = reader->usesFloatingPointData;
    juce::AudioBuffer<float> data (static_cast<int> (reader->numChannels), static_cast<int> (reader->lengthInSamples));
    reader->read (&data, 0, data.getNumSamples(), 0, true, true);
    r.left.assign (data.getReadPointer (0), data.getReadPointer (0) + data.getNumSamples());
    return r;
}

// The loudest sample between two moments (seconds).
float peakBetween (const Rendered& r, double from, double to)
{
    float peak = 0.0f;
    const auto last = std::min (r.left.size(), static_cast<size_t> (to * r.sampleRate));
    for (auto i = static_cast<size_t> (from * r.sampleRate); i < last; ++i)
        peak = std::max (peak, std::abs (r.left[i]));
    return peak;
}

Exporter::Settings settings (const char* name, const char* format = "wav", int bits = 24)
{
    Exporter::Settings s;
    s.file = tempFile (name);
    s.format = format;
    s.bits = bits;
    s.sampleRate = rate;
    s.startBar = 0;
    s.endBar = 1;
    s.tailSeconds = 0.5;
    return s;
}

const std::function<void (double)> ignore = [] (double) {};
const std::atomic<bool> notCancelled { false };

// One bar at 120 bpm lasts 2 seconds; a note on steps 0 and 4 is heard at 0 and 0.5 s, and the burst lasts 0.1 s.
void testLengthAndNotes()
{
    Mixer mixer;
    loadBurst (mixer);
    mixer.track (0).pattern().set (0, 60, 100);
    mixer.track (0).pattern().set (4, 60, 100);

    const auto s = settings ("notes.wav");
    const auto error = Exporter::run (mixer, s, ignore, notCancelled);
    CHECK (error.isEmpty(), "export failed: %s", error.toRawUTF8());

    const auto r = readBack (s.file);
    CHECK (r.ok, "the file cannot be read");
    CHECK (std::abs (static_cast<double> (r.left.size()) - 2.5 * rate) <= 1.0, "length is %d frames, expected %d", static_cast<int> (r.left.size()), static_cast<int> (2.5 * rate));
    CHECK (std::abs (r.sampleRate - rate) < 0.5 && r.bits == 24, "format is %f Hz, %d bits", r.sampleRate, r.bits);
    CHECK (peakBetween (r, 0.01, 0.09) > 0.2f, "nothing is heard at the first step");
    CHECK (peakBetween (r, 0.51, 0.59) > 0.2f, "nothing is heard at the fifth step");
    CHECK (peakBetween (r, 0.7, 0.9) < 0.001f, "something is heard between the notes");
    CHECK (peakBetween (r, 2.2, 2.5) < 0.001f, "something is heard at the end of the tail");
}

void testBarRangeFollowsTheClips()
{
    Mixer mixer;
    loadBurst (mixer);
    CHECK (mixer.track (0).createClip (0, 1, 1).isEmpty(), "the clip could not be made"); // bar 2, counting from 1
    mixer.track (0).clip (0).pattern.set (0, 60, 100);

    auto s = settings ("clip-bar2.wav");
    s.startBar = 1;
    s.endBar = 2;
    CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "export of bar 2 failed");
    const auto bar2 = readBack (s.file);
    CHECK (peakBetween (bar2, 0.01, 0.09) > 0.2f, "the note of the clip is not at the start of bar 2");

    s = settings ("clip-bar1.wav");
    CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "export of bar 1 failed");
    const auto bar1 = readBack (s.file);
    CHECK (peakBetween (bar1, 0.0, 2.5) < 0.001f, "bar 1 has no clip but is not silent");
}

void testFormats()
{
    Mixer mixer;
    loadBurst (mixer);
    mixer.track (0).pattern().set (0, 60, 100);

    auto s = settings ("f32.wav", "wav", 32);
    s.sampleRate = 96000.0;
    CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "32 bit wav failed");
    auto r = readBack (s.file);
    CHECK (r.ok && r.floatingPoint && r.bits == 32 && std::abs (r.sampleRate - 96000.0) < 0.5, "wav: %d bits, float %d, %f Hz", r.bits, r.floatingPoint ? 1 : 0, r.sampleRate);
    CHECK (std::abs (static_cast<double> (r.left.size()) - 2.5 * 96000.0) <= 1.0, "96 kHz length is %d frames", static_cast<int> (r.left.size()));
    CHECK (peakBetween (r, 0.01, 0.09) > 0.2f, "the 96 kHz render is silent where the note plays");

    s = settings ("f16.wav", "wav", 16);
    CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "16 bit wav failed");
    r = readBack (s.file);
    CHECK (r.ok && r.bits == 16, "16 bit wav reads as %d bits", r.bits);

    s = settings ("f24.flac", "flac", 24);
    s.sampleRate = 48000.0;
    CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "flac failed");
    r = readBack (s.file);
    CHECK (r.ok && r.bits == 24 && std::abs (r.sampleRate - 48000.0) < 0.5, "flac reads as %d bits at %f Hz", r.bits, r.sampleRate);
    CHECK (peakBetween (r, 0.01, 0.09) > 0.2f, "the flac is silent where the note plays");
}

void testDeterministic()
{
    Mixer mixer;
    loadBurst (mixer);
    mixer.track (0).pattern().set (0, 60, 100);
    mixer.track (0).pattern().set (6, 64, 90);

    const auto a = settings ("a.wav", "wav", 32);
    const auto b = settings ("b.wav", "wav", 32);
    CHECK (Exporter::run (mixer, a, ignore, notCancelled).isEmpty(), "first render failed");
    CHECK (Exporter::run (mixer, b, ignore, notCancelled).isEmpty(), "second render failed");
    const auto ra = readBack (a.file);
    const auto rb = readBack (b.file);
    CHECK (ra.left == rb.left, "two renders of the same song are not the same");
}

void testCancelAndErrors()
{
    Mixer mixer;
    loadBurst (mixer);
    mixer.track (0).pattern().set (0, 60, 100);

    const std::atomic<bool> cancelled { true };
    const auto s = settings ("cancelled.wav");
    CHECK (Exporter::run (mixer, s, ignore, cancelled) == "cancelled", "cancel did not stop the export");
    CHECK (! s.file.existsAsFile(), "a cancelled export left its file");

    auto bad = settings ("bad.wav", "ogg");
    CHECK (Exporter::check (bad).isNotEmpty(), "an unknown format was accepted");
    bad = settings ("bad.wav", "flac", 32);
    CHECK (Exporter::check (bad).isNotEmpty(), "32 bit flac was accepted");
    bad = settings ("bad.wav");
    bad.endBar = 0;
    CHECK (Exporter::check (bad).isNotEmpty(), "an empty range was accepted");
    bad = settings ("bad.wav");
    bad.sampleRate = 22050.0;
    CHECK (Exporter::check (bad).isNotEmpty(), "22050 Hz was accepted");
    bad = settings ("bad.wav");
    bad.normalize = true;
    bad.normalizeDb = 3.0;
    CHECK (Exporter::check (bad).isNotEmpty(), "normalizing above 0 dB was accepted");
    if (Exporter::mp3Available())
    {
        bad = settings ("bad.mp3", "mp3", 100);
        CHECK (Exporter::check (bad).isNotEmpty(), "100 kbps mp3 was accepted");
        bad = settings ("bad.mp3", "mp3", 192);
        bad.sampleRate = 96000.0;
        CHECK (Exporter::check (bad).isNotEmpty(), "96 kHz mp3 was accepted");
    }
}

float peakOf (const Rendered& r) { return peakBetween (r, 0.0, static_cast<double> (r.left.size()) / r.sampleRate); }

void testNormalize()
{
    Mixer mixer;
    loadBurst (mixer);
    mixer.track (0).pattern().set (0, 60, 40); // a quiet note
    mixer.track (0).pattern().set (4, 60, 100);

    auto s = settings ("plain.wav", "wav", 32);
    CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "render without normalizing failed");
    const auto plain = readBack (s.file);
    CHECK (peakOf (plain) < 0.8f, "the test song is already loud (%f)", static_cast<double> (peakOf (plain)));

    for (const double db : { -1.0, -6.0, 0.0 })
    {
        s = settings ("norm.wav", "wav", 32);
        s.normalize = true;
        s.normalizeDb = db;
        CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "normalized render failed");
        const auto r = readBack (s.file);
        const double want = std::pow (10.0, db / 20.0);
        CHECK (std::abs (static_cast<double> (peakOf (r)) - want) < 0.002, "peak of %f dB is %f, expected %f", db, static_cast<double> (peakOf (r)), want);
        CHECK (r.left.size() == plain.left.size(), "normalizing changed the length");
        // The shape is the same, only louder: the quiet note keeps its ratio to the loud one.
        const double ratio = static_cast<double> (peakBetween (r, 0.01, 0.09)) / static_cast<double> (peakBetween (r, 0.51, 0.59));
        const double plainRatio = static_cast<double> (peakBetween (plain, 0.01, 0.09)) / static_cast<double> (peakBetween (plain, 0.51, 0.59));
        CHECK (std::abs (ratio - plainRatio) < 0.01, "normalizing changed the balance: %f against %f", ratio, plainRatio);
    }

    // 16 bits and flac go through the same second pass.
    s = settings ("norm16.wav", "wav", 16);
    s.normalize = true;
    CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "normalized 16 bit render failed");
    CHECK (std::abs (static_cast<double> (peakOf (readBack (s.file))) - std::pow (10.0, -1.0 / 20.0)) < 0.002, "16 bit normalized peak is off");

    // Silence stays silence, and the progress still ends at 1.
    Mixer empty;
    s = settings ("silent.wav");
    s.normalize = true;
    double last = 0.0;
    CHECK (Exporter::run (empty, s, [&] (double p) { last = p; }, notCancelled).isEmpty(), "normalizing silence failed");
    CHECK (peakOf (readBack (s.file)) < 1.0e-6f, "normalizing silence made noise");
    CHECK (last > 0.999, "progress of a normalized export ended at %f", last);

    // A cancel leaves nothing behind.
    s = settings ("norm-cancel.wav");
    s.normalize = true;
    const std::atomic<bool> cancelled { true };
    CHECK (Exporter::run (mixer, s, ignore, cancelled) == "cancelled", "cancel did not stop the normalized export");
    CHECK (! s.file.existsAsFile(), "a cancelled normalized export left its file");
}

void testMp3()
{
    if (! Exporter::mp3Available())
    {
        std::printf ("  (no LAME in this build: mp3 test skipped)\n");
        return;
    }
    Mixer mixer;
    loadBurst (mixer);
    mixer.track (0).pattern().set (0, 60, 100);

    for (const int kbps : { 128, 320 })
    {
        for (const bool normalize : { false, true })
        {
            auto s = settings ("song.mp3", "mp3", kbps);
            s.normalize = normalize;
            CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "mp3 export failed");
            // A constant bit rate: 2.5 seconds take kbps * 1000 / 8 * 2.5 bytes, give or take the encoder's padding and delay.
            const double expected = kbps * 1000.0 / 8.0 * 2.5;
            const auto size = static_cast<double> (s.file.getSize());
            CHECK (size > expected * 0.9 && size < expected * 1.25 + 4000.0, "%d kbps mp3 is %d bytes, expected about %d", kbps, static_cast<int> (size), static_cast<int> (expected));

            juce::MemoryBlock head;
            s.file.loadFileAsData (head);
            const auto* b = static_cast<const unsigned char*> (head.getData());
            CHECK (head.getSize() > 4 && b[0] == 0xFF && (b[1] & 0xE0) == 0xE0, "the mp3 does not start with a frame header");
        }
    }
}

// The notes of a track follow its play order: backward on 16 steps, step 0 sounds last and step 4 twelve steps later than 0.
void testPlayOrder()
{
    Mixer mixer;
    loadBurst (mixer);
    mixer.track (0).pattern().set (0, 60, 100);
    mixer.track (0).pattern().set (4, 60, 100);
    mixer.track (0).playOrder.store (PlayOrder::backward);

    auto s = settings ("backward.wav");
    CHECK (Exporter::run (mixer, s, ignore, notCancelled).isEmpty(), "backward export failed");
    auto r = readBack (s.file);
    CHECK (peakBetween (r, 0.01, 0.09) < 0.001f, "backward: step 0 is heard first");
    CHECK (peakBetween (r, 1.376, 1.46) > 0.2f, "backward: step 4 is not heard as the twelfth"); // step 11 of the lap, at 11 * 0.125 s
    CHECK (peakBetween (r, 1.876, 1.96) > 0.2f, "backward: step 0 is not heard last");

    // Random: over four bars the one note sounds once per bar, and not always at the same place.
    Mixer shuffled;
    loadBurst (shuffled);
    shuffled.track (0).pattern().set (3, 60, 100);
    shuffled.track (0).playOrder.store (PlayOrder::random);
    s = settings ("random.wav");
    s.endBar = 4;
    s.tailSeconds = 0.0;
    CHECK (Exporter::run (shuffled, s, ignore, notCancelled).isEmpty(), "random export failed");
    r = readBack (s.file);
    std::set<int> places;
    for (int bar = 0; bar < 4; ++bar)
    {
        int heard = 0;
        for (int step = 0; step < 16; ++step)
        {
            const double from = bar * 2.0 + step * 0.125 + 0.01;
            if (peakBetween (r, from, from + 0.08) > 0.2f)
            {
                ++heard;
                places.insert (step);
            }
        }
        CHECK (heard == 1, "random: bar %d plays the note %d times", bar + 1, heard);
    }
    CHECK (places.size() > 1, "random: the note is at the same step in all four bars");
}

void testProgress()
{
    Mixer mixer;
    loadBurst (mixer);
    mixer.track (0).pattern().set (0, 60, 100);
    std::vector<double> seen;
    CHECK (Exporter::run (mixer, settings ("progress.wav"), [&] (double p) { seen.push_back (p); }, notCancelled).isEmpty(), "export failed");
    CHECK (seen.size() > 5 && seen.back() > 0.999, "progress was reported %d times", static_cast<int> (seen.size()));
    bool rising = true;
    for (size_t i = 1; i < seen.size(); ++i)
        rising = rising && seen[i] >= seen[i - 1];
    CHECK (rising, "progress went backwards");
}
} // namespace

void runExporterTests()
{
    testLengthAndNotes();
    testBarRangeFollowsTheClips();
    testFormats();
    testDeterministic();
    testCancelAndErrors();
    testNormalize();
    testMp3();
    testPlayOrder();
    testProgress();
    tempFile ("x").getParentDirectory().deleteRecursively();
}
