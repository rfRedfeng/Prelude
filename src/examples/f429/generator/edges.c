#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define RISES REG(0x20000100)
extern uint32_t stack_top;

void reset(void);
static void exti2(void) {
    REG(0x40013c14) = 4;
    RISES++;
}

__attribute__((section(".vectors"), used))
const uintptr_t vectors[] = {
    [0] = (uintptr_t)&stack_top,
    [1] = (uintptr_t)reset,
    [16 + 8] = (uintptr_t)exti2,
};

void reset(void) {
    RISES = 0;
    REG(0x40023830) |= 1u << 7;    // GPIOH clock. PH2 remains an input.
    REG(0x40023844) |= 1u << 14;   // SYSCFG clock
    REG(0x40013808) = 7u << 8;     // EXTI2 on PH2
    REG(0x40013c14) = 4;
    REG(0x40013c08) = 4;           // rising edge
    REG(0x40013c00) = 4;
    REG(0xe000e100) = 1u << 8;
    for (;;) __asm__ volatile("wfi");
}
