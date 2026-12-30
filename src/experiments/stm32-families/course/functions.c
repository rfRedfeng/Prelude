#include <stdint.h>

uint32_t larger(uint32_t a, uint32_t b) {
    return a >= b ? a : b;
}

extern uint32_t sum5(uint32_t, uint32_t, uint32_t, uint32_t, uint32_t);
uint32_t call_sum(void) {
    return sum5(5, 10, 15, 20, 25);
}

char *copy_text(char *to, const char *from) {
    char *start = to;
    while ((*to++ = *from++) != 0) {}
    return start;
}

// Only the two pins and three registers under test are modeled by observe.py.
void alternate(void) {
    volatile uint32_t *const clock = (volatile uint32_t *)0x40023830;
    volatile uint32_t *const mode = (volatile uint32_t *)0x40020400;
    volatile uint32_t *const data = (volatile uint32_t *)0x40020414;
    *clock |= 2;
    (void)*clock;
#ifdef ONE_OUTPUT
    *mode = (*mode & ~15u) | 1;
#else
    *mode = (*mode & ~15u) | 5;
#endif
    *data = 2;
    *data = 1;
}
