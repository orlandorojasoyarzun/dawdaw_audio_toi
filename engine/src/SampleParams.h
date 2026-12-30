#pragma once

#include <juce_core/juce_core.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <string>
#include <vector>

/** The knobs of the sampler. The command thread writes them, the audio thread reads them,
    so every value is an atomic: no locks, and a change is heard on the next audio block. */
struct SampleParams
{
    // Positions are fractions of the whole file, 0..1, so they do not depend on its length.
    std::atomic<float> start { 0.0f };     // where a note begins
    std::atomic<float> end { 1.0f };       // where it stops, when not looping
    std::atomic<float> loopStart { 0.0f }; // when looping, the part that repeats
    std::atomic<float> loopEnd { 1.0f };
    std::atomic<bool> loop { false };
    std::atomic<float> tune { 0.0f };      // semitones, fractions allowed (0.5 = 50 cents)
    std::atomic<float> gainDb { 0.0f };
    // How many beats the part between start and end lasts. 0 = off: the sample plays at its own speed.
    // Above 0 the speed follows the tempo, so that part always lasts exactly that many beats (re-pitch:
    // the tone moves with the speed). Whole loops of 4 or 8 beats then stay together on the grid.
    std::atomic<float> beats { 0.0f };
    // The volume envelope of every note, ADSR: attack, decay and release are times in seconds, sustain a level 0..1.
    // The defaults (a 2 ms fade in, an 80 ms fade out) are only there to avoid clicks.
    std::atomic<float> attack { 0.002f };
    std::atomic<float> decay { 0.0f };
    std::atomic<float> sustain { 1.0f };
    std::atomic<float> release { 0.08f };
    // The filter of every note: a type (0 off, 1 low pass, 2 high pass, 3 band pass), a cutoff in Hz and a resonance 0..1.
    // The filter has an envelope of its own, ADSR like the volume one, that moves the cutoff by `filterAmount` octaves
    // at its full level (negative closes the filter instead). The defaults pluck: opens at the start of the note and
    // falls back in a quarter of a second. Off (0) leaves the sound untouched.
    std::atomic<int> filterType { 0 };
    std::atomic<float> cutoff { 1000.0f };
    std::atomic<float> resonance { 0.2f };
    std::atomic<float> filterAmount { 0.0f };
    std::atomic<float> filterAttack { 0.002f };
    std::atomic<float> filterDecay { 0.25f };
    std::atomic<float> filterSustain { 0.0f };
    std::atomic<float> filterRelease { 0.1f };
    // The LFO: one slow wave that moves one thing. `lfoDest` 0 off, 1 cutoff, 2 pitch, 3 volume; `lfoShape` 0 sine, 1 triangle,
    // 2 square, 3 saw up, 4 saw down, 5 sample and hold. `lfoAmount` 0..1 is how far (see Lfo for what that means for each
    // destination). The rate is in Hz, or, with `lfoSync` on, a division of the tempo (`lfoDivision` 0..7: 1/16, 1/8, 1/4,
    // 1/2 note, 1, 2, 4, 8 bars; see Lfo::divisionBeats). `lfoPhase` 0..1 is where in its cycle every note starts the wave.
    std::atomic<int> lfoDest { 0 };
    std::atomic<int> lfoShape { 0 };
    std::atomic<float> lfoAmount { 0.5f };
    std::atomic<int> lfoSync { 0 };
    std::atomic<float> lfoRate { 1.0f };
    std::atomic<int> lfoDivision { 2 };
    std::atomic<float> lfoPhase { 0.0f };

    // The slicer: `slicePoints` are where each slice begins (fractions of the file, in order, at most `maxSlices`). With `sliceOn`
    // and at least one point, a note no longer sets the pitch but picks a slice: C4 (60) the first, C#4 the second and so on, at
    // the file's own pitch, until the next point (the last one until `end`). A note with no slice plays nothing.
    // The points belong to the file: loading another one clears them. Only the command thread changes them; the audio thread
    // reads one count and one or two points when a note starts, so a change is heard on the next note.
    static constexpr int maxSlices = 32;
    std::atomic<int> sliceOn { 0 };
    std::atomic<int> sliceCount { 0 };
    std::array<std::atomic<float>, maxSlices> slicePoints {};

    // Two points can never touch: a region of zero length would stop the loop or the note.
    static constexpr float minRegion = 0.0005f;
    static constexpr float maxTune = 48.0f;
    static constexpr float minGainDb = -60.0f;
    static constexpr float maxGainDb = 12.0f;
    static constexpr float minBeats = 0.25f;
    static constexpr float maxBeats = 256.0f;
    static constexpr float minAttack = 0.001f;   // times below this click
    static constexpr float minRelease = 0.005f;
    static constexpr float maxEnvelopeSeconds = 5.0f;
    static constexpr float minCutoff = 20.0f;
    static constexpr float maxCutoff = 20000.0f;
    static constexpr float maxFilterAmount = 8.0f; // octaves

    /** Sets one parameter by name. Returns an error message, or an empty string on success.
        `applied` is the value actually stored: out-of-range values are clamped, not rejected.
        Only the command thread calls this, so reading a value back here cannot race with a write. */
    juce::String set (const std::string& name, double value, double& applied)
    {
        const auto v = static_cast<float> (value);

        if (name == "start")          return store (start, juce::jlimit (0.0f, end.load() - minRegion, v), applied);
        if (name == "end")            return store (end, juce::jlimit (start.load() + minRegion, 1.0f, v), applied);
        if (name == "loopStart")      return store (loopStart, juce::jlimit (0.0f, loopEnd.load() - minRegion, v), applied);
        if (name == "loopEnd")        return store (loopEnd, juce::jlimit (loopStart.load() + minRegion, 1.0f, v), applied);
        if (name == "tune")           return store (tune, juce::jlimit (-maxTune, maxTune, v), applied);
        if (name == "gain")           return store (gainDb, juce::jlimit (minGainDb, maxGainDb, v), applied);
        if (name == "beats")          return store (beats, v <= 0.0f ? 0.0f : juce::jlimit (minBeats, maxBeats, v), applied);
        if (name == "attack")         return store (attack, juce::jlimit (minAttack, maxEnvelopeSeconds, v), applied);
        if (name == "decay")          return store (decay, juce::jlimit (0.0f, maxEnvelopeSeconds, v), applied);
        if (name == "sustain")        return store (sustain, juce::jlimit (0.0f, 1.0f, v), applied);
        if (name == "release")        return store (release, juce::jlimit (minRelease, maxEnvelopeSeconds, v), applied);
        if (name == "cutoff")         return store (cutoff, juce::jlimit (minCutoff, maxCutoff, v), applied);
        if (name == "resonance")      return store (resonance, juce::jlimit (0.0f, 1.0f, v), applied);
        if (name == "filterAmount")   return store (filterAmount, juce::jlimit (-maxFilterAmount, maxFilterAmount, v), applied);
        if (name == "filterAttack")   return store (filterAttack, juce::jlimit (minAttack, maxEnvelopeSeconds, v), applied);
        if (name == "filterDecay")    return store (filterDecay, juce::jlimit (0.0f, maxEnvelopeSeconds, v), applied);
        if (name == "filterSustain")  return store (filterSustain, juce::jlimit (0.0f, 1.0f, v), applied);
        if (name == "filterRelease")  return store (filterRelease, juce::jlimit (minRelease, maxEnvelopeSeconds, v), applied);

        if (name == "lfoAmount")      return store (lfoAmount, juce::jlimit (0.0f, 1.0f, v), applied);
        if (name == "lfoRate")        return store (lfoRate, juce::jlimit (0.05f, 20.0f, v), applied);
        if (name == "lfoPhase")       return store (lfoPhase, juce::jlimit (0.0f, 1.0f, v), applied);

        if (name == "lfoDest")        return storeInt (lfoDest, juce::jlimit (0, 3, static_cast<int> (std::lround (v))), applied);
        if (name == "lfoShape")       return storeInt (lfoShape, juce::jlimit (0, 5, static_cast<int> (std::lround (v))), applied);
        if (name == "lfoSync")        return storeInt (lfoSync, v != 0.0f ? 1 : 0, applied);
        if (name == "lfoDivision")    return storeInt (lfoDivision, juce::jlimit (0, 7, static_cast<int> (std::lround (v))), applied);

        if (name == "slice")          return storeInt (sliceOn, v != 0.0f ? 1 : 0, applied);

        if (name == "filter")
        {
            const int type = juce::jlimit (0, 3, static_cast<int> (std::lround (v)));
            filterType.store (type);
            applied = type;
            return {};
        }

        if (name == "loop")
        {
            loop.store (v != 0.0f);
            applied = v != 0.0f ? 1.0 : 0.0;
            return {};
        }

        return "unknown parameter: " + juce::String (name);
    }

    /** The part that repeats when looping: the loop points, cut down to fit between start and end.
        With the loop points untouched (the whole file) it is simply start..end. If the loop points
        lie outside start..end, so that nothing is left, it falls back to start..end too.
        The UI mirrors this rule in parameters.ts (effectiveLoop); change both together. */
    void effectiveLoop (float& from, float& to) const
    {
        from = std::max (loopStart.load(), start.load());
        to = std::min (loopEnd.load(), end.load());

        if (to - from < minRegion)
        {
            from = start.load();
            to = end.load();
        }
    }

    /** True when notes pick slices: the switch is on and there is something to pick. */
    bool slicing() const { return sliceOn.load() != 0 && sliceCount.load() > 0; }

    /** The points, in order. Command thread. */
    std::vector<float> slices() const
    {
        std::vector<float> points;
        for (int i = 0, n = sliceCount.load(); i < n; ++i)
            points.push_back (slicePoints[static_cast<size_t> (i)].load());
        return points;
    }

    /** Replaces all the points: sorted, kept inside 0..1, those too close to the one before dropped, the first `maxSlices` kept.
        Command thread. */
    void setSlices (std::vector<float> points)
    {
        std::sort (points.begin(), points.end());
        std::vector<float> kept;
        for (float p : points)
        {
            p = juce::jlimit (0.0f, 1.0f - minRegion, p);
            if (kept.size() < static_cast<size_t> (maxSlices) && (kept.empty() || p - kept.back() >= minRegion * 0.99f))
                kept.push_back (p);
        }

        // Points first when there are more, the count first when there are fewer: the audio thread never reads past what is written.
        const int count = static_cast<int> (kept.size());
        if (count < sliceCount.load())
            sliceCount.store (count);
        for (int i = 0; i < count; ++i)
            slicePoints[static_cast<size_t> (i)].store (kept[static_cast<size_t> (i)]);
        sliceCount.store (count);
    }

    /** Adds a point where it belongs. Returns an error when there are `maxSlices` already. Command thread. */
    juce::String addSlice (float position)
    {
        auto points = slices();
        if (static_cast<int> (points.size()) >= maxSlices)
            return "at most " + juce::String (maxSlices) + " slices";
        points.push_back (position);
        setSlices (std::move (points));
        return {};
    }

    /** Moves point `index` to `position`, never past its neighbours, so that the numbers of the slices stay put while dragging.
        Returns the place it went to in `applied`. Command thread. */
    juce::String moveSlice (int index, float position, double& applied)
    {
        auto points = slices();
        if (index < 0 || index >= static_cast<int> (points.size()))
            return "no such slice: " + juce::String (index);
        const float low = index > 0 ? points[static_cast<size_t> (index - 1)] + minRegion : 0.0f;
        const float high = index + 1 < static_cast<int> (points.size()) ? points[static_cast<size_t> (index + 1)] - minRegion : 1.0f - minRegion;
        points[static_cast<size_t> (index)] = juce::jlimit (low, std::max (low, high), position);
        applied = points[static_cast<size_t> (index)];
        setSlices (std::move (points));
        return {};
    }

    juce::String deleteSlice (int index)
    {
        auto points = slices();
        if (index < 0 || index >= static_cast<int> (points.size()))
            return "no such slice: " + juce::String (index);
        points.erase (points.begin() + index);
        setSlices (std::move (points));
        return {};
    }

    /** A new file has new positions and its own length in beats; tune, gain and the loop switch stay as the user left them. */
    void resetRegion()
    {
        start.store (0.0f);
        end.store (1.0f);
        loopStart.store (0.0f);
        loopEnd.store (1.0f);
        beats.store (0.0f); // a length in beats belongs to one file
        sliceCount.store (0); // so do the slices; the switch stays as the user left it
    }

private:
    static juce::String storeInt (std::atomic<int>& target, int value, double& applied)
    {
        target.store (value);
        applied = value;
        return {};
    }

    static juce::String store (std::atomic<float>& target, float value, double& applied)
    {
        target.store (value);
        applied = value;
        return {};
    }
};

static_assert (std::atomic<float>::is_always_lock_free, "the audio thread must never wait on a lock");
