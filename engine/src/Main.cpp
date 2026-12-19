#include <tracktion_engine/tracktion_engine.h>

#include "Sampler.h"

#include <iomanip>
#include <atomic>
#include <iostream>
#include <mutex>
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

// Event lines the UI listens for, printed after a successful load:
//   sample <seconds> <sample rate> <channels> <file name, may contain spaces>
//   peaks <N> <N lowest values> <N highest values>      (each -127..127)
void printLoadedSample (const Sampler::LoadedSample& loaded)
{
    std::ostringstream info;
    info << "sample " << std::fixed << std::setprecision (3) << loaded.seconds << ' '
         << std::setprecision (0) << loaded.sampleRate << ' ' << loaded.channels << ' '
         << loaded.name << '\n';

    info << "peaks " << loaded.peaks.min.size();
    for (const int v : loaded.peaks.min)
        info << ' ' << v;
    for (const int v : loaded.peaks.max)
        info << ' ' << v;

    emit (info.str());
}

// The current knob values, sent after every change and after every load so the UI can show them:
//   params <start> <end> <loopStart> <loopEnd> <loop 0|1> <tune in semitones> <gain in dB>
void printParams (const SampleParams& params)
{
    std::ostringstream out;
    out << "params " << std::fixed << std::setprecision (4)
        << params.start.load() << ' ' << params.end.load() << ' '
        << params.loopStart.load() << ' ' << params.loopEnd.load() << ' '
        << (params.loop.load() ? 1 : 0) << ' '
        << std::setprecision (2) << params.tune.load() << ' ' << params.gainDb.load();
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

// Tells the UI where each sounding note is in the sample, about 50 times a second:
//   playhead <count> <position 0..1 for each sounding voice>
// One extra line with count 0 is sent when the last voice stops, so the UI can clear its cursors.
// Off until asked with "playhead on": 50 lines a second would bury the prompt of anyone typing by hand.
class PlayheadReporter : public juce::Thread
{
public:
    explicit PlayheadReporter (const Sampler& samplerToWatch)
        : juce::Thread ("playhead"), sampler (samplerToWatch)
    {
        startThread();
    }

    ~PlayheadReporter() override { stopThread (1000); }

    void setEnabled (bool shouldReport) { enabled.store (shouldReport); }

    void run() override
    {
        bool wasSounding = false;

        while (! threadShouldExit())
        {
            if (! enabled.load())
            {
                wasSounding = false;
                wait (20);
                continue;
            }

            const auto positions = sampler.playbackPositions();

            if (! positions.empty() || wasSounding)
            {
                std::ostringstream line;
                line << "playhead " << positions.size() << std::fixed << std::setprecision (4);
                for (const float p : positions)
                    line << ' ' << p;
                emit (line.str());
            }

            wasSounding = ! positions.empty();
            wait (20);
        }
    }

private:
    const Sampler& sampler;
    std::atomic<bool> enabled { false };
};
} // namespace

// Commands arrive as one text line each on stdin:
//   load <path to an audio file>
//   set <start|end|loopStart|loopEnd|tune|gain|loop> <number>
//        positions are 0..1 of the file, tune is in semitones, gain in dB, loop is 0 or 1
//   noteOn <note 0-127> [velocity 1-127]      noteOff [note]   (no note = release everything)
//   playhead <on|off>                         where each note is in the sample, ~50 lines/s (off by default)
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

    Sampler sampler;
    audioDevices.addAudioCallback (&sampler);

    printDeviceInfo (*audioDevices.getCurrentAudioDevice());
    emit ("ready");

    PlayheadReporter playheads (sampler);

    std::string line;
    while (std::getline (std::cin, line)) // returns false when stdin closes
    {
        std::istringstream in (line);
        std::string command;
        in >> command;

        if (command.empty())
            continue;

        if (command == "load")
        {
            std::string path;
            std::getline (in >> std::ws, path); // the rest of the line, spaces included

            Sampler::LoadedSample loaded;
            if (const auto error = sampler.load (juce::File (path), loaded); error.isNotEmpty())
            {
                emit ("error " + error.toStdString());
            }
            else
            {
                printLoadedSample (loaded);
                printParams (sampler.parameters());

                std::ostringstream reply;
                reply << "ok loaded " << loaded.name.toStdString();
                if (loaded.fullSeconds > loaded.seconds)
                    reply << " (cut: first " << std::fixed << std::setprecision (1) << loaded.seconds
                          << " s of " << loaded.fullSeconds << " s)";
                emit (reply.str());
            }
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
            else if (const auto error = sampler.parameters().set (name, value, applied); error.isNotEmpty())
            {
                emit ("error " + error.toStdString());
            }
            else
            {
                printParams (sampler.parameters());
                std::ostringstream reply;
                reply << "ok " << name << ' ' << applied; // the value after clamping, not the one asked for
                emit (reply.str());
            }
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
                sampler.noteOn (juce::jlimit (0, 127, note), juce::jlimit (1, 127, velocity));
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
            else
            {
                if (note < 0)
                    sampler.allNotesOff();
                else
                    sampler.noteOff (juce::jlimit (0, 127, note));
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

    sampler.allNotesOff();
    juce::Thread::sleep (300); // let the release tails finish before removing the callback
    audioDevices.removeAudioCallback (&sampler);
    return 0;
}
