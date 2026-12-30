/* CubeMX F103C8 demonstration. All bus data and ACKs traverse PB6/PB7.
 * SHT31 at 0x44 and SSD1306 at 0x3c share external 3.3 V pull-ups. */
#include "main.h"
#include "kitten.h"

enum { SCL = GPIO_PIN_6, SDA = GPIO_PIN_7, LED = GPIO_PIN_5 };
static UART_HandleTypeDef console;

static void init_pins(void) {
    __HAL_RCC_GPIOA_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_USART1_CLK_ENABLE();
    GPIO_InitTypeDef pin = {0};
    pin.Pin = LED;
    pin.Mode = GPIO_MODE_OUTPUT_PP;
    pin.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_WritePin(GPIOA, LED, GPIO_PIN_RESET);
    HAL_GPIO_Init(GPIOA, &pin);
    pin.Pin = SCL | SDA;
    pin.Mode = GPIO_MODE_OUTPUT_OD;
    HAL_GPIO_WritePin(GPIOB, pin.Pin, GPIO_PIN_SET);
    HAL_GPIO_Init(GPIOB, &pin);
    pin.Pin = GPIO_PIN_9;
    pin.Mode = GPIO_MODE_AF_PP;
    pin.Speed = GPIO_SPEED_FREQ_HIGH;
    HAL_GPIO_Init(GPIOA, &pin);
    console.Instance = USART1;
    console.Init.BaudRate = 115200;
    console.Init.WordLength = UART_WORDLENGTH_8B;
    console.Init.StopBits = UART_STOPBITS_1;
    console.Init.Parity = UART_PARITY_NONE;
    console.Init.Mode = UART_MODE_TX;
    console.Init.HwFlowCtl = UART_HWCONTROL_NONE;
    console.Init.OverSampling = UART_OVERSAMPLING_16;
    if (HAL_UART_Init(&console) != HAL_OK) Error_Handler();
}

static void log_text(const char *s) {
    unsigned n = 0;
    while (s[n]) n++;
    if (n) (void)HAL_UART_Transmit(&console, (uint8_t *)s, n, 20);
}

/* Open drain. Setting a bit releases the line. Read IDR to sample the
 * solved level and to wait for SHT31 clock stretching, including timeout. */
static inline void delay_edge(void) {
    __NOP(); __NOP(); __NOP(); __NOP(); __NOP(); __NOP();
}
static inline void data(int release) {
    GPIOB->BSRR = release ? SDA : (SDA << 16);
    delay_edge();
}
static inline void lower(void) {
    GPIOB->BSRR = SCL << 16;
    delay_edge();
}
static inline int raise_clock(void) {
    GPIOB->BSRR = SCL;
    delay_edge();
    if (!(GPIOB->IDR & SCL)) {
        uint32_t start = HAL_GetTick();
        while (!(GPIOB->IDR & SCL))
            if (HAL_GetTick() - start >= 22u) return 0;
        delay_edge();
    }
    return 1;
}
static int start_bus(void) {
    data(1);
    if (!raise_clock() || !(GPIOB->IDR & SDA)) return 0;
    data(0);
    lower();
    return 1;
}
static void stop_bus(void) {
    data(0);
    raise_clock();
    data(1);
}
static int bit(int release) {
    data(release);
    if (!raise_clock()) return -1;
    int sample = !!(GPIOB->IDR & SDA);
    lower();
    return sample;
}
static int send_byte(uint8_t b) {
    for (unsigned mask = 128; mask; mask >>= 1)
        if (bit(b & mask) < 0) return 0;
    return bit(1) == 0;
}
static int valid_crc(const uint8_t *v) {
    uint8_t crc = 0xff;
    for (int i = 0; i < 2; ++i) {
        crc ^= v[i];
        for (int j = 0; j < 8; ++j)
            crc = (crc << 1) ^ ((crc & 128) ? 0x31 : 0);
    }
    return crc == v[2];
}
static int measure(int *centi) {
    uint8_t bytes[6] = {0};
    int ok = start_bus() && send_byte(0x88) && send_byte(0x2c) && send_byte(0x10);
    stop_bus();
    if (!ok) return 0;
    ok = start_bus() && send_byte(0x89);
    for (int i = 0; i < 6 && ok; ++i) {
        for (int j = 0; j < 8; ++j) {
            int v = bit(1);
            if (v < 0) { ok = 0; break; }
            bytes[i] = (bytes[i] << 1) | v;
        }
        if (ok && bit(i == 5) < 0) ok = 0;
    }
    stop_bus();
    if (!ok) return 0;
    if (!valid_crc(bytes) || !valid_crc(bytes + 3)) return -1;
    int raw = bytes[0] * 256 + bytes[1];
    *centi = (raw * 17500 + 32767) / 65535 - 4500;
    return 1;
}

static int oled(uint8_t control, const uint8_t *p, unsigned len) {
    int ok = start_bus() && send_byte(0x78) && send_byte(control);
    for (unsigned i = 0; i < len && ok; ++i) ok = send_byte(p[i]);
    stop_bus();
    return ok;
}

static int panel_init(void) {
    static const uint8_t init[] = {
        0xae, 0xd5, 0x80, 0xa8, 0x3f, 0xd3, 0, 0x40, 0x8d, 0x14,
        0xa0, 0xc0, 0xda, 0x12, 0x81, 0x9f, 0xa4, 0xa6,
        0x20, 0, 0x21, 0, 127, 0x22, 0, 7
    };
    return oled(0, init, sizeof init) && oled(0x40, kitten, sizeof kitten);
}

/* The source drawing is blank in columns 0..27 of page 0. Update only
 * that area between measurements. Signed decimal text fits -45.00..130.00. */
static int display(const char *s, int turn_on) {
    static const uint8_t digits[10][3] = {
        {31,17,31},{18,31,16},{29,21,23},{17,21,31},{7,4,31},
        {23,21,29},{31,21,29},{1,1,31},{31,21,31},{23,21,31}
    };
    static const uint8_t window[] = {0x21, 0, 27, 0x22, 0, 0};
    static const uint8_t on[] = {0xaf};
    uint8_t pixels[28] = {0};
    int x = 0;
    for (; *s && x <= 18; ++s) {
        if (*s == '.') {
            pixels[x] = 0x20;
            x += 2;
        } else {
            for (int c = 0; c < 3; ++c)
                pixels[x+c] = *s == '-' ? 8 : (digits[*s - '0'][c] << 1);
            x += 4;
        }
    }
    pixels[x++] = 3;
    pixels[x++] = 3;
    x++;
    pixels[x++] = 0x3e;
    pixels[x++] = 0x22;
    pixels[x] = 0x22;
    return oled(0, window, sizeof window) && oled(0x40, pixels, sizeof pixels)
        && (!turn_on || oled(0, on, sizeof on));
}

static void decimal(char *s, int t) {
    if (t < 0) { *s++ = '-'; t = -t; }
    if (t >= 10000) *s++ = '0' + t / 10000;
    if (t >= 1000) *s++ = '0' + (t / 1000) % 10;
    *s++ = '0' + (t / 100) % 10;
    *s++ = '.';
    *s++ = '0' + (t / 10) % 10;
    *s++ = '0' + t % 10;
    *s = 0;
}

void thermal(void) {
    init_pins();
    /* Reuse the standalone 1 kHz, 25% duty TIM3_CH1 probe. */
    #include "pwm.inc"
    int lit = 0, panel = 0, t = 0;
    for (;;) {
        char value[8] = "--.--";
        int status = measure(&t);
        if (status == 1) {
            decimal(value, t);
            if (t >= 3000) lit = 1;
            if (t <= 2800) lit = 0;
        } else lit = 0;
        HAL_GPIO_WritePin(GPIOA, LED, lit ? GPIO_PIN_SET : GPIO_PIN_RESET);
        if (status == 1) {
            log_text("SHT31 ACK T=");
            log_text(value);
            log_text(" C");
        } else log_text(status == 0 ? "SHT31 NACK" : "SHT31 CRC");
        log_text(lit ? " LED=ON\r\n" : " LED=OFF\r\n");
        panel = (panel || panel_init()) && display(value, !panel);
        log_text(panel ? "OLED ACK\r\n" : "OLED NACK\r\n");
        HAL_Delay(2);
    }
}
