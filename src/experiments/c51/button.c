#include <8051.h>

void main(void) {
    P1_0 = 1;  // Release the input. The button connects it to ground.
    for (;;) {
        P2_0 = P1_0;  // The LED is wired for current sinking.
    }
}
