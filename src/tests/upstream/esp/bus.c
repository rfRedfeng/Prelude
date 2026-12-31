#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"

enum { SCL = 0, SDA, CLK, MOSI, MISO, CS };

// Emulate open drain by releasing the line for every high bit.
static void release_line(int pin, int high)
{
    ESP_ERROR_CHECK(gpio_set_direction(pin, high ? GPIO_MODE_INPUT : GPIO_MODE_OUTPUT));
}

static int send_byte(unsigned address)
{
    for (int i = 7; i >= 0; --i) {
        release_line(SCL, 0);
        release_line(SDA, (address >> i) & 1);
        release_line(SCL, 1);
    }
    release_line(SCL, 0);
    release_line(SDA, 1);
    release_line(SCL, 1);
    int ack = !gpio_get_level(SDA);
    release_line(SCL, 0);
    return ack;
}

static unsigned read_byte(int last)
{
    unsigned value = 0;
    for (int i = 0; i < 8; ++i) {
        release_line(SCL, 1);
        value = (value << 1) | gpio_get_level(SDA);
        release_line(SCL, 0);
    }
    release_line(SDA, last);
    release_line(SCL, 1);
    release_line(SCL, 0);
    release_line(SDA, 1);
    return value;
}

static void stop(void)
{
    release_line(SDA, 0);
    release_line(SCL, 1);
    release_line(SDA, 1);
}

static unsigned spi_byte(unsigned byte)
{
    unsigned input = 0;
    for (int i = 7; i >= 0; --i) {
        gpio_set_level(MOSI, (byte >> i) & 1);
        gpio_set_level(CLK, 1);
        input = (input << 1) | gpio_get_level(MISO);
        gpio_set_level(CLK, 0);
    }
    return input;
}

void app_main(void)
{
    for (int pin = SCL; pin <= CS; ++pin) {
        gpio_config_t cfg = {
            .pin_bit_mask = 1ULL << pin,
            .mode = pin == MISO || pin <= SDA ? GPIO_MODE_INPUT : GPIO_MODE_OUTPUT,
        };
        ESP_ERROR_CHECK(gpio_config(&cfg));
        gpio_set_level(pin, pin == CS);
    }
    release_line(SDA, 0);
    int absent = send_byte(0x24 << 1);
    stop();
    release_line(SDA, 0);
    int light = send_byte(0x23 << 1) && send_byte(0x23); // one low-resolution conversion
    stop();
    gpio_set_level(CS, 0);
    spi_byte(0x9f);
    unsigned id = 0;
    for (int i = 0; i < 3; ++i) id = (id << 8) | spi_byte(0);
    gpio_set_level(CS, 1);
    vTaskDelay(pdMS_TO_TICKS(24));
    release_line(SDA, 0);
    light &= send_byte((0x23 << 1) | 1);
    unsigned raw = read_byte(0);
    raw = (raw << 8) | read_byte(1);
    stop();
    printf("BUS light=%d absent=%d flash=%06x raw=%u\n", light, absent, id, raw);
#if CONFIG_IDF_TARGET_ESP32S31
    // The S31 pad model gates input sampling until firmware enables it.
    // This is a virtual test only. Do not reconfigure flash pins on a board.
    for (int pin = 0; pin < GPIO_NUM_MAX; ++pin) {
        if (GPIO_IS_VALID_GPIO(pin)) {
            ESP_ERROR_CHECK(gpio_set_direction(pin, GPIO_MODE_INPUT));
        }
    }
#endif
}
