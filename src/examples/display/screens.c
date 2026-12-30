// Freestanding STM32F103C8 display exercise. Only GPIO registers connect
// this firmware to the outside world. The framebuffer is drawn on the MCU.
#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define APB2ENR REG(0x40021018)
#define PA_CRL  REG(0x40010800)
#define PA_IDR  REG(0x40010808)
#define PA_BSRR REG(0x40010810)
#define PB_CRL  REG(0x40010c00)
#define PB_IDR  REG(0x40010c08)
#define PB_BSRR REG(0x40010c10)
enum { KEY = 1, OLED_OK = 1 << 5, LCD_OK = 1 << 6, SCL = 1 << 6, SDA = 1 << 7 };
enum { OLED = 0x3c, LCD = 0x27 };

static void delay(unsigned pairs) {
    __asm__ volatile ("1: subs %0, #1\n bne 1b" : "+r"(pairs) : : "cc");
}

static void bus(unsigned ones, unsigned zeros) {
    PB_BSRR = ones | (zeros << 16);
    delay(20);
}

static int send(uint8_t value) {
    for (int bit = 7; bit >= 0; --bit) {
        if (value & (1u << bit)) bus(SDA, 0);
        else bus(0, SDA);
        bus(SCL, 0);
        bus(0, SCL);
    }
    bus(SDA, 0);
    bus(SCL, 0);
    int ack = (PB_IDR & (SDA | SCL)) == SCL;
    bus(0, SCL);
    return ack;
}

static int write(unsigned address, const uint8_t *bytes, unsigned count) {
    bus(SDA | SCL, 0);
    if ((PB_IDR & (SDA | SCL)) != (SDA | SCL)) return 0;
    bus(0, SDA);
    bus(0, SCL);
    int ok = send(address << 1);
    for (unsigned i = 0; ok && i < count; ++i) ok = send(bytes[i]);
    bus(0, SDA);
    bus(SCL, 0);
    bus(SDA, 0);
    return ok;
}

// Custom five-column lettering. Row zero is at the top.
static const uint8_t letters[][7] = {
    ['0'] = {14,17,19,21,25,17,14}, ['1'] = {4,12,4,4,4,4,14},
    ['2'] = {14,17,1,2,4,8,31},     ['3'] = {30,1,1,14,1,1,30},
    ['4'] = {2,6,10,18,31,2,2},     ['5'] = {31,16,16,30,1,1,30},
    ['6'] = {14,16,16,30,17,17,14}, ['7'] = {31,1,2,4,8,8,8},
    ['8'] = {14,17,17,14,17,17,14}, ['9'] = {14,17,17,15,1,1,14},
    ['A'] = {14,17,17,31,17,17,17}, ['D'] = {30,17,17,17,17,17,30},
    ['E'] = {31,16,16,30,16,16,31}, ['F'] = {31,16,16,30,16,16,16},
    ['G'] = {15,16,16,23,17,17,15}, ['H'] = {17,17,17,31,17,17,17},
    ['I'] = {14,4,4,4,4,4,14},      ['L'] = {16,16,16,16,16,16,31},
    ['M'] = {17,27,21,21,17,17,17}, ['O'] = {14,17,17,17,17,17,14},
    ['P'] = {30,17,17,30,16,16,16}, ['S'] = {15,16,16,14,1,1,30},
    ['T'] = {31,4,4,4,4,4,4},       ['W'] = {17,17,17,21,21,21,10},
};

static uint8_t packet[1 + 128 * 8];  // control byte, then eight SSD1306 pages

static void box(unsigned x, unsigned y, unsigned w, unsigned h) {
    for (unsigned j = y; j < y + h; ++j)
        for (unsigned i = x; i < x + w; ++i)
            packet[1 + (j / 8) * 128 + i] |= 1u << (j & 7);
}

static void label(unsigned x, unsigned y, unsigned scale, const char *text) {
    for (; *text; ++text, x += 6 * scale)
        for (unsigned row = 0; row < 7; ++row)
            for (unsigned col = 0; col < 5; ++col)
                if (letters[(unsigned char)*text][row] & (16u >> col))
                    box(x + col * scale, y + row * scale, scale, scale);
}

static void draw(unsigned high, const char *count) {
    packet[0] = 0x40;
    for (unsigned i = 1; i < sizeof(packet); ++i) packet[i] = 0;
    // MCU icon and header.
    box(5, 4, 9, 8);
    for (int i = 0; i < 3; ++i) {
        box(6 + 3*i, 2, 1, 12);
        box(3, 5 + 2*i, 13, 1);
    }
    label(20, 5, 1, "STM32F103");
    label(101, 5, 1, "GPIO");
    box(2, 16, 124, 1);
    // Logic level, pin and slider.
    label(high ? 5 : 14, 23, 3, high ? "HIGH" : "LOW");
    label(88, 20, 2, "PA0");
    box(90, 38, 30, 1);
    box(90, 47, 30, 1);
    box(88, 40, 1, 6);
    box(121, 40, 1, 6);
    for (int y = 39; y <= 46; y += 7) {
        box(89, y, 1, 1);
        box(120, y, 1, 1);
    }
    box(high ? 106 : 91, 40, 13, 6);
    box(2, 51, 124, 1);
    label(4, 55, 1, "EDGES");
    label(42, 55, 1, count);
    // Logic trace symbol.
    for (int x = 84; x <= 112; x += 14) {
        box(x, 55, 7, 1);
        box(x, 55, 1, 7);
        box(x+6, 55, 1, 7);
        box(x+6, 61, 8, 1);
    }
    box(78, 61, 6, 1);
}

static int oled_update(unsigned high, const char *count, int first) {
    static const uint8_t init[] = {
        0x00, 0xae, 0xd5, 0x80, 0xa8, 0x3f, 0xd3, 0x00,
        0x40, 0x8d, 0x14, 0xa0, 0xc0, 0xda, 0x12, 0x81, 0x9f, 0xa4, 0xa6
    };
    static const uint8_t window[] = {0x00, 0x20, 0x00, 0x21, 0, 127, 0x22, 0, 7};
    static const uint8_t on[] = {0x00, 0xaf};
    if (first && !write(OLED, init, sizeof(init))) return 0;
    draw(high, count);
    return write(OLED, window, sizeof(window)) && write(OLED, packet, sizeof(packet))
        && write(OLED, on, sizeof(on));
}

// Backpack pin assignment: P0=RS, P1=RW, P2=E, P3=BL, P4..P7=D4..D7.
static int nibble(unsigned value, unsigned rs) {
    uint8_t d = (value & 0xf0) | 8 | rs;
    const uint8_t pulse[] = {d, d | 4, d};
    return write(LCD, pulse, sizeof(pulse));
}
static int byte1602(unsigned value, unsigned rs) {
    return nibble(value, rs) && nibble(value << 4, rs);
}
static int lcd_init(void) {
    if (!nibble(0x30, 0)) return 0;
    delay(20000);
    if (!nibble(0x30, 0)) return 0;
    delay(800);
    if (!nibble(0x30, 0) || !nibble(0x20, 0)) return 0;
    if (!byte1602(0x28, 0) || !byte1602(0x08, 0) || !byte1602(0x01, 0)) return 0;
    delay(8000);
    return byte1602(0x06, 0) && byte1602(0x0c, 0);
}
static int lcd_line(unsigned address, const char *text) {
    if (!byte1602(address, 0)) return 0;
    for (; *text; ++text)
        if (!byte1602(*text, 1)) return 0;
    return 1;
}
static int lcd_update(unsigned high, const char *count, int first) {
    char row[] = "PA0 LOW    #0000";
    if (high) {
        row[4] = 'H';
        row[5] = 'I';
        row[6] = 'G';
        row[7] = 'H';
    }
    for (unsigned i = 0; i < 4; ++i) row[12+i] = count[i];
    if (first && !(lcd_init() && lcd_line(0x80, "STM32F103  READY"))) return 0;
    return lcd_line(0xc0, row);
}

void Reset_Handler(void) {
    APB2ENR |= (1 << 2) | (1 << 3);
    PB_BSRR = SDA | SCL;
    PB_CRL = (PB_CRL & 0x00ffffff) | 0x66000000;  // PB6,7 open-drain
    PA_CRL = (PA_CRL & 0xf00ffff0) | 0x02200004;  // PA0 external pull-down, PA5,6 push-pull
    delay(180000);
    unsigned previous = 2, edges = 0;
    int lcd_ready = 0, oled_ready = 0;
    for (;;) {
        unsigned high = PA_IDR & KEY;
        if (high != previous) {
            if (previous != 2) edges = (edges + 1) % 10000;
            previous = high;
            unsigned n = edges;
            char count[5];
            count[4] = 0;
            for (unsigned i = 4; i; --i) {
                count[i-1] = '0' + n % 10;
                n /= 10;
            }
            PA_BSRR = (LCD_OK | OLED_OK) << 16;
            lcd_ready = lcd_update(high, count, !lcd_ready);
            if (lcd_ready) PA_BSRR = LCD_OK;
            oled_ready = oled_update(high, count, !oled_ready);
            if (oled_ready) PA_BSRR = OLED_OK;
        }
        delay(20000);
    }
}

__attribute__((section(".isr_vector"), used))
static const uintptr_t vectors[] = { 0x20005000, (uintptr_t)Reset_Handler };
