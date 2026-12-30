#include "../src/PlayOrder.h"
#include "Check.h"
#include "Tests.h"

#include <set>
#include <vector>

namespace
{
void testForwardAndBackward()
{
    for (int i = 0; i < 40; ++i)
    {
        CHECK (PlayOrder::indexAt (PlayOrder::forward, i, 16, 1) == i % 16, "forward step %d", i);
        CHECK (PlayOrder::indexAt (PlayOrder::backward, i, 16, 1) == 15 - i % 16, "backward step %d", i);
        CHECK (PlayOrder::indexAt (PlayOrder::backward, i, 5, 1) == 4 - i % 5, "backward step %d of 5", i);
    }
    CHECK (PlayOrder::indexAt (PlayOrder::random, 7, 1, 1) == 0, "a pattern of one step has one step to play");
}

// A lap of the shuffle holds every step exactly once.
void testRandomIsAShuffle()
{
    for (const int length : { 2, 5, 8, 16 })
    {
        std::vector<std::vector<int>> laps;
        for (int lap = 0; lap < 12; ++lap)
        {
            std::set<int> seen;
            std::vector<int> order;
            for (int k = 0; k < length; ++k)
            {
                const int index = PlayOrder::indexAt (PlayOrder::random, static_cast<long long> (lap) * length + k, length, 42);
                CHECK (index >= 0 && index < length, "random gave step %d of %d", index, length);
                seen.insert (index);
                order.push_back (index);
            }
            CHECK (static_cast<int> (seen.size()) == length, "a lap of %d steps repeated or missed one", length);
            laps.push_back (order);
        }
        if (length >= 8)
        {
            bool allSame = true;
            for (const auto& lap : laps)
                allSame = allSame && lap == laps.front();
            CHECK (! allSame, "every lap of %d steps came out alike", length);
        }
    }
}

void testRandomIsRepeatable()
{
    for (int i = 0; i < 100; ++i)
        CHECK (PlayOrder::indexAt (PlayOrder::random, i, 16, 9) == PlayOrder::indexAt (PlayOrder::random, i, 16, 9), "random is not a function of the position");

    // Another salt (another track, or another time round the song) shuffles differently.
    int different = 0;
    for (int i = 0; i < 16; ++i)
        different += PlayOrder::indexAt (PlayOrder::random, i, 16, PlayOrder::saltOf (0, 0, 0)) != PlayOrder::indexAt (PlayOrder::random, i, 16, PlayOrder::saltOf (1, 0, 0)) ? 1 : 0;
    CHECK (different > 4, "two tracks shuffle the same way");
}
} // namespace

void runPlayOrderTests()
{
    testForwardAndBackward();
    testRandomIsAShuffle();
    testRandomIsRepeatable();
}
