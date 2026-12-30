#pragma once

#include "Clip.h"
#include "Pattern.h"
#include "PlayOrder.h"

#include <cmath>

/** Where a note played while the transport runs ends up in the song. Pure arithmetic, no audio: the Mixer calls it from the
    audio thread, and the tests call it with a made-up track. */
namespace Recorder
{
constexpr double stepBeats = 0.25; // a sixteenth note, the grid a played note snaps to

/** The sixteenth, counted from play, a moment (in beats since play) is closest to. Halfway goes to the later one. */
inline long long nearestStep (double beats)
{
    return static_cast<long long> (std::floor (beats / stepBeats + 0.5));
}

/** The step a played note is written to. `pattern` is null when there is nowhere to write it. */
struct Landing
{
    Clip* clip = nullptr; // set when the pattern belongs to a clip
    Pattern* pattern = nullptr;
    int index = 0;
};

/** Finds the step of `track` that the song plays at sixteenth `step` (counted from play), by the rule the Mixer plays by:
    a track with clips plays the clip that covers the bar, the song being `songSteps` long before it starts over, and a track
    without clips loops its own pattern at its own length. A bar no clip covers has nowhere to write.
    `direction` is the track's PlayOrder mode and `trackIndex` seeds its shuffle: the step found is the one heard then.
    `TrackLike` needs hasClips(), clipAtBar(int) returning Clip* and pattern(). */
template <typename TrackLike>
Landing locate (TrackLike& track, long long step, long long songSteps, int direction = PlayOrder::forward, int trackIndex = 0)
{
    Landing landing;
    if (track.hasClips() && songSteps > 0)
    {
        const long long songStep = step % songSteps;
        Clip* clip = track.clipAtBar (static_cast<int> (songStep / Pattern::numSteps));
        if (clip == nullptr)
            return landing;

        const long long position = songStep - static_cast<long long> (clip->startBar.load()) * Pattern::numSteps;
        landing.clip = clip;
        landing.pattern = &clip->pattern;
        landing.index = PlayOrder::indexAt (direction, position, clip->pattern.length(), PlayOrder::saltOf (trackIndex, step / songSteps, clip->startBar.load()));
        return landing;
    }

    landing.pattern = &track.pattern();
    landing.index = PlayOrder::indexAt (direction, step, landing.pattern->length(), PlayOrder::saltOf (trackIndex, 0, 0));
    return landing;
}
} // namespace Recorder
