#include <stdbool.h>
#include <stdlib.h>
#include "driver/i2c_master.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define INDICATOR GPIO_NUM_7
#define ON_CENTI_C 3000
#define OFF_CENTI_C 2800
static const char *TAG = "THERMO";

static bool crc_ok(const uint8_t *data) {
    uint8_t crc = 0xff;
    for (unsigned i = 0; i < 2; i++) {
        crc ^= data[i];
        for (unsigned bit = 0; bit < 8; bit++)
            crc = (crc << 1) ^ ((crc & 0x80) ? 0x31 : 0);
    }
    return crc == data[2];
}

void app_main(void) {
    ESP_ERROR_CHECK(gpio_reset_pin(INDICATOR));
    ESP_ERROR_CHECK(gpio_set_level(INDICATOR, 0));
    ESP_ERROR_CHECK(gpio_set_direction(INDICATOR, GPIO_MODE_OUTPUT));
    const i2c_master_bus_config_t bus = {
        .i2c_port = 0, .sda_io_num = GPIO_NUM_5, .scl_io_num = GPIO_NUM_6,
        .clk_source = I2C_CLK_SRC_DEFAULT, .glitch_ignore_cnt = 7
    };
    const i2c_device_config_t dev = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = 0x44,
        .scl_speed_hz = 100000, .scl_wait_us = 30000
    };
    i2c_master_bus_handle_t link;
    i2c_master_dev_handle_t sht;
    ESP_ERROR_CHECK(i2c_new_master_bus(&bus, &link));
    ESP_ERROR_CHECK(i2c_master_bus_add_device(link, &dev, &sht));
    ESP_LOGI(TAG, "SHT31 0x44 SDA=5 SCL=6 LED=GPIO7 ON>=%d.%02dC OFF<=%d.%02dC",
             ON_CENTI_C / 100, ON_CENTI_C % 100, OFF_CENTI_C / 100, OFF_CENTI_C % 100);
    const uint8_t cmd[] = {0x2c, 0x06};
    bool on = false;
    for (;;) {
        uint8_t b[6] = {0};
        esp_err_t rc = i2c_master_transmit_receive(sht, cmd, 2, b, sizeof b, 100);
        if (rc != ESP_OK || !crc_ok(b) || !crc_ok(b + 3)) {
            on = false;
            ESP_ERROR_CHECK(gpio_set_level(INDICATOR, 0));
            ESP_LOGE(TAG, "SHT31 %s GPIO7=0 LED=OFF retry", rc == ESP_OK ? "CRC" : esp_err_to_name(rc));
        } else {
            int t = (((b[0] * 256 + b[1]) * 17500 + 32767) / 65535) - 4500;
            if (t >= ON_CENTI_C)
                on = true;
            else if (t <= OFF_CENTI_C)
                on = false;
            ESP_ERROR_CHECK(gpio_set_level(INDICATOR, on));
            ESP_LOGI(TAG, "T=%s%d.%02d C GPIO7=%d LED=%s", t < 0 ? "-" : "", abs(t)/100, abs(t)%100, on, on ? "ON" : "OFF");
        }
        vTaskDelay(pdMS_TO_TICKS(100));
    }
}
