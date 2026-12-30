// Small, source-controlled fixtures only. No C runtime, interrupts, or HAL.
#include <stdint.h>

extern const uint32_t stack_top;
void reset(void);
__attribute__((section(".vectors"), used)) const uintptr_t vectors[2] = {
    (uintptr_t)&stack_top, (uintptr_t)reset
};

#define REG(address) (*(volatile uint32_t *)(address))
#if defined(STM32F401xE)
#define CLOCK REG(0x40023830u) // RCC_AHB1ENR
#define PORT  0x40020000u      // GPIOA
#elif defined(STM32C562xx)
#define CLOCK REG(0x44020c8cu) // RCC_AHB2ENR
#define PORT  0x42020000u      // GPIOA
#elif !defined(IDLE)
#error select a supported probe
#endif

void reset(void) {
#ifdef IDLE
    // When all targets link at the same addresses the resulting raw bytes
    // can be indistinguishable, despite differing ELF CPU attributes.
    for (;;) __asm__ volatile ("nop");
#else
    CLOCK |= 1u;
    (void)CLOCK;
    uint32_t mode = REG(PORT);
    // PA0 input (external pulldown), PA5 output (default push-pull).
    REG(PORT) = (mode & ~(3u | (3u << 10))) | (1u << 10);
    for (;;) {
        uint32_t high = REG(PORT + 0x10) & 1u;
        REG(PORT + 0x18) = high ? 1u << 5 : 1u << 21;
    }
#endif
}
