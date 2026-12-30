#pragma once

#include <juce_audio_formats/juce_audio_formats.h>

#include "Mixer.h"

#include <atomic>
#include <cmath>
#include <functional>
#include <memory>

/** Writes the song to an audio file: the part from one bar to another, rendered by the mixer without the sound card (see
    Mixer::renderOffline), plus a tail. Pure of the device and the protocol, so the tests can run it on a Mixer of their own. */
namespace Exporter
{
struct Settings
{
    juce::File file;
    juce::String format = "wav"; // "wav" (16, 24 or 32 bits, the last one floating point) or "flac" (16 or 24)
    int bits = 24;
    double sampleRate = 44100.0; // 44100, 48000 or 96000
    int startBar = 0;            // the first bar, counting from 0
    int endBar = 1;              // one past the last bar
    double tailSeconds = 1.0;
};

/** An error message, or an empty string when the settings can be used. */
inline juce::String check (const Settings& s)
{
    if (s.format != "wav" && s.format != "flac")
        return "format must be wav or flac";
    if (s.format == "wav" && s.bits != 16 && s.bits != 24 && s.bits != 32)
        return "wav takes 16, 24 or 32 bits";
    if (s.format == "flac" && s.bits != 16 && s.bits != 24)
        return "flac takes 16 or 24 bits";
    if (s.sampleRate != 44100.0 && s.sampleRate != 48000.0 && s.sampleRate != 96000.0)
        return "sample rate must be 44100, 48000 or 96000";
    if (s.startBar < 0 || s.endBar <= s.startBar || s.endBar > Track::maxBars)
        return "bars must lie within 1 to " + juce::String (Track::maxBars) + ", the first before the last";
    if (s.tailSeconds < 0.0 || s.tailSeconds > 30.0)
        return "the tail is 0 to 30 seconds";
    return {};
}

/** Renders and writes. `progress` is called with 0..1 as it goes; when `cancel` becomes true the file is removed and "cancelled" is
    returned. Returns an empty string on success. The audio callback must not be running on `mixer` (see Mixer::renderOffline). */
inline juce::String run (Mixer& mixer, const Settings& s, const std::function<void (double)>& progress, const std::atomic<bool>& cancel)
{
    if (const auto error = check (s); error.isNotEmpty())
        return error;

    s.file.deleteFile(); // the stream would otherwise carry on at the end of an old file
    auto stream = std::make_unique<juce::FileOutputStream> (s.file);
    if (stream->failedToOpen())
        return "cannot write " + s.file.getFullPathName();

    std::unique_ptr<juce::AudioFormat> format;
    if (s.format == "flac")
        format = std::make_unique<juce::FlacAudioFormat>();
    else
        format = std::make_unique<juce::WavAudioFormat>();

    std::unique_ptr<juce::AudioFormatWriter> writer (format->createWriterFor (stream.get(), s.sampleRate, 2u, s.bits, {}, 0));
    if (writer == nullptr)
        return "cannot make a " + s.format + " file with those settings";
    stream.release(); // the writer owns it now

    const double secondsPerBar = Mixer::beatsPerBar * 60.0 / mixer.transportState().bpm;
    const double totalFrames = std::max (1.0, ((s.endBar - s.startBar) * secondsPerBar + s.tailSeconds) * s.sampleRate);

    long long written = 0;
    double lastReported = -1.0;
    Mixer::OfflineRange range;
    range.sampleRate = s.sampleRate;
    range.startBar = s.startBar;
    range.endBar = s.endBar;
    range.tailSeconds = s.tailSeconds;

    const bool completed = mixer.renderOffline (range, [&] (const juce::AudioBuffer<float>& block, int numSamples)
    {
        if (cancel.load())
            return false;
        writer->writeFromAudioSampleBuffer (block, 0, numSamples);
        written += numSamples;
        const double done = std::min (1.0, static_cast<double> (written) / totalFrames);
        if (done - lastReported >= 0.02)
        {
            lastReported = done;
            progress (done);
        }
        return true;
    });

    writer.reset(); // closes the file
    if (! completed)
    {
        s.file.deleteFile();
        return "cancelled";
    }
    progress (1.0);
    return {};
}
} // namespace Exporter
