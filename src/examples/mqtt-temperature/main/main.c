#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "driver/uart.h"
#include <stdlib.h>
#include "driver/i2c_master.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define INDICATOR GPIO_NUM_7
#define PORT UART_NUM_1
#define DOWN "lab/01/led"
#define UP "lab/01/temperature"
#ifndef MQTT_MAPPING
#define MQTT_MAPPING 0
#endif
#ifndef UART_TEXT
#define UART_TEXT 0
#endif
static const char *TAG = "UART-MQTT";

static void send_line(const char *line) {
    uart_write_bytes(PORT, line, strlen(line));
    uart_write_bytes(PORT, "\r\n", 2);
}

static void receive_line(const char *line, bool *ready) {
    const char *prefix = UART_TEXT ? "" : MQTT_MAPPING ? "LED=" : "+MQTTSUBRECV:0,\"" DOWN "\",1,";
    size_t len = strlen(prefix);
    if (!UART_TEXT && !MQTT_MAPPING && !strcmp(line, "OK")) *ready = true;
    if (!UART_TEXT && !MQTT_MAPPING && !strncmp(line, "+MQTTDISCONNECTED", 17)) *ready = false;
    if (strncmp(line, prefix, len) || (strcmp(line + len, "0") && strcmp(line + len, "1"))) return;
    int on = line[len] - '0';
    ESP_ERROR_CHECK(gpio_set_level(INDICATOR, on));
    ESP_LOGI(TAG, "UART1 command → GPIO7=%d", on);
    if (UART_TEXT) return;
    char ack[96];
    snprintf(ack, sizeof ack, MQTT_MAPPING ? "LED=%d" :
             "AT+MQTTPUB=0,\"" DOWN "/state\",\"%d\",0,0", on);
    send_line(ack);
}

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
    const uart_config_t port = {
        .baud_rate = 115200, .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE, .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE, .source_clk = UART_SCLK_DEFAULT
    };
    ESP_ERROR_CHECK(uart_driver_install(PORT, 1024, 0, 0, NULL, 0));
    ESP_ERROR_CHECK(uart_param_config(PORT, &port));
    ESP_ERROR_CHECK(uart_set_pin(PORT, GPIO_NUM_4, GPIO_NUM_3, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE));
    ESP_LOGI(TAG, "UART1 TX=4 RX=3 115200 8N1 %s", UART_TEXT ? "text" : MQTT_MAPPING ? "mapping" : "AT");

    bool ready = UART_TEXT || MQTT_MAPPING;
    const uint8_t cmd[] = {0x2c, 0x06};
    char input[192], output[100], value[16];
    size_t used = 0;
    uint8_t bytes[64];
    TickType_t last = xTaskGetTickCount() - pdMS_TO_TICKS(500);
    for (;;) {
        int n = uart_read_bytes(PORT, bytes, sizeof bytes, 0);
        for (int i = 0; i < n; ++i) {
            if (!bytes[i]) {
                used = sizeof input;
            } else if (bytes[i] == '\n') {
                if (used < sizeof input) {
                    input[used] = 0;
                    receive_line(input, &ready);
                }
                used = 0;
            } else if (bytes[i] != '\r' && used < sizeof input) {
                input[used++] = bytes[i];
            }
        }
        TickType_t now = xTaskGetTickCount();
        if (now - last >= pdMS_TO_TICKS(ready ? 500 : 200)) {
            last = now;
            if (!ready) {
                send_line("AT+MQTTSUB=0,\"" DOWN "\",0");
            } else {
                uint8_t b[6] = {0};
                esp_err_t rc = i2c_master_transmit_receive(sht, cmd, 2, b, sizeof b, 100);
                if (rc == ESP_OK && crc_ok(b) && crc_ok(b + 3)) {
                    int t = (((b[0] * 256 + b[1]) * 17500 + 32767) / 65535) - 4500;
                    snprintf(value, sizeof value, "%s%d.%02d", t < 0 ? "-" : "", abs(t)/100, abs(t)%100);
                    snprintf(output, sizeof output, UART_TEXT ? "%s" : MQTT_MAPPING ? "T=%s" :
                             "AT+MQTTPUB=0,\"" UP "\",\"%s\",0,0", value);
                    send_line(output);
                    ESP_LOGI(TAG, "SHT31 %s C", value);
                } else {
                    ESP_LOGE(TAG, "SHT31 read or CRC failed");
                }
            }
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
