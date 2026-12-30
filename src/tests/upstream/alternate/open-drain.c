// PB0 controls the ODR latch. PB1 selects normal input with pull-up.
// Firmware samples PB6/PB7 through the actual IDR, with no host register edits.
typedef unsigned int Word;
#define REG(a) (*(volatile Word *)(a))
extern const Word stack_top;
extern const Word result;
void reset(void);
__attribute__((section(".vectors"),used))
const Word vectors[] = {(Word)&stack_top, (Word)reset};

void reset(void) {
    volatile Word *trace = (volatile Word *)&result;
    REG(PORT_CLOCK) |= CLOCK_MASK;
    (void)REG(PORT_CLOCK);
#ifdef F1
    Word mode = (REG(MODE) & ~0xff0000ffU) | 0x44U;
    REG(MODE) = mode | 0x66000000U;
#else
    Word mode = REG(MODE) & ~0xf00fU;
    REG(TYPE) |= 0xc0U;
    REG(PULL) = (REG(PULL) & ~0xf00fU) | 0x5000U;
    REG(MODE) = mode | 0x5000U;
#endif
    trace[0] = TAG;
    Word previous = ~0U;
    for (;;) {
        Word control = REG(IN_PORT) & 3U;
        if (control != previous) {
            previous = control;
            REG(OUT_PORT) = control ? 0xc0U : 0;
#ifdef F1
            REG(MODE) = mode | (control & 2U ? 0x88000000U : 0x66000000U);
#else
            REG(MODE) = mode | (control & 2U ? 0U : 0x5000U);
#endif
            trace[1] = control;
        }
        trace[2] = (REG(IN_PORT) >> 6) & 3U;
    }
}
