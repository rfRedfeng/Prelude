// STM32F429, 16 MHz HSI. PB6/PB7 bit-bang I2C. PB1 sinks LED current.
#include <stdint.h>
#define REG(a) (*(volatile uint32_t *)(a))
#define GPIOB(off) REG(0x40020400u + (off))
#define IDR GPIOB(0x10)
#define BSRR GPIOB(0x18)
#define LED (1u << 1)
#define SCL (1u << 6)
#define SDA (1u << 7)
#define TEMP REG(0x20000000u)
#define RH REG(0x20000004u)
#define VALID REG(0x20000008u)
#define MS REG(0x2000000cu)

static void tick(void) { MS++; }
static void until(uint32_t deadline) {
    while ((int32_t)(deadline - MS) > 0) __asm__ volatile ("wfi");
}

static void drive(uint32_t line, int release) {
    BSRR = release ? line : line << 16;
    for (unsigned i = 0; i < 16; i++) __asm__ volatile ("nop");
}

static int start(void) {
    drive(SDA, 1);
    drive(SCL, 1);
    if ((IDR & (SDA | SCL)) != (SDA | SCL)) return 0;
    drive(SDA, 0);
    drive(SCL, 0);
    return 1;
}

static void stop(void) {
    drive(SDA, 0);
    drive(SCL, 1);
    drive(SDA, 1);
}

// Return the actual SDA level. This example uses a non-stretching command.
static int pulse(int release) {
    drive(SDA, release);
    drive(SCL, 1);
    uint32_t levels = IDR;
    drive(SCL, 0);
    return levels & SCL ? !!(levels & SDA) : -1;
}

static int send(uint8_t value) {
    for (uint32_t bit = 128; bit; bit >>= 1)
        if (pulse(value & bit) != !!(value & bit)) return 0;
    return pulse(1) == 0;
}

static uint8_t crc8(const uint8_t *pair) {
    uint8_t crc = 0xff;
    for (unsigned i = 0; i < 2; ++i) {
        crc ^= pair[i];
        for (unsigned j = 0; j < 8; ++j)
            crc = (crc << 1) ^ ((crc & 128) ? 0x31 : 0);
    }
    return crc;
}

static int sample(uint8_t *bytes) {
    if (!start() || !send(0x88) || !send(0x24) || !send(0x00)) return 0;
    stop();
    until(MS + 18);
    if (!start() || !send(0x89)) return 0;
    for (unsigned i = 0; i < 6; ++i) {
        unsigned value = 0;
        for (unsigned bit = 0; bit < 8; ++bit) {
            int level = pulse(1);
            if (level < 0) return 0;
            value = (value << 1) | level;
        }
        bytes[i] = value;
        if (pulse(i == 5) < 0) return 0;    // NACK the last byte
    }
    return crc8(bytes) == bytes[2] && crc8(bytes + 3) == bytes[5];
}

void reset(void) {
    REG(0x40023830u) |= 2;
    BSRR = LED | SCL | SDA;
    GPIOB(4) |= SCL | SDA;                 // open drain, external pull-ups
    GPIOB(0) |= (1u << 2) | (1u << 12) | (1u << 14);
    TEMP = RH = VALID = MS = 0;
    REG(0xe000e014u) = 15999;
    REG(0xe000e018u) = 0;
    REG(0xe000e010u) = 7;
    for (uint32_t next = 2; ; next += 25) {
        until(next);
        uint8_t data[6];
        int ok = sample(data);
        stop();
        if (ok) {
            unsigned t = data[0] * 256u + data[1];
            unsigned rh = data[3] * 256u + data[4];
            TEMP = (1750 * t + 32767) / 65535 - 450;
            RH = (1000 * rh + 32767) / 65535;
            VALID++;
        }
        BSRR = ok && (int32_t)TEMP >= 300 ? LED << 16 : LED;
    }
}

extern const uint32_t stack_top;
__attribute__((section(".vectors"), used)) const uintptr_t vectors[] = {
    [0] = (uintptr_t)&stack_top, [1] = (uintptr_t)reset, [15] = (uintptr_t)tick
};
