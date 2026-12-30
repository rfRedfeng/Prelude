// Executed by the guest CPU. Only the test harness sets the external PA0 level.
typedef unsigned int Word;
#define REG(a) (*(volatile Word *)(a))
extern const Word stack_top;
extern const Word result;
void reset(void);
__attribute__((section(".vectors"),used))
const Word vectors[] = {(Word)&stack_top, (Word)reset};

void reset(void) {
    volatile Word *observed = (volatile Word *)&result;
    observed[0] = TAG;
    observed[1] = 0;
    REG(PORT_CLOCK) |= CLOCK_MASK;
    (void)REG(PORT_CLOCK);
#ifdef F1
    // Floating input on PA0, push-pull 2 MHz output on PA5.
    REG(MODE) = (REG(MODE) & ~0x00f0000fU) | 0x00200004U;
#else
    REG(MODE) = (REG(MODE) & ~(3U | (3U << 10))) | (1U << 10);
#endif
    // SysTick polls are independent of any host callbacks and GPIO updates.
    REG(0xe000e014U) = 127;
    REG(0xe000e018U) = 0;
    REG(0xe000e010U) = 5;
    for (;;) {
        Word value = REG(IN_PORT) & 1U;
        REG(OUT_PORT) = value << 5;
        observed[2] = value;
        if (REG(0xe000e010U) & (1U << 16)) observed[1]++;
    }
}
