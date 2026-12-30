// Self-contained F429 probe. No startup code, CMSIS or C runtime is linked.
#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define CR       REG(0x40023800)
#define PLLCFGR  REG(0x40023804)
#define CFGR     REG(0x40023808)
#define PB_ODR   REG(0x40020414)
#define ST_CTRL  REG(0xe000e010)
#define ST_LOAD  REG(0xe000e014)
#define ST_VAL   REG(0xe000e018)
#define READY    REG(0x20000100)
#define TICKS    REG(0x20000104)
#define RELEASES REG(0x20000108)
#define SOURCE   REG(0x2000010c)

extern uint32_t stack_top;
void reset(void);
static void systick(void) { TICKS++; }

static void exti2(void) {
    REG(0x40013c14) = 4;           // EXTI_PR, write one to clear
    RELEASES++;
    PB_ODR ^= 1;
}

__attribute__((section(".vectors"), used))
const uintptr_t vectors[] = {
    [0] = (uintptr_t)&stack_top,
    [1] = (uintptr_t)reset,
    [15] = (uintptr_t)systick,
    [16 + 8] = (uintptr_t)exti2,
};

static void change_clock(uint32_t n, uint32_t p, uint32_t mhz) {
    ST_CTRL = 0;
    CFGR = 0;                     // run from HSI while reprogramming the PLL
    while (CFGR & 12) {}
    CR &= ~(1u << 24);
    while (CR & (1u << 25)) {}
    PLLCFGR = 0x24400000u | ((p / 2 - 1) << 16) | (n << 6) | 25;
    CR |= 1u << 24;
    while (!(CR & (1u << 25))) {}
    CFGR = 2 | (5 << 10) | (4 << 13);
    while ((CFGR & 12) != 8) {}
    SOURCE = CFGR;
    ST_LOAD = mhz * 1000 - 1;
    ST_VAL = 0;
    ST_CTRL = 7;                  // HCLK, interrupt on transition to zero
    READY = mhz;
}

void reset(void) {
    REG(0x40023c00) = 1;          // Flash wait state for the 3.3 V test
    CR |= 1u << 16;
    while (!(CR & (1u << 17))) {}
    REG(0x40023830) |= (1 << 1) | (1 << 7);
    REG(0x40023844) |= 1 << 14;
    REG(0x40020418) = 1;          // PB0 starts high, LED off
    REG(0x40020400) |= 1;
    REG(0x40021c0c) |= 1 << 4;    // PH2 pulled up, switch to GND
    REG(0x40013808) = EXTI_PORT << 8;
    REG(0x40013c14) = 4;
    REG(0x40013c08) = 4;          // rising edge on release
    REG(0x40013c00) = 4;
    TICKS = RELEASES = 0;
    REG(0xe000e100) = 1 << 8;
    change_clock(240, 8, 30);
    while (TICKS < 2) __asm__ volatile("wfi");
    change_clock(240, 6, 40);
    while (TICKS < 4) __asm__ volatile("wfi");
    change_clock(360, 8, 45);
    for (;;) __asm__ volatile("wfi");
}
