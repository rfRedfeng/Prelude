// Freestanding STM32F103C8, reset HSI. Inputs and outputs are physical GPIO.
#include <stdint.h>
#define REG(addr) (*(volatile uint32_t *)(addr))
#define APB2ENR REG(0x40021018)
#define PA_CRL REG(0x40010800)
#define PA_IDR REG(0x40010808)
#define PA_BSRR REG(0x40010810)
#define PB_CRL REG(0x40010c00)
#define PB_IDR REG(0x40010c08)
#define PB_BSRR REG(0x40010c10)
#define LED (1u << 5)
#define SCL (1u << 6)
#define SDA (1u << 7)
void reset(void);
__attribute__((section(".vectors"))) const uintptr_t vectors[2] = {0x20005000, (uintptr_t)reset};

#ifdef THERMAL
// Software I2C. Release lines by writing 1 in open-drain mode.
// Clock stretching is observed via the actual pad input (SHT31 0x2c06).
static void delay(void) {
    for (unsigned i = 0; i < 14; ++i) __asm__ volatile ("nop");
}
static void data(unsigned high) {
    PB_BSRR = high ? SDA : SDA << 16;
    delay();
}
static int clock_high(void) {
    PB_BSRR = SCL;
    for (unsigned i = 0; i < 40000; ++i)
        if (PB_IDR & SCL) { delay(); return 1; }
    return 0;
}
static void clock_low(void) {
    PB_BSRR = SCL << 16;
    delay();
}
static int start(void) {
    data(1);
    if (!clock_high() || !(PB_IDR & SDA)) return 0;
    data(0);
    clock_low();
    return 1;
}
static void stop(void) {
    data(0);
    clock_high();
    data(1);
}
static int bit(unsigned high) {
    data(high);
    if (!clock_high()) return -1;
    int sample = !!(PB_IDR & SDA);
    clock_low();
    return sample;
}
static int send(unsigned byte) {
    for (unsigned mask = 128; mask; mask >>= 1)
        if (bit(byte & mask) < 0) return 0;
    return bit(1) == 0;
}
static uint8_t crc(const uint8_t *p) {
    uint8_t c = 0xff;
    for (int i = 0; i < 2; ++i) {
        c ^= p[i];
        for (int j = 0; j < 8; ++j)
            c = (c << 1) ^ ((c & 128) ? 0x31 : 0);
    }
    return c;
}
static int hot(void) {
    uint8_t packet[6];
    int ok = start() && send(0x88) && send(0x2c) && send(0x06);
    stop();
    if (!ok || !start() || !send(0x89)) { stop(); return 0; }
    for (int i = 0; i < 6; ++i) {
        unsigned byte = 0;
        for (int j = 0; j < 8; ++j) {
            int b = bit(1);
            if (b < 0) { stop(); return 0; }
            byte = (byte << 1) | b;
        }
        packet[i] = byte;
        if (bit(i == 5) < 0) { stop(); return 0; }
    }
    stop();
    if (crc(packet) != packet[2] || crc(packet + 3) != packet[5]) return 0;
    unsigned raw = packet[0] * 256u + packet[1];
    return raw * 175u >= (45u + 29u) * 65535u;
}
#endif

void reset(void) {
#ifdef UNSUPPORTED
    REG(0x40005400) = 1; // I2C1 CR1, must trap on this GPIO-only backend
#endif
    APB2ENR |= (1u << 2) | (1u << 3);
    PA_CRL = 0x44244444; // PA0 input floating, PA5 push-pull
#ifdef THERMAL
    PB_BSRR = SCL | SDA;
    PB_CRL = 0x66444444; // PB6 and PB7 open drain
#endif
    for (;;) {
#ifdef THERMAL
        int on = hot();
#else
        int on = PA_IDR & 1;
#endif
        PA_BSRR = on ? LED : LED << 16;
    }
}
