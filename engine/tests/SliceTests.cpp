#include "../src/SampleParams.h"
#include "Check.h"
#include "Tests.h"

#include <cmath>
#include <cstdio>

namespace
{
bool same (const std::vector<float>& a, const std::vector<float>& b)
{
    if (a.size() != b.size())
        return false;
    for (size_t i = 0; i < a.size(); ++i)
        if (std::abs (a[i] - b[i]) > 1e-6f)
            return false;
    return true;
}

void testSetSortsAndCleans()
{
    SampleParams params;
    params.setSlices ({ 0.5f, 0.0f, 0.25f, 0.25f, 2.0f, -1.0f });
    // sorted, kept in 0..1, the repeated 0.25 and the second 0 (from -1) dropped
    const auto points = params.slices();
    CHECK (points.size() == 4, "expected 4 points, got %d", static_cast<int> (points.size()));
    CHECK (points.size() == 4 && points.front() == 0.0f && points[1] == 0.25f && points[2] == 0.5f && points.back() < 1.0f, "points not sorted or clamped");
}

void testAtMostThirtyTwo()
{
    SampleParams params;
    std::vector<float> many;
    for (int i = 0; i < 50; ++i)
        many.push_back (static_cast<float> (i) / 50.0f);
    params.setSlices (many);
    CHECK (params.sliceCount.load() == SampleParams::maxSlices, "kept %d points", params.sliceCount.load());
    CHECK (! params.addSlice (0.999f).isEmpty(), "a 33rd slice was accepted");
}

void testAddKeepsOrder()
{
    SampleParams params;
    params.setSlices ({ 0.0f, 0.5f });
    CHECK (params.addSlice (0.25f).isEmpty(), "add refused");
    CHECK (same (params.slices(), { 0.0f, 0.25f, 0.5f }), "added point not in its place");
}

void testMoveStopsAtNeighbours()
{
    SampleParams params;
    params.setSlices ({ 0.0f, 0.25f, 0.5f });
    double applied = 0.0;
    CHECK (params.moveSlice (1, 0.9f, applied).isEmpty(), "move refused");
    CHECK (applied < 0.5f && applied > 0.49f, "dragged past its neighbour: %f", applied);
    CHECK (params.slices().size() == 3, "a move changed the number of slices");
    CHECK (! params.moveSlice (7, 0.1f, applied).isEmpty(), "moving a slice that does not exist worked");
}

void testDeleteAndClear()
{
    SampleParams params;
    params.setSlices ({ 0.0f, 0.25f, 0.5f });
    CHECK (params.deleteSlice (1).isEmpty(), "delete refused");
    CHECK (same (params.slices(), { 0.0f, 0.5f }), "wrong point deleted");
    params.setSlices ({});
    CHECK (params.sliceCount.load() == 0, "clear left points");
}

void testSlicingNeedsSwitchAndPoints()
{
    SampleParams params;
    double applied = 0.0;
    CHECK (! params.slicing(), "slicing with nothing set");
    params.set ("slice", 1.0, applied);
    CHECK (! params.slicing(), "slicing on without any point");
    params.setSlices ({ 0.0f, 0.5f });
    CHECK (params.slicing(), "not slicing with the switch and points");
    params.resetRegion();
    CHECK (! params.slicing() && params.sliceOn.load() == 1, "a new file keeps points or loses the switch");
}
} // namespace

void runSliceTests()
{
    testSetSortsAndCleans();
    testAtMostThirtyTwo();
    testAddKeepsOrder();
    testMoveStopsAtNeighbours();
    testDeleteAndClear();
    testSlicingNeedsSwitchAndPoints();
}
