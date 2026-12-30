// Programmed by the guest on reset. A short divider change must be visible
// even when host and debugger are both requesting a single long time slice.
typedef unsigned int Word;
#define CFGR (*(volatile Word *)(CLOCK_CONFIG))
extern const Word stack_top;
extern const Word result;
void reset(void);
__attribute__((section(".vectors"), used))
const Word vectors[] = {(Word)&stack_top, (Word)reset};

void reset(void) {
    volatile Word *trace = (volatile Word *)&result;
    Word original = CFGR;
    trace[0] = original;
    CFGR = (original & ~0xf0U) | 0x80U; // HPRE = Div2 on F1 and F4
    trace[1] = CFGR;
    for (unsigned i = 0; i < 16; i++) __asm__ volatile ("nop");
    CFGR = original;
    trace[2] = CFGR;
    trace[3] = TAG;
    for (;;) __asm__ volatile ("nop");
}
