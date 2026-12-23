#include "../src/Recorder.h"
#include "Check.h"
#include "Tests.h"

#include <array>

namespace
{
// Just enough of a Track for Recorder::locate: a pattern of its own and some clips.
struct FakeTrack
{
    Pattern own;
    std::array<Clip, 4> clips;

    bool hasClips() const
    {
        for (const auto& c : clips)
            if (c.used.load())
                return true;
        return false;
    }

    Pattern& pattern() { return own; }

    Clip* clipAtBar (int bar)
    {
        for (auto& c : clips)
            if (c.used.load() && bar >= c.startBar.load() && bar < c.startBar.load() + c.lengthBars.load())
                return &c;
        return nullptr;
    }

    void addClip (int slot, int start, int bars)
    {
        clips[static_cast<size_t> (slot)].startBar.store (start);
        clips[static_cast<size_t> (slot)].lengthBars.store (bars);
        clips[static_cast<size_t> (slot)].used.store (true);
    }
};

void snapsToTheNearestSixteenth()
{
    using Recorder::nearestStep;
    CHECK (nearestStep (0.0) == 0);
    CHECK (nearestStep (0.12) == 0);   // just before the halfway point (0.125 beats)
    CHECK (nearestStep (0.13) == 1);
    CHECK (nearestStep (0.25) == 1);
    CHECK (nearestStep (3.99) == 16);  // right before the bar line goes to the next bar
    CHECK (nearestStep (4.0 + 0.05) == 16);
    CHECK (nearestStep (7.9) == 32);
}

void aTrackWithoutClipsLoopsItsPattern()
{
    FakeTrack track;
    const auto first = Recorder::locate (track, 5, 0);
    CHECK (first.pattern == &track.own && first.clip == nullptr && first.index == 5);

    track.own.setLength (8);
    CHECK (Recorder::locate (track, 16 + 11, 0).index == 3); // 27 % 8: a shorter pattern starts over sooner
}

void aTrackWithClipsWritesToTheClipUnderTheClock()
{
    FakeTrack track;
    track.addClip (0, 0, 1); // bar 1
    track.addClip (2, 2, 2); // bars 3 and 4
    const long long songSteps = 4 * Pattern::numSteps;

    const auto inFirst = Recorder::locate (track, 7, songSteps);
    CHECK (inFirst.clip == &track.clips[0] && inFirst.index == 7);

    CHECK (Recorder::locate (track, 16 + 3, songSteps).pattern == nullptr); // bar 2 has no clip: nowhere to write

    const auto inSecond = Recorder::locate (track, 2 * 16 + 5, songSteps);
    CHECK (inSecond.clip == &track.clips[2] && inSecond.index == 5);
    CHECK (Recorder::locate (track, 3 * 16 + 5, songSteps).index == 5); // the clip's second bar: its steps repeat

    // The song starts over after its last bar.
    const auto lap2 = Recorder::locate (track, songSteps + 9, songSteps);
    CHECK (lap2.clip == &track.clips[0] && lap2.index == 9);
}

void aShortClipWrapsAtItsLength()
{
    FakeTrack track;
    track.addClip (0, 0, 2);
    track.clips[0].pattern.setLength (4);
    CHECK (Recorder::locate (track, 6, 2 * Pattern::numSteps).index == 2);
}

void writingReplacesOnlyTheStepItLandsOn()
{
    FakeTrack track;
    track.own.set (0, 48, 100);
    track.own.set (4, 52, 100);

    const auto landing = Recorder::locate (track, Recorder::nearestStep (1.02), 0); // beat 1.02: sixteenth 4
    landing.pattern->set (landing.index, 60, 90);

    CHECK (track.own.step (4).note == 60 && track.own.step (4).velocity == 90);
    CHECK (track.own.step (0).note == 48); // the earlier take is still there
    CHECK (! track.own.step (8).active);
}
} // namespace

void runRecorderTests()
{
    snapsToTheNearestSixteenth();
    aTrackWithoutClipsLoopsItsPattern();
    aTrackWithClipsWritesToTheClipUnderTheClock();
    aShortClipWrapsAtItsLength();
    writingReplacesOnlyTheStepItLandsOn();
}
