// Both LEDs are active-low. WAKE (PA0) must be high at the one-second sample.
#include "board.h"

static void systick_irq(void) {
    uint32_t n = ++RAM(0);
    if (n % 500 == 0) PB(0x14) ^= 2;
    if (n == 1000 && (PA(0x10) & 1)) IWDG(0) = 0xaaaa;
}

static void timer_irq(void) {
    TIM(0x10) = 0;
    PB(0x14) ^= 1;
    RAM(1)++;
}

static void pair(uint32_t bcd) {
    print_byte('0' + ((bcd >> 4) & 15));
    print_byte('0' + (bcd & 15));
}

void reset(void) {
    RCC(0x30) |= 3;
    PB(0x14) = 3;
    PB(0) |= 5;
    if (RCC(0x74) & (1u << 29)) {
        RAM(0) = RTC(0);
        RAM(1) = RTC(4);
        PB(0x14) = 0;                   // Both LEDs on after watchdog reset
        for (;;) __asm__ volatile ("wfi");
    }
    RAM(0) = RAM(1) = 0;
    RCC(0x40) |= (1u << 28) | 2;
    RCC(0x44) |= 1u << 4;
    PA(0x0c) |= 2;                      // WAKE pull-down
    PA(0x24) = 0x70;
    PA(0) |= 2u << 18;
    UART(8) = 139;
    UART(0x0c) = 0x2008;
    calendar();
    REG(0xe000e100) = 1u << 29;
    TIM(0x28) = 1599;
    TIM(0x2c) = 4999;
    TIM(0x14) = 1;
    TIM(0x10) = 0;
    TIM(0x0c) = 1;
    REG(0xe000e014) = 15999;
    REG(0xe000e018) = 0;
    REG(0xe000e010) = 7;                // 1 ms SysTick at HSI 16 MHz
    TIM(0) = 1;                         // 500 ms TIM3 update
    IWDG(0) = 0x5555;
    IWDG(4) = 3;
    IWDG(8) = 2999;
    IWDG(0) = 0xcccc;

    uint32_t seen = 0;
    for (;;) {
        __asm__ volatile ("wfi");
        if (seen == RAM(1)) continue;
        seen = RAM(1);
        uint32_t time = RTC(0);
        (void)RTC(4);                   // Release the date shadow register
        pair(time >> 16);
        print_byte(':');
        pair(time >> 8);
        print_byte(':');
        pair(time);
        print_byte('\n');
    }
}

extern const uint32_t stack_top;
__attribute__((section(".vectors"), used)) const uintptr_t vectors[] = {
    [0] = (uintptr_t)&stack_top, [1] = (uintptr_t)reset,
    [15] = (uintptr_t)systick_irq, [16 + 29] = (uintptr_t)timer_irq
};
