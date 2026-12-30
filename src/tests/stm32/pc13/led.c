// STM32F103xB, reset HSI. PA0 uses its internal pull-up, PC13 sinks current.
#include "stm32f103xb.h"

void reset(void);
__attribute__((section(".vectors"))) const uintptr_t vectors[] = { 0x20005000, (uintptr_t)reset };

void reset(void) {
    RCC->APB2ENR |= RCC_APB2ENR_IOPAEN | RCC_APB2ENR_IOPCEN;
    (void)RCC->APB2ENR;
    GPIOA->BSRR = GPIO_BSRR_BS0;
    GPIOA->CRL = (GPIOA->CRL & ~(GPIO_CRL_MODE0 | GPIO_CRL_CNF0)) | GPIO_CRL_CNF0_1;
    GPIOC->BSRR = GPIO_BSRR_BS13;
    GPIOC->CRH = (GPIOC->CRH & ~(GPIO_CRH_MODE13 | GPIO_CRH_CNF13))
        | GPIO_CRH_CNF13_0 | GPIO_CRH_MODE13_1; // General-purpose open drain, 2 MHz.
    for (;;) {
        if (GPIOA->IDR & GPIO_IDR_IDR0)
            GPIOC->BSRR = GPIO_BSRR_BS13;
        else
            GPIOC->BRR = GPIO_BRR_BR13;
    }
}
