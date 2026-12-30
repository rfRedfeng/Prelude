// F429 teaching fixture. HSI 16 MHz, external LSE, PA9 wired to PA10.
#include "board.h"

static void timer_irq(void) {
    TIM(0x10) = 0;                      // Clear UIF
    RAM(0)++;
    if (RAM(0) == 10) TIM(0) = 0;       // Stop at the tenth period
}

static void uart_irq(void) {
    if (UART(0) & (1u << 5)) {
        uint32_t byte = UART(4);
        uint32_t n = RAM(2);
        if (n < 16) RAM(3 + n) = byte;
        RAM(2) = n + 1;
    }
}

static void adc_irq(void) {
    RAM(1) = ADC(0x4c);                 // Reading DR clears EOC
}

void reset(void) {
    if (RCC(0x74) & (1u << 29)) {       // Reloaded after IWDG reset
        RAM(0) = RTC(0x50);
        RAM(1) = RTC(0);
        RAM(2) = RTC(4);
        for (;;) __asm__ volatile ("wfi");
    }

    RAM(0) = RAM(1) = RAM(2) = 0;
    RCC(0x30) |= 3;
    RCC(0x40) |= (1u << 28) | 2;
    RCC(0x44) |= (1u << 8) | (1u << 4);
    REG(0xe000e100) = (1u << 18) | (1u << 29);
    REG(0xe000e104) = 1u << 5;

    PA(0x24) = 0x770;
    PA(0) |= 2u << 18 | 2u << 20;
    UART(8) = 139;                      // 115200, 8N1
    UART(0x0c) = 0x202c;

    ADC(0x304) = 1u << 23;
    ADC(0x34) = 18;
    ADC(0x0c) = 7u << 24;               // 480 sampling cycles
    ADC(4) = 1u << 5;
    ADC(8) = 1;
    calendar();                        // Includes waiting for LSE and INITF
    ADC(8) |= 1u << 30;
    while (!RAM(1)) {}
    uint32_t millivolts = (RAM(1) * 3300 + 2047) / 4095;
    int32_t signed_tenths = 250 + ((int32_t)millivolts - 760) * 4;
    print_byte('T');
    print_byte('=');
    if (signed_tenths < 0) print_byte('-');
    uint32_t tenths = signed_tenths < 0 ? -signed_tenths : signed_tenths;
    print_byte('0' + tenths / 100);
    print_byte('0' + tenths / 10 % 10);
    print_byte('.');
    print_byte('0' + tenths % 10);
    print_byte('C');

    PB(0x20) = 0x22;
    PB(0) |= 10;
    TIM(0x28) = 15;
    TIM(0x2c) = 99;
    TIM(0x1c) = 0x6868;
    TIM(0x3c) = 50;
    TIM(0x40) = 25;
    TIM(0x20) = 0x1100;
    TIM(0x14) = 1;
    TIM(0x10) = 0;
    TIM(0x0c) = 1;
    TIM(0) = 1;

    IWDG(0) = 0x5555;
    IWDG(4) = 3;
    IWDG(8) = 2999;
    IWDG(0) = 0xcccc;
    IWDG(0) = 0xaaaa;
    for (;;) __asm__ volatile ("wfi");
}

extern const uint32_t stack_top;
__attribute__((section(".vectors"), used)) const uintptr_t vectors[] = {
    [0] = (uintptr_t)&stack_top, [1] = (uintptr_t)reset,
    [16 + 18] = (uintptr_t)adc_irq, [16 + 29] = (uintptr_t)timer_irq,
    [16 + 37] = (uintptr_t)uart_irq
};
