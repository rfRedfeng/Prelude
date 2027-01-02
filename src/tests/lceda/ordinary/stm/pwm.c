// STM32F103C8T6, HSI, no HAL or timer dependencies. Only drive PA5
// when the schematic pulls PA0 high. Re-sample the key every PWM period.
#include <stdint.h>

#define REG(addr) (*(volatile uint32_t *)(addr))
#define APB2ENR REG(0x40021018u)
#define GPIOA_CRL REG(0x40010800u)
#define GPIOA_IDR REG(0x40010808u)
#define GPIOA_BSRR REG(0x40010810u)
#define LED (1u << 5)

#if ON_SLOTS != 1 && ON_SLOTS != 3
#error "Choose one or three high slots per four-slot period"
#endif

void reset(void);
__attribute__((section(".vectors"))) const uintptr_t vectors[] = {
    0x20005000u, (uintptr_t)reset
};

void reset(void) {
    APB2ENR |= (1u << 2);
    GPIOA_CRL = 0x44244444u;
    for (;;) {
        const uint32_t enabled = GPIOA_IDR & 1u;
        for (unsigned slot = 0; slot != 4; ++slot) {
            GPIOA_BSRR = enabled && slot < ON_SLOTS ? LED : LED << 16;
            for (unsigned i = 0; i < 160; ++i) __asm__ volatile ("nop");
        }
    }
}
