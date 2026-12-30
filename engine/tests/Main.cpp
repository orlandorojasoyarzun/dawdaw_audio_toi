// Offline checks of the audio code, sample by sample. No audio device, no window: `ctest` runs it.

#include "Check.h"
#include "Tests.h"

int main()
{
    runEnvelopeTests();
    runFilterTests();
    runLfoTests();
    runRecorderTests();
    runLimiterTests();
    runSliceTests();
    runSlicerTests();
    runExporterTests();
    runPlayOrderTests();

    if (failures == 0)
        std::printf ("ALL CHECKS PASSED\n");
    else
        std::printf ("%d CHECKS FAILED\n", failures);
    return failures == 0 ? 0 : 1;
}
