#pragma once

#include <juce_audio_formats/juce_audio_formats.h>

#include "Mixer.h"

#include <algorithm>
#include <atomic>
#include <cmath>
#include <functional>
#include <memory>
#include <vector>

#if DAWDAW_HAVE_MP3
 #include <lame/lame.h>
#endif

/** Writes the song to an audio file: the part from one bar to another, rendered by the mixer without the sound card (see
    Mixer::renderOffline), plus a tail, optionally normalized to a peak. Pure of the device and the protocol, so the tests can run it
    on a Mixer of their own. */
namespace Exporter
{
struct Settings
{
    juce::File file;
    juce::String format = "wav"; // "wav" (16, 24 or 32 bits, the last one floating point), "flac" (16 or 24) or "mp3"
    int bits = 24;               // for mp3 this is the bit rate in kbps: 128, 192, 256 or 320
    double sampleRate = 44100.0; // 44100, 48000 or 96000 (mp3: not 96000)
    int startBar = 0;            // the first bar, counting from 0
    int endBar = 1;              // one past the last bar
    double tailSeconds = 1.0;
    bool normalize = false;      // scale the whole file so that its highest peak lands on `normalizeDb`
    double normalizeDb = -1.0;   // -12 to 0
};

/** True when this build can write mp3 (it needs the LAME library at build time). */
inline bool mp3Available()
{
#if DAWDAW_HAVE_MP3
    return true;
#else
    return false;
#endif
}

/** An error message, or an empty string when the settings can be used. */
inline juce::String check (const Settings& s)
{
    if (s.format != "wav" && s.format != "flac" && s.format != "mp3")
        return "format must be wav, flac or mp3";
    if (s.format == "mp3" && ! mp3Available())
        return "this build has no mp3 encoder";
    if (s.format == "wav" && s.bits != 16 && s.bits != 24 && s.bits != 32)
        return "wav takes 16, 24 or 32 bits";
    if (s.format == "flac" && s.bits != 16 && s.bits != 24)
        return "flac takes 16 or 24 bits";
    if (s.format == "mp3" && s.bits != 128 && s.bits != 192 && s.bits != 256 && s.bits != 320)
        return "mp3 takes 128, 192, 256 or 320 kbps";
    if (s.sampleRate != 44100.0 && s.sampleRate != 48000.0 && s.sampleRate != 96000.0)
        return "sample rate must be 44100, 48000 or 96000";
    if (s.format == "mp3" && s.sampleRate > 48000.0)
        return "mp3 goes up to 48000 Hz";
    if (s.startBar < 0 || s.endBar <= s.startBar || s.endBar > Track::maxBars)
        return "bars must lie within 1 to " + juce::String (Track::maxBars) + ", the first before the last";
    if (s.tailSeconds < 0.0 || s.tailSeconds > 30.0)
        return "the tail is 0 to 30 seconds";
    if (s.normalize && (s.normalizeDb < -12.0 || s.normalizeDb > 0.0))
        return "normalize takes -12 to 0 dB";
    return {};
}

namespace detail
{
/** Where the finished audio goes: a file of one format. */
struct Sink
{
    virtual ~Sink() = default;
    virtual void write (const juce::AudioBuffer<float>& block, int numSamples) = 0;
    /** Closes the file; false if the encoder failed. */
    virtual bool finish() = 0;
};

/** WAV and FLAC, through JUCE's writers. */
struct WriterSink : Sink
{
    explicit WriterSink (std::unique_ptr<juce::AudioFormatWriter> w) : writer (std::move (w)) {}
    void write (const juce::AudioBuffer<float>& block, int numSamples) override { writer->writeFromAudioSampleBuffer (block, 0, numSamples); }
    bool finish() override { writer.reset(); return true; }
    std::unique_ptr<juce::AudioFormatWriter> writer;
};

#if DAWDAW_HAVE_MP3
/** MP3, through LAME. */
struct Mp3Sink : Sink
{
    Mp3Sink (std::unique_ptr<juce::FileOutputStream> s, double rate, int kbps) : stream (std::move (s)), lame (lame_init())
    {
        if (lame == nullptr)
            return;
        lame_set_in_samplerate (lame, static_cast<int> (rate));
        lame_set_out_samplerate (lame, static_cast<int> (rate));
        lame_set_num_channels (lame, 2);
        lame_set_mode (lame, JOINT_STEREO);
        lame_set_brate (lame, kbps);
        lame_set_VBR (lame, vbr_off); // constant bit rate: the number the user picked is the number they get
        lame_set_quality (lame, 2);   // slow and good: the export is not in a hurry
        lame_set_bWriteVbrTag (lame, 0);
        if (lame_init_params (lame) < 0)
        {
            lame_close (lame);
            lame = nullptr;
        }
    }
    ~Mp3Sink() override { if (lame != nullptr) lame_close (lame); }
    bool ok() const { return lame != nullptr; }

    void write (const juce::AudioBuffer<float>& block, int numSamples) override
    {
        if (lame == nullptr)
            return;
        out.resize (static_cast<size_t> (numSamples) * 5 / 4 + 7200);
        const int bytes = lame_encode_buffer_ieee_float (lame, block.getReadPointer (0), block.getReadPointer (1), numSamples,
                                                         out.data(), static_cast<int> (out.size()));
        if (bytes < 0)
            failed = true;
        else
            stream->write (out.data(), static_cast<size_t> (bytes));
    }

    bool finish() override
    {
        if (lame == nullptr)
            return false;
        out.resize (7200);
        const int bytes = lame_encode_flush (lame, out.data(), static_cast<int> (out.size()));
        if (bytes > 0)
            stream->write (out.data(), static_cast<size_t> (bytes));
        stream->flush();
        stream.reset();
        return ! failed;
    }

    std::unique_ptr<juce::FileOutputStream> stream;
    lame_t lame;
    std::vector<unsigned char> out;
    bool failed = false;
};
#endif

/** Opens the sink for the settings, or returns null with `error` set. */
inline std::unique_ptr<Sink> openSink (const Settings& s, const juce::File& file, juce::String& error)
{
    file.deleteFile(); // the stream would otherwise carry on at the end of an old file
    auto stream = std::make_unique<juce::FileOutputStream> (file);
    if (stream->failedToOpen())
    {
        error = "cannot write " + file.getFullPathName();
        return nullptr;
    }

    if (s.format == "mp3")
    {
#if DAWDAW_HAVE_MP3
        auto sink = std::make_unique<Mp3Sink> (std::move (stream), s.sampleRate, s.bits);
        if (! sink->ok())
        {
            error = "the mp3 encoder refused those settings";
            return nullptr;
        }
        return sink;
#else
        error = "this build has no mp3 encoder";
        return nullptr;
#endif
    }

    std::unique_ptr<juce::AudioFormat> format;
    if (s.format == "flac")
        format = std::make_unique<juce::FlacAudioFormat>();
    else
        format = std::make_unique<juce::WavAudioFormat>();

    std::unique_ptr<juce::AudioFormatWriter> writer (format->createWriterFor (stream.get(), s.sampleRate, 2u, s.bits, {}, 0));
    if (writer == nullptr)
    {
        error = "cannot make a " + s.format + " file with those settings";
        return nullptr;
    }
    stream.release(); // the writer owns it now
    return std::make_unique<WriterSink> (std::move (writer));
}
} // namespace detail

/** Renders and writes. `progress` is called with 0..1 as it goes; when `cancel` becomes true the file is removed and "cancelled" is
    returned. Returns an empty string on success. The audio callback must not be running on `mixer` (see Mixer::renderOffline).
    With normalize on, the song is rendered into a temporary 32-bit file first, whose peak sets the gain of the final file. */
inline juce::String run (Mixer& mixer, const Settings& s, const std::function<void (double)>& progress, const std::atomic<bool>& cancel)
{
    if (const auto error = check (s); error.isNotEmpty())
        return error;

    // Without normalizing the render goes straight into the file. With it, into a float file whose peak we measure.
    juce::File temp;
    Settings first = s;
    if (s.normalize)
    {
        temp = juce::File::createTempFile (".wav");
        first.file = temp;
        first.format = "wav";
        first.bits = 32;
    }

    juce::String error;
    auto sink = detail::openSink (first, first.file, error);
    if (sink == nullptr)
        return error;

    const double renderShare = s.normalize ? 0.85 : 1.0; // of the progress bar: the rest is the second pass
    const double secondsPerBar = Mixer::beatsPerBar * 60.0 / mixer.transportState().bpm;
    const double totalFrames = std::max (1.0, ((s.endBar - s.startBar) * secondsPerBar + s.tailSeconds) * s.sampleRate);

    long long written = 0;
    float peak = 0.0f;
    double lastReported = -1.0;
    const auto report = [&] (double done)
    {
        if (done - lastReported >= 0.02)
        {
            lastReported = done;
            progress (done);
        }
    };

    Mixer::OfflineRange range;
    range.sampleRate = s.sampleRate;
    range.startBar = s.startBar;
    range.endBar = s.endBar;
    range.tailSeconds = s.tailSeconds;

    const bool completed = mixer.renderOffline (range, [&] (const juce::AudioBuffer<float>& block, int numSamples)
    {
        if (cancel.load())
            return false;
        if (s.normalize)
            peak = std::max ({ peak, block.getMagnitude (0, 0, numSamples), block.getMagnitude (1, 0, numSamples) });
        sink->write (block, numSamples);
        written += numSamples;
        report (std::min (1.0, static_cast<double> (written) / totalFrames) * renderShare);
        return true;
    });

    bool encoded = sink->finish();
    sink.reset();
    const auto fail = [&] (const juce::String& message)
    {
        s.file.deleteFile();
        temp.deleteFile();
        return message;
    };
    if (! completed)
        return fail ("cancelled");
    if (! encoded)
        return fail ("the encoder failed");

    if (s.normalize)
    {
        // Second pass: read the float file back, scale it and write it in the format asked for.
        const double target = std::pow (10.0, s.normalizeDb / 20.0);
        const float gain = peak > 1.0e-6f ? static_cast<float> (target / peak) : 1.0f; // silence stays silence

        juce::WavAudioFormat wav;
        std::unique_ptr<juce::AudioFormatReader> reader (wav.createReaderFor (new juce::FileInputStream (temp), true));
        auto out = detail::openSink (s, s.file, error);
        if (reader == nullptr || out == nullptr)
            return fail (error.isEmpty() ? juce::String ("cannot read back the render") : error);

        juce::AudioBuffer<float> block (2, 4096);
        for (juce::int64 pos = 0; pos < reader->lengthInSamples;)
        {
            if (cancel.load())
            {
                out->finish();
                return fail ("cancelled");
            }
            const int n = static_cast<int> (std::min<juce::int64> (4096, reader->lengthInSamples - pos));
            reader->read (&block, 0, n, pos, true, true);
            block.applyGain (0, n, gain);
            out->write (block, n);
            pos += n;
            report (renderShare + (1.0 - renderShare) * static_cast<double> (pos) / static_cast<double> (reader->lengthInSamples));
        }
        encoded = out->finish();
        reader.reset();
        temp.deleteFile();
        if (! encoded)
            return fail ("the encoder failed");
    }

    progress (1.0);
    return {};
}
} // namespace Exporter
