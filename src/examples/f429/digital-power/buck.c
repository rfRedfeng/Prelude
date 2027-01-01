// Prelude test fixture. HSI 16 MHz, PB0 / TIM3_CH3 drives a high-side
// switch at 40 kHz. PA0 / ADC1_IN0 sees Vout/2. No power-stage shortcut.
#include <stdint.h>
#include "prelude_pid.h"
#define REG(x) (*(volatile uint32_t *)(x))
#define RCC(x) REG(0x40023800u + (x))
#define TIM(x) REG(0x40000400u + (x))
#define ADC(x) REG(0x40012000u + (x))
#define LOG(i) REG(0x20000000u + 4u * (i))

// The freestanding linker script allocates no data or BSS. Reserve the
// five words following the diagnostic log for the active controller.
#define PID ((volatile prelude_pid *)0x20000010u)

static void control(void) {
    TIM(0x10) = 0;
    ADC(8) = (1u << 30) | 1;
    while (!(ADC(0) & 2)) {}
    int32_t sample = (int32_t)ADC(0x4c);
    uint32_t n = LOG(0) + 1;
    pid_poll(PID);
    // 3.3 V reference and 1:2 feedback divider. Ramp during startup only.
    uint32_t target = (PID->target_mv * 4095 + 3300) / 6600;
    int32_t demand = (int32_t)(n < 100 ? n * target / 100 : target);
    int32_t error = demand - sample;
    // Store integral contribution in PWM counts (Q12) so a gain change
    // never retroactively scales accumulated error. Ki=0 disables it.
    int32_t acc = PID->ki ? (int32_t)LOG(2) + PID->ki * error : 0;
    if (acc < 0) acc = 0;
    if (acc > 320 * 4096) acc = 320 * 4096;
    // Damp the LC resonance using the change in measured voltage.
    // Differentiating the measurement avoids a kick on target changes.
    int32_t delta = sample - (int32_t)LOG(1);
    int32_t duty = acc / 4096 + (PID->kp * error) / 4096 - (PID->kd * delta) / 4096;
    if (duty < 0) duty = 0;
    if (duty > 320) duty = 320;
    TIM(0x3c) = (uint32_t)duty;
    LOG(0) = n;
    LOG(1) = (uint32_t)sample;
    LOG(2) = (uint32_t)acc;
    LOG(3) = (uint32_t)duty;
    pid_publish_status(PID, ((uint32_t)sample * 6600 + 2047) / 4095,
                       (uint32_t)duty * 25, duty == 0 || duty == 320);
}

void reset(void) {
    LOG(0) = LOG(1) = LOG(2) = LOG(3) = 0;
    PID->kp = 1024; PID->ki = 32; PID->kd = 6144;
    PID->target_mv = 2500;
    pid_open(PID, 25);
    RCC(0x30) |= 3;
    RCC(0x40) |= 2;
    RCC(0x44) |= 1u << 8;
    REG(0x40020000) |= 3;               // PA0 analog
    REG(0x40020420) = 2;                // PB0 AF2
    REG(0x40020400) = 2;
    ADC(0x10) = 1;                      // 15 ADC sampling cycles
    ADC(0x34) = 0;
    ADC(8) = 1;
    TIM(0x2c) = 399;
    TIM(0x1c) = 0x68;
    TIM(0x3c) = 0;
    TIM(0x20) = 0x100;
    TIM(0x14) = 1;
    TIM(0x10) = 0;
    REG(0xe000e100) = 1u << 29;
    TIM(0xc) = 1;
    TIM(0) = 1;
    for (;;) __asm__ volatile ("wfi");
}
extern const uint32_t stack_top;
__attribute__((section(".vectors"), used)) const uintptr_t vectors[] = {
    [0] = (uintptr_t)&stack_top, [1] = (uintptr_t)reset, [16 + 29] = (uintptr_t)control
};
