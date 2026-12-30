// Known logic-side traces for LA1 on the existing F429 classroom circuit.
// Both SPI targets stay deselected. These are GPIO stimuli, not transceivers.
#include <stdint.h>
#define REG(a) (*(volatile uint32_t *)(a))
#define PB(offset) REG(0x40020400u + (offset))
#define TIMER(offset) REG(0x40000400u + (offset))
#define SD (1u << 12)
#define CLK (1u << 13)
#define WS (1u << 8)
#define RXD (1u << 14)
#define SELECTS ((1u << 9) | (1u << 15))

static void set(uint32_t pin, unsigned high) {
    PB(0x18) = high ? pin : pin << 16;
}

static void wait_until(unsigned us) {
    while (TIMER(0x24) < us) {}
}

static void pulse(unsigned bit) {
    set(SD, bit);
    set(CLK, 1);
    set(CLK, 0);
}

static void send_sdr(uint8_t value, unsigned ninth) {
    for (unsigned mask = 128; mask; mask >>= 1) pulse(value & mask);
    pulse(ninth);
}

static void sdr_exchange(void) {
    set(SD, 0);
    set(CLK, 0);
    send_sdr(0x54, 0); // address 2A write, ACK
    send_sdr(0x12, 1); // odd parity
    send_sdr(0xa7, 0);
    set(SD, 1);
    set(CLK, 1);
    set(SD, 0); // repeated START
    set(CLK, 0);
    send_sdr(0x55, 0);
    send_sdr(0x80, 1);
    send_sdr(0x5a, 0); // target terminates
    set(CLK, 1);
    set(SD, 1); // STOP
}

static void stereo(void) {
    set(CLK, 0);
    set(WS, 0);
    pulse(0); // one clock before the MSB
    for (unsigned mask = 0x8000; mask; mask >>= 1) {
        if (mask == 1) set(WS, 1);
        pulse(0x1235 & mask);
    }
    for (unsigned mask = 0x8000; mask; mask >>= 1) {
        if (mask == 1) set(WS, 0);
        pulse(0xabce & mask);
    }
    set(WS, 1);
}

static void can_trace(void) {
    // Classical CAN, 125 kbit/s, ID 123, DLC 3, A5 00 5A, CRC 7961, ACK.
    static const char bits[] = "0001001000110000011110100101000001000010110101111001011000011011111111";
    for (unsigned i = 0; i < sizeof(bits) - 1; i++) {
        wait_until(3000 + i * 8);
        set(RXD, bits[i] == '1');
    }
}

static void rtu_request(void) {
    // 9600 8N1, unit 01, read ten holding registers from address zero.
    static const uint8_t request[] = { 1, 3, 0, 0, 0, 10, 0xc5, 0xcd };
    unsigned step = 0;
    for (unsigned i = 0; i < sizeof(request); i++) {
        unsigned bits = (request[i] << 1) | 0x200;
        for (unsigned j = 0; j < 10; j++) {
            wait_until(9000 + step++ * 625 / 6);
            set(WS, bits & 1);
            bits >>= 1;
        }
    }
}

void reset(void) {
    REG(0x40023830u) |= 2;
    REG(0x40023840u) |= 2;
    PB(0x18) = SELECTS | SD | CLK | WS | RXD;
    PB(0) = (1u << 16) | (1u << 18) | (1u << 24) | (1u << 26) | (1u << 28) | (1u << 30);
    TIMER(0x28) = 15;
    TIMER(0x2c) = 65535;
    TIMER(0x14) = 1;
    TIMER(0) = 1;
    wait_until(500);
    sdr_exchange();
    wait_until(1500);
    stereo();
    can_trace();
    rtu_request();
    for (;;) __asm__ volatile ("wfi");
}

extern const uint32_t stack_top;
__attribute__((section(".vectors"), used)) const uintptr_t vectors[] = {
    [0] = (uintptr_t)&stack_top, [1] = (uintptr_t)reset
};
