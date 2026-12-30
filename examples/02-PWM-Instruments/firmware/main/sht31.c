#include <stdbool.h>
#include <stdlib.h>
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "layout.h"
#define POLL_MS 80

extern void pwm_start(void);

static bool crc_ok(const uint8_t *data)
{
    uint8_t crc = 0xff;
    for (unsigned i = 0; i < 2; i++) {
        crc ^= data[i];
        for (unsigned bit = 0; bit < 8; bit++)
            crc = (crc << 1) ^ ((crc & 0x80) ? 0x31 : 0);
    }
    return crc == data[2];
}

void app_main(void)
{
    pwm_start();
    const i2c_master_bus_config_t bus = {
        .i2c_port = 0, .sda_io_num = SDA_PIN, .scl_io_num = SCL_PIN,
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
    ESP_LOGI("SHT31", "0x44 SDA=%d SCL=%d period=%d ms", SDA_PIN, SCL_PIN, POLL_MS);

    const uint8_t cmd[] = {0x2c, 0x06};
    TickType_t wake = xTaskGetTickCount();
    for (;;) {
        uint8_t b[6] = {0};
        const esp_err_t rc = i2c_master_transmit_receive(sht, cmd, sizeof cmd, b, sizeof b, 100);
        if (rc != ESP_OK || !crc_ok(b) || !crc_ok(b + 3)) {
            ESP_LOGE("SHT31", "%s, retry", rc == ESP_OK ? "CRC" : esp_err_to_name(rc));
        } else {
            const int t = ((b[0] * 256 + b[1]) * 17500 + 32767) / 65535 - 4500;
            const int rh = ((b[3] * 256 + b[4]) * 10000 + 32767) / 65535;
            ESP_LOGI("SHT31", "T=%s%d.%02d C RH=%d.%02d %%",
                     t < 0 ? "-" : "", abs(t) / 100, abs(t) % 100, rh / 100, rh % 100);
        }
        xTaskDelayUntil(&wake, pdMS_TO_TICKS(POLL_MS));
    }
}
