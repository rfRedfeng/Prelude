// STM32F429 teaching fixture. GPIO bit-bangs all three buses at 16 MHz HSI.
#include <stdint.h>
#define REG(a) (*(volatile uint32_t *)(a))
#ifdef PRELUDE_F103
#define PB(offset) REG(0x40010c00u + (offset))
#define PA(offset) REG(0x40010800u + (offset))
#define BUS_IN PB(8)
#define BUS_SET PB(16)
#define TICKS_PER_MS 8000
#else
#define PB(offset) REG(0x40020400u + (offset))
#define RCC(offset) REG(0x40023800u + (offset))
#define UART(offset) REG(0x40011000u + (offset))
#define TIMER(offset) REG(0x40000400u + (offset))
#define BUS_IN PB(0x10)
#define BUS_SET PB(0x18)
#define TICKS_PER_MS 16000
#endif
#define RESULT(index) REG(0x20000000u + 4u * (index))
#define PIN(n) (1u << (n))
#define SCL PIN(6)
#define SDA PIN(7)
#define DHT PIN(8)
#define GYRO PIN(9)
#define SCK PIN(12)
#define MOSI PIN(13)
#define MISO PIN(14)
#define FLASH PIN(15)
#define BUS_ERROR UINT32_MAX

static void tick(void) { RESULT(31)++; }
static void wait_ms(uint32_t count) {
    const uint32_t until = RESULT(31) + count;
    while (RESULT(31) < until) __asm__ volatile ("wfi");
}
static void line(uint32_t mask, unsigned high) {
    BUS_SET = high ? mask : mask << 16;
    for (unsigned i = 0; i < 8; i++) __asm__ volatile ("nop");
}
static int i2c_start(void) {
    line(SDA, 1); line(SCL, 1);
    if ((BUS_IN & (SDA | SCL)) != (SDA | SCL)) return 0;
    line(SDA, 0); line(SCL, 0);
    return 1;
}
static void i2c_stop(void) { line(SDA, 0); line(SCL, 1); line(SDA, 1); }
static unsigned i2c_bit(unsigned high) {
    line(SDA, high); line(SCL, 1);
    const unsigned sampled = !!(BUS_IN & SDA);
    line(SCL, 0);
    return sampled;
}
static int i2c_send(unsigned byte) {
    for (unsigned bit = 128; bit; bit >>= 1)
        if (i2c_bit(byte & bit) != !!(byte & bit)) return 0;
    return !i2c_bit(1);
}
static int i2c_write(unsigned addr, unsigned reg, int data) {
    const int ok = i2c_start() && i2c_send(addr << 1) && i2c_send(reg)
        && (data < 0 || i2c_send((unsigned)data));
    i2c_stop();
    return ok;
}
static int i2c_read(unsigned addr, int reg, uint8_t *bytes, unsigned length) {
    int ok = 1;
    if (reg >= 0) ok = i2c_start() && i2c_send(addr << 1) && i2c_send((unsigned)reg);
    ok = ok && i2c_start() && i2c_send((addr << 1) | 1u);
    if (ok) {
        for (unsigned i = 0; i < length; i++) {
            unsigned value = 0;
            for (unsigned bit = 0; bit < 8; bit++) value = (value << 1) | i2c_bit(1);
            bytes[i] = value;
            i2c_bit(i + 1 == length);
        }
    }
    i2c_stop();
    return ok;
}
static unsigned lux(unsigned addr) {
    uint8_t b[2];
    return i2c_read(addr, -1, b, 2) ? (b[0] * 256u + b[1]) * 5 / 6 : BUS_ERROR;
}
#ifndef PRELUDE_F103
static void uart_byte(unsigned byte) {
    while (!(UART(0) & PIN(7))) {}
    UART(4) = byte;
}
#ifndef PRELUDE_BUS_DISPLAY
static void uart_number(unsigned value) {
    if (value == BUS_ERROR) { uart_byte('-'); return; }
    if (value >= 10) uart_number(value / 10);
    uart_byte('0' + value % 10);
}
static void report_light(unsigned first, unsigned second) {
    for (const char *p = "LX1="; *p; p++) uart_byte(*p);
    uart_number(first);
    for (const char *p = " LX2="; *p; p++) uart_byte(*p);
    uart_number(second);
    uart_byte('\n');
}
#endif
#endif
static uint32_t raw20(const uint8_t *b) { return (b[0] << 12) | (b[1] << 4) | (b[2] >> 4); }
static void read_pressure(void) {
    uint8_t chip, coeff[8], data[6];
    if (!i2c_read(0x76, 0xd0, &chip, 1)
        || !i2c_read(0x76, 0x88, coeff, 8)) return;
    RESULT(2) = chip;
    if (!i2c_write(0x76, 0xf4, 0x25)) return;
    if (i2c_read(0x76, 0xf3, &chip, 1)) RESULT(5) = chip;
    wait_ms(10);
    if (!i2c_read(0x76, 0xf7, data, 6)) return;
    // Verify the virtual module's fixed trim then apply the reduced Bosch equations.
    if (coeff[1] == 0x40 && coeff[3] == 0x40 && coeff[7] == 0x80) {
        RESULT(3) = ((1048576u - raw20(data)) * 3125 + 8192) >> 14;
        RESULT(4) = (int32_t)(raw20(data + 3) - 262144) / 512;
    }
}
#ifndef PRELUDE_BUS_DISPLAY
static void oled_bar(unsigned lux_reading) {
    // SSD1306 page 0, 24 columns. One lit column represents 25 lx.
    if (!i2c_start() || !i2c_send(0x78) || !i2c_send(0) || !i2c_send(0xaf)
        || !i2c_send(0xb0) || !i2c_send(0) || !i2c_send(0x10)) { i2c_stop(); return; }
    i2c_stop();
    if (i2c_start() && i2c_send(0x78) && i2c_send(0x40))
        for (unsigned col = 0; col < 24; col++)
            if (!i2c_send(lux_reading != BUS_ERROR && col < lux_reading / 25 ? 0xff : 0)) break;
    i2c_stop();
}
#endif
static uint8_t spi(unsigned byte) {
    unsigned value = 0;
    for (unsigned bit = 128; bit; bit >>= 1) {
        line(SCK, 0); line(MOSI, byte & bit); line(SCK, 1);
        value = (value << 1) | !!(BUS_IN & MISO);
    }
    return value;
}
static void command(uint32_t cs, unsigned opcode) { line(cs, 0); spi(opcode); line(cs, 1); }
static uint8_t reg(uint32_t cs, unsigned opcode) {
    line(cs, 0); spi(opcode);
    const uint8_t value = spi(0);
    line(cs, 1);
    return value;
}
static void gyro_write(unsigned address, unsigned value) {
    line(GYRO, 0); spi(address); spi(value); line(GYRO, 1);
}
static void read_gyro(void) {
    const unsigned id = reg(GYRO, 0x8f);
    RESULT(6) = id;
    if (id != 0xd4) return;
    gyro_write(0x23, 0x80);
    gyro_write(0x20, 0x0f);
    wait_ms(14);
    line(GYRO, 0); spi(0xe8);
    for (unsigned i = 0; i < 3; i++) {
        unsigned lo = spi(0), hi = spi(0);
        RESULT(7 + i) = (int16_t)(lo | (hi << 8));
    }
    line(GYRO, 1);
}
static void flash_address(unsigned opcode, unsigned address) {
    line(FLASH, 0); spi(opcode); spi(address >> 16); spi(address >> 8); spi(address);
}
static unsigned flash_read(unsigned address) {
    flash_address(3, address);
    const unsigned value = spi(0);
    line(FLASH, 1);
    return value;
}
static void flash_write(unsigned byte, unsigned pair) {
    flash_address(2, 255);
    spi(byte); if (pair) spi(pair);
    line(FLASH, 1);
}
static void check_flash(void) {
    line(FLASH, 0); spi(0x9f);
    unsigned id = 0;
    for (unsigned i = 0; i < 3; i++) id = (id << 8) | spi(0);
    line(FLASH, 1);
    RESULT(10) = id;
    if (id != 0xef4016) return;
    flash_write(0, 0);  // Ignored with WEL clear.
    RESULT(11) = flash_read(255);
    command(FLASH, 6);
    flash_write(0xa5, 0x5a); // Wrap within the page at the 256-byte boundary.
    RESULT(12) = reg(FLASH, 5);
    wait_ms(2);
    RESULT(13) = flash_read(255);
    RESULT(14) = flash_read(0);
    command(FLASH, 6);
    flash_write(255, 0); // Cannot change a zero bit back to one.
    wait_ms(2);
    RESULT(15) = flash_read(255);
    command(FLASH, 6);
    flash_address(0x20, 255); line(FLASH, 1);
    RESULT(16) = reg(FLASH, 5);
    wait_ms(47);
    RESULT(17) = flash_read(255);
}
#ifdef PRELUDE_F103
typedef uint32_t timer_count;
#define timer_stamp() REG(0xe000e018u)
static unsigned elapsed_us(timer_count start) {
    const unsigned current = timer_stamp();
    return (start + TICKS_PER_MS - current) % TICKS_PER_MS / 8;
}
#else
typedef uint16_t timer_count;
#define timer_stamp() TIMER(0x24)
#define elapsed_us(start) ((uint16_t)(TIMER(0x24) - (start)))
#endif
static int dht_wait(unsigned high, unsigned limit) {
    const timer_count start = timer_stamp();
    while (!!(BUS_IN & DHT) != high)
        if (elapsed_us(start) >= limit) return 0;
    return 1;
}
static void read_dht(unsigned slot) {
    line(DHT, 0); wait_ms(20); line(DHT, 1);
    if (!dht_wait(0, 170) || !dht_wait(1, 170) || !dht_wait(0, 170)) return;
    uint8_t data[5] = {0};
    for (unsigned bit = 0; bit < 40; bit++) {
        if (!dht_wait(1, 150)) return;
        const timer_count start = timer_stamp();
        if (!dht_wait(0, 150)) return;
        data[bit / 8] = (data[bit / 8] << 1) | (elapsed_us(start) > 48);
    }
    if ((uint8_t)(data[0] + data[1] + data[2] + data[3]) == data[4]) {
        RESULT(slot) = data[0];
        RESULT(slot + 1) = data[2];
    }
}
#ifdef PRELUDE_F103
static void show_checks(void) {
    const unsigned i2c_ok = RESULT(0) != BUS_ERROR && RESULT(1) != BUS_ERROR
        && RESULT(2) == 0x58 && RESULT(3) != BUS_ERROR;
    const unsigned dht_ok = RESULT(18) != BUS_ERROR && RESULT(20) == BUS_ERROR && RESULT(22) != BUS_ERROR;
    const unsigned gyro_ok = RESULT(6) == 0xd4 && RESULT(7) != BUS_ERROR;
    const unsigned flash_ok = RESULT(10) == 0xef4016 && RESULT(11) == 0xff && (RESULT(12) & 1)
        && RESULT(13) == 0xa5 && RESULT(14) == 0x5a && RESULT(15) == 0xa5
        && (RESULT(16) & 1) && RESULT(17) == 0xff;
    const unsigned mask = i2c_ok | (dht_ok << 1) | (gyro_ok << 2) | (flash_ok << 3);
    PA(16) = ((15 ^ mask) << 16) | mask;
}
#endif
#ifdef PRELUDE_BUS_DISPLAY
#include "dashboard.h"
#endif
void reset(void) {
#ifdef PRELUDE_F103
    REG(0x40021018u) |= PIN(2) | PIN(3);
    BUS_SET = SCL | SDA | DHT | GYRO | FLASH | SCK;
    PB(0) = 0x66444444u;   // PB6/PB7 general-purpose open-drain
    PB(4) = 0x24224426u;   // PB8 open-drain, PB14 floating input
    PA(0) = 0x44442222u;  // PA0–PA3 active-high success LEDs
    PA(16) = 15u << 16;
#else
    RCC(0x30) |= 3; RCC(0x40) |= 2; RCC(0x44) |= PIN(4);
    REG(0x40020024u) = 0x70; REG(0x40020000u) |= 2u << 18;
    UART(8) = 139; UART(0x0c) = 0x200c;
    BUS_SET = SCL | SDA | DHT | GYRO | FLASH | SCK;
    PB(4) = SCL | SDA | DHT;
    PB(0) = PIN(12) | PIN(14) | PIN(16) | PIN(18) | PIN(24) | PIN(26) | PIN(30);
    TIMER(0x28) = 15; TIMER(0x2c) = 65535; TIMER(0x14) = 1; TIMER(0) = 1;
#endif
    for (unsigned i = 0; i < 31; i++) RESULT(i) = BUS_ERROR;
    RESULT(31) = 0;
    REG(0xe000e014u) = TICKS_PER_MS - 1; REG(0xe000e018u) = 0; REG(0xe000e010u) = 7;
    wait_ms(2);
#ifdef PRELUDE_BUS_DISPLAY
    run_dashboard();
#else
    i2c_write(0x23, 0x20, -1); i2c_write(0x5c, 0x20, -1);
    read_pressure();
    read_gyro();
    check_flash();
    RESULT(24) = lux(0x23); // Before the first 120 ms conversion completes.
    wait_ms(130);
    RESULT(0) = lux(0x23); RESULT(1) = lux(0x5c);
    oled_bar(RESULT(0));
#ifndef PRELUDE_F103
    report_light(RESULT(0), RESULT(1));
#else
    show_checks();
#endif
    i2c_write(0x23, 0x20, -1);
    wait_ms(125);
    RESULT(25) = lux(0x23); RESULT(26) = lux(0x5c);
    oled_bar(RESULT(25));
#ifndef PRELUDE_F103
    report_light(RESULT(25), RESULT(26));
#endif
    wait_ms(1000);
    read_dht(18);
    read_dht(20); // The sensor must ignore a second start within 2 s.
    wait_ms(2000);
    read_dht(22);
#ifdef PRELUDE_F103
    show_checks();
#endif
    for (;;) __asm__ volatile ("wfi");
#endif
}
extern const uint32_t stack_top;
__attribute__((section(".vectors"), used)) const uintptr_t vectors[] = {
    [0] = (uintptr_t)&stack_top, [1] = (uintptr_t)reset, [15] = (uintptr_t)tick
};
