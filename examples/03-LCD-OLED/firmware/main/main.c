// Two independent I2C displays. All changes pass through the C3 I2C controller.
#include <stdbool.h>
#include <string.h>
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "esp_rom_sys.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "kitten.h"

enum { SDA_PIN = 4, SCL_PIN = 5, LCD_ADDR = 0x27, OLED_ADDR = 0x3c };
enum { LCD_RS = 1, LCD_E = 4, LCD_LIGHT = 8, LCD_COLS = 16 };
enum { COLS = 128, PAGES = 8, BLOCK = 24 };
static const char greeting[] = "Hello world!!";
static const char face[] = "=^.^=";
static i2c_master_dev_handle_t lcd, oled;

static i2c_master_dev_handle_t device(i2c_master_bus_handle_t bus, uint8_t address)
{
    i2c_master_dev_handle_t dev;
    const i2c_device_config_t config = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = address,
        .scl_speed_hz = 100000,
        .scl_wait_us = 30000,
    };
    ESP_ERROR_CHECK(i2c_master_bus_add_device(bus, &config, &dev));
    return dev;
}

static void send(i2c_master_dev_handle_t dev, const uint8_t *data, size_t count)
{
    ESP_ERROR_CHECK(i2c_master_transmit(dev, data, count, 100));
}

// PCF8574 P0=RS, P1=RW (write), P2=E, P3=backlight, P4..P7=D4..D7.
static void lcd_pulse(uint8_t high)
{
    const uint8_t d = high | LCD_LIGHT;
    const uint8_t data[] = {d, d | LCD_E, d};
    send(lcd, data, sizeof data);
}

static void lcd_byte(uint8_t value, bool text)
{
    const uint8_t flags = LCD_LIGHT | (text ? LCD_RS : 0);
    const uint8_t a = (value & 0xf0) | flags;
    const uint8_t b = (value << 4) | flags;
    const uint8_t data[] = {a, a | LCD_E, a, b, b | LCD_E, b};
    send(lcd, data, sizeof data);
}

static void lcd_start(void)
{
    vTaskDelay(pdMS_TO_TICKS(50));
    lcd_pulse(0x30);
    esp_rom_delay_us(5000);
    lcd_pulse(0x30);
    esp_rom_delay_us(200);
    lcd_pulse(0x30);
    lcd_pulse(0x20);
    lcd_byte(0x28, false);
    lcd_byte(0x08, false);
    lcd_byte(0x01, false);
    esp_rom_delay_us(2000);
    lcd_byte(0x06, false);
    lcd_byte(0x0c, false);
}

static void lcd_center(unsigned row, const char *line)
{
    const uint8_t column = (LCD_COLS - strlen(line)) / 2;
    lcd_byte((row ? 0xc0 : 0x80) + column, false);
    for (; *line; ++line) {
        lcd_byte(*line, true);
        if (*line == ' ')
            vTaskDelay(pdMS_TO_TICKS(20));
        else if (!row && !line[1])
            vTaskDelay(pdMS_TO_TICKS(100));
        else
            vTaskDelay(pdMS_TO_TICKS(60));
    }
}

// Horizontal addressing survives STOP. Short writes keep the command,
// payload and address together within the C3 controller's transmit FIFO.
static void oled_data(const uint8_t *bytes, size_t count)
{
    uint8_t data[BLOCK + 1] = {0x40};
    while (count) {
        const size_t n = count > BLOCK ? BLOCK : count;
        memcpy(data + 1, bytes, n);
        send(oled, data, n + 1);
        bytes += n;
        count -= n;
    }
}

static void oled_start(void)
{
    static const uint8_t init[] = {
        0x00, 0xae, 0xd5, 0x80, 0xa8, 0x3f, 0xd3, 0x00, 0x40,
        0x8d, 0x14, 0xa0, 0xc0, 0xda, 0x12, 0x81, 0x9f, 0xa4, 0xa6,
        0x20, 0x00, 0x21, 0, COLS - 1, 0x22, 0, PAGES - 1,
    };
    const uint8_t on[] = {0x00, 0xaf};
    send(oled, init, sizeof init);
    oled_data(kitten, sizeof kitten);
    send(oled, on, sizeof on);
}

// Write only changed page runs. Leave both displays on during an update.
static void blink(bool closed)
{
    const uint8_t *frame = closed ? kitten_blink : kitten;
    for (int page = 0; page < PAGES; page++) {
        const int offset = page * COLS;
        int x = 0;
        while (x < COLS) {
            if (kitten[offset + x] == kitten_blink[offset + x]) {
                ++x;
                continue;
            }
            const int first = x;
            while (x < COLS && kitten[offset + x] != kitten_blink[offset + x])
                ++x;
            const uint8_t window[] = {0x00, 0x21, first, x - 1, 0x22, page, page};
            send(oled, window, sizeof window);
            oled_data(&frame[offset + first], x - first);
        }
    }
}

void app_main(void)
{
    _Static_assert(sizeof kitten == COLS * PAGES, "SSD1306 frame size");
    _Static_assert(sizeof kitten_blink == sizeof kitten, "blink frame size");
    const i2c_master_bus_config_t config = {
        .i2c_port = 0, .sda_io_num = SDA_PIN, .scl_io_num = SCL_PIN,
        .clk_source = I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt = 7,
    };
    i2c_master_bus_handle_t bus;
    ESP_ERROR_CHECK(i2c_new_master_bus(&config, &bus));
    lcd = device(bus, LCD_ADDR);
    oled = device(bus, OLED_ADDR);

    lcd_start();
    lcd_center(0, greeting);
    ESP_LOGI("LCD1602", "0x27 %s", greeting);
    lcd_center(1, face);
    ESP_LOGI("LCD1602", "0x27 %s", face);
    oled_start();
    ESP_LOGI("SSD1306", "0x3C 128x64");

    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(140));
        blink(true);
        // Re-write the existing middle character for repeated bus captures.
        // Do not blank the LCD or toggle its backlight.
        lcd_byte(0xc0 + (LCD_COLS - strlen(face)) / 2 + 2, false);
        lcd_byte(face[2], true);
        vTaskDelay(pdMS_TO_TICKS(50));
        blink(false);
    }
}
